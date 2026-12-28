// The real command, start to finish, with a stand-in for T3 Code's.
import { separateArbiter } from "./stand-in.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import * as XLSX from "xlsx";
import { aggregateWorkspaceStats } from "../lib/benchmark.ts";
import { compileRunTelemetry } from "../lib/telemetry.ts";
import { page } from "../lib/report.ts";

const project = dirname(import.meta.dirname);

/** A copy of the project with one case in it, so that a test never writes to the real cases. */
const setUp = () => {
  const root = mkdtempSync(join(tmpdir(), "council-"));
  for (const part of ["bin", "lib", "seats.json", "package.json"]) cpSync(join(project, part), join(root, part), { recursive: true });
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "cases", "trip"), { recursive: true });
  writeFileSync(join(root, "cases", "trip", "case.md"), "# Trip\n\nWhere should the team go?\n");
  const env = { ...process.env, FAKE_T3: root, T3CODE_CLI_PATH: join(project, "test", "fake-t3.ts") };
  return {
    root,
    council: (...args: string[]) => spawnSync(process.execPath, [join(root, "bin", "council.ts"), ...args], { env, encoding: "utf8" }),
    calls: () =>
      readFileSync(join(root, "calls.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) as {
        verb: string;
        model: string;
        message: string;
      }[],
    run: () => join(root, "cases", "trip", "runs", readdirSync(join(root, "cases", "trip", "runs"))[0]),
  };
};

test("it runs until the result is there, and says what to do with it", () => {
  const { root, council, calls, run } = setUp();
  const { stdout, status } = council("start", "trip");
  assert.equal(status, 0);
  assert.match(stdout, /^"Trip" goes to GPT-6\.2 Sol, Claude Sonnet 5\.6, Gemini Neon\.\nThey score each other on: Right, Useful, Complete, Clear\./);
  assert.match(stdout, /The council has finished "Trip"\. .+\n\n1\. Show .+result\.html/);
  assert.equal(calls().filter(({ verb }) => verb === "start").length, 3);
  for (const file of ["result.html", "result.md", "result.json", "answer.md"]) assert.ok(existsSync(join(run(), file)), file);
  rmSync(root, { recursive: true, force: true });
});

test("a council that stopped says why, and carries on without asking anything twice", () => {
  const { root, council, calls, run } = setUp();
  const asked = (words: string) => calls().filter(({ message }) => message.includes(words)).length;
  writeFileSync(join(root, "down"), '"changes"');
  const { stderr, status } = council("start", "trip");
  assert.equal(status, 1);
  assert.match(stderr, /stopped without a result.+The provider is down\..+council\.ts resume trip/s);
  assert.equal(asked("one of 3 independent reviewers"), 3);
  const savedRun = join(run(), "run.json");
  const original = readFileSync(savedRun, "utf8");
  const modified = JSON.parse(original);
  modified.seats.reverse();
  writeFileSync(savedRun, JSON.stringify(modified));
  const count = calls().length;
  assert.match(council("resume", "trip").stderr, /assignments changed/);
  assert.equal(calls().length, count);
  writeFileSync(savedRun, original);

  rmSync(join(root, "down"));
  assert.match(council("resume", "trip").stdout, /The council has finished "Trip"/);
  assert.ok(existsSync(join(run(), "result.html")));
  assert.equal(asked("one of 3 independent reviewers"), 3);
  assert.equal(asked("All the answers are in"), 3);
  assert.match(council("resume", "trip").stderr, /has finished/);
  rmSync(root, { recursive: true, force: true });
});

test("an AI the others went on without does not come back halfway", () => {
  const { root, council, calls, run } = setUp();
  const toGpt = () => calls().filter(({ model }) => model.includes("gpt")).length;
  writeFileSync(join(root, "down"), 'gpt|"changes"');
  assert.equal(council("start", "trip").status, 1);
  const before = toGpt();
  rmSync(join(root, "down"));
  assert.equal(council("resume", "trip").status, 0);
  assert.equal(toGpt(), before);
  assert.deepEqual(JSON.parse(readFileSync(join(run(), "result.json"), "utf8")).absent, [{ seat: "gpt", reason: "The provider is down." }]);
  rmSync(root, { recursive: true, force: true });
});

test("rejected input records an exclusion without creating a resumable run", () => {
  const { root, council } = setUp();
  assert.match(council("start").stderr, /^Usage:/);
  assert.match(council("start", "nowhere").stderr, /^Write .+case\.md first\. It holds the task\.\n$/);
  assert.match(council("resume", "trip").stderr, /No council has been started/);
  mkdirSync(join(root, "cases", "trip", "sources"));
  writeFileSync(join(root, "cases", "trip", "sources", "deck.key"), Buffer.from([0, 1, 2]));
  assert.match(council("start", "trip").stderr, /^deck\.key can't be read\. Save it as PDF or text and start again\.\n$/);
  const runs = join(root, "cases", "trip", "runs");
  const dir = join(runs, readdirSync(runs)[0]);
  assert.deepEqual(readdirSync(dir), ["trial.json"]);
  assert.equal(JSON.parse(readFileSync(join(dir, "trial.json"), "utf8")).at(-1).state, "excluded");
  rmSync(root, { recursive: true, force: true });
});

test("plan is offline, matches real model dispatch and records the choice in exports", t => {
  const { root, council, calls, run } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "cases", "trip");
  writeFileSync(join(dir, "case.md"), "# Brainstorm team names");
  const preview = council("plan", "trip");
  assert.equal(preview.status, 0, preview.stderr);
  const expected = JSON.parse(preview.stdout);
  assert.equal(expected.decision.choices[0].tier, "economy");
  assert.deepEqual(readdirSync(dir), ["case.md"]);
  assert.match(council("plan", "trip", "--risk", "hi").stderr, /--risk/);
  assert.ok(!existsSync(join(root, "calls.ndjson")));
  const result = council("start", "trip");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls().filter(c => c.verb === "start").map(c => c.model).sort(),
    expected.seats.map((s: { model: string }) => s.model).sort());
  const tel = JSON.parse(readFileSync(join(run(), "telemetry.json"), "utf8"));
  assert.deepEqual(tel.routing, expected.decision);
  assert.equal(tel.steps[0].routing.effort, "low");
  const csv = readFileSync(join(run(), "deliverables", "telemetry-steps.csv"), "utf8");
  assert.match(csv, /model_tier,requested_effort/);
  assert.match(csv, /auto,low,low,low,economy,low/);
});

test("benchmark auto uses fixed judges and preserves the roster on resume", t => {
  const { root, council } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const args = ["benchmark", "trip", "--methods", "solo", "--solo", "gpt,claude"];
  writeFileSync(join(root, "down"), "ranking");
  const failed = council(...args, "--routing", "auto");
  assert.equal(failed.status, 1);
  const dir = join(root, "cases", "trip", "benchmarks");
  const folder = join(dir, readdirSync(dir)[0]);
  const snapshot = JSON.parse(readFileSync(join(folder, "routing.json"), "utf8"));
  assert.equal(snapshot.contenders.seats[0].model, "gpt-6.2-sol");
  assert.equal(snapshot.judges[0].model, "gpt-6.3-astra");
  rmSync(join(root, "down"));
  const config = join(root, "seats.json");
  writeFileSync(config, readFileSync(config, "utf8").replace("gpt-6.3-astra", "changed-model"));
  const resumed = council(...args, "--resume");
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.doesNotMatch(readFileSync(join(root, "calls.ndjson"), "utf8"), /changed-model/);
  assert.match(readFileSync(join(folder, "csv", "steps.csv"), "utf8"), /auto,medium,low,low,standard,medium/);
});

test("a four-family tribunal dispatches three reviewers and a distinct xAI judge at higher effort", t => {
  const { root, council, calls, run } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "seats.json");
  const seats = JSON.parse(readFileSync(config, "utf8"));
  seats.arbiter = {
    id: "grok", instance: "test-gateway", model: "grok-test", name: "Test judge", options: { effort: "high" },
    tiers: { standard: { model: "grok-test-mid", options: { effort: "medium" } } },
  };
  writeFileSync(config, JSON.stringify(seats));
  const args = ["start", "trip", "--mode", "tribunal", "--difficulty", "low"];
  const preview = council(...args, "--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(!existsSync(join(root, "calls.ndjson")));
  const result = council(...args);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls().filter(c => c.verb === "start").map(c => c.model).sort(),
    ["claude-haiku-5-5", "claude-haiku-5-5", "gemini-4-hydrogen", "gemini-4-hydrogen", "gpt-6-luna", "gpt-6-luna", "grok-test-mid"]);
  const tel = JSON.parse(readFileSync(join(run(), "telemetry.json"), "utf8"));
  const judge = tel.steps.find((s: { step: string }) => s.step === "4-arbiter");
  assert.equal(judge.modelFamily, "xai");
  assert.equal(judge.routing.tier, "standard");
  assert.equal(judge.routing.effort, "medium");
});

test("a short client tax task refuses weaker backups and resumes only the missing reviewer", t => {
  const { root, council, calls, run } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "cases", "trip", "case.md"), "# Proofread a client tax return");
  writeFileSync(join(root, "down"), "gpt");
  writeFileSync(join(root, "failure-message"), "Usage limit reached. Resets in 3h 11m.");
  const stopped = council("start", "trip", "--risk", "low", "--difficulty", "low", "--failover");
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /Resets in 3h 11m/);
  assert.equal(calls().filter(c => c.verb !== "list").length, 3);
  assert.ok(!existsSync(join(run(), "result.json")));
  assert.ok(!existsSync(join(run(), "steps", "1-answer-gpt.json")));
  const pause = JSON.parse(readFileSync(join(run(), "pause.json"), "utf8"));
  assert.equal(pause.kind, "quota");
  rmSync(join(root, "down"));
  const resumed = council("resume", "trip", "--run", pause.command.split(" ").at(-1)!);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(calls().filter(c => c.verb === "start").length, 4);
  assert.ok(!existsSync(join(run(), "pause.json")));
  const csv = readFileSync(join(run(), "deliverables", "telemetry-steps.csv"), "utf8");
  assert.match(csv, /quota,protected,,auto,low,high,low,premium/);
});

test("quota during cross-examination or verification cannot remove a high-risk reviewer", t => {
  const { root, council, calls, run } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "failure-message"), "Individual quota reached");
  writeFileSync(join(root, "down"), 'thread-of-claude.*"reviews"');
  separateArbiter(root);
  const first = council("start", "trip", "--mode", "tribunal", "--preset", "lawyers", "--failover");
  assert.equal(first.status, 1, first.stdout);
  assert.match(first.stderr, /2-crossexam/);
  writeFileSync(join(root, "down"), 'gpt.*"checkedSummary"');
  const second = council("resume", "trip");
  assert.equal(second.status, 1, second.stdout);
  assert.match(second.stderr, /verification incomplete/);
  assert.ok(!existsSync(join(run(), "result.json")));
  rmSync(join(root, "down"));
  const done = council("resume", "trip");
  assert.equal(done.status, 0, done.stderr);
  const result = JSON.parse(readFileSync(join(run(), "result.json"), "utf8"));
  assert.equal(result.verification.reviewers, 3);
  assert.equal(result.verification.status, "pending_review");
  assert.equal(calls().filter(c => c.verb === "start").length, 8);
  assert.equal(result.telemetry.summary.failedCalls, 2);
});

test("ordinary tasks can proceed with two reviewers but cannot claim verification when all checks failed", t => {
  const { root, council, run } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "down"), 'gpt.*"issues"|"checkedSummary"');
  writeFileSync(join(root, "failure-message"), "429 Too many requests");
  const failed = council("start", "trip", "--mode", "tribunal");
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /verification incomplete/);
  rmSync(join(root, "down"));
  const done = council("resume", "trip");
  assert.equal(done.status, 0, done.stderr);
  const result = JSON.parse(readFileSync(join(run(), "result.json"), "utf8"));
  assert.equal(result.verification.reviewers, 2);
  assert.equal(result.absent[0].seat, "gpt");
});

test("calibration uses matched seeds and frozen judges, no training until every judge completes", t => {
  const { root, council, calls } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, "cases", "trip", "calibrations");
  writeFileSync(join(root, "down"), 'gpt.*"ranking"');
  writeFileSync(join(root, "failure-message"), "Quota exceeded");
  const first = council("calibrate", "trip", "--mode", "tribunal", "--preset", "design");
  assert.equal(first.status, 1, first.stdout);
  assert.match(first.stderr, /calibrate trip --resume/);
  const dir = join(folder, readdirSync(folder)[0]);
  assert.equal(JSON.parse(council("router").stdout).observations, 0);
  const states = ["economy", "standard", "premium"].map(tier =>
    JSON.parse(readFileSync(join(dir, "contenders", tier, "steps", "state.json"), "utf8")));
  assert.equal(new Set(states.map(s => s.roleSeed)).size, 1);
  assert.equal(new Set(states.map(s => s.aliasSeed)).size, 1);
  rmSync(join(root, "down"));
  const before = calls().length;
  const pauseFile = join(dir, "pause.json");
  const pause = JSON.parse(readFileSync(pauseFile, "utf8"));
  assert.equal(pause.state, "scheduled");
  writeFileSync(pauseFile, JSON.stringify({ ...pause, nextAt: Date.now() - 100 }));
  const complete = council("retry-due");
  assert.equal(complete.status, 0, complete.stderr);
  assert.equal(calls().slice(before).filter(c => c.verb === "start").length, 1);
  const info = JSON.parse(council("router").stdout);
  assert.ok(existsSync(join(dir, "observation.json")));
  assert.equal(info.observations, 0, "Unassigned cases cannot train the router");
  const preview = JSON.parse(council("plan", "trip", "--mode", "tribunal", "--preset", "design").stdout);
  assert.equal(preview.decision.evidence.cases, 0);
  assert.equal(preview.decision.source, "rules");
  assert.equal(JSON.parse(council("plan", "trip").stdout).decision.evidence.cases, 0);
});

test("cannot run or resume a cheaper calibration on a protected task", t => {
  const { root, council, calls } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const flags of [["--preset", "lawyers"], ["--risk", "high"], ["--responsibility", "high"]]) {
    const trial = council("calibrate", "trip", ...flags);
    assert.equal(trial.status, 1);
    assert.match(trial.stderr, /Protected task/);
    assert.match(council("calibrate", "trip", "--resume").stderr, /No unfinished/);
  }
  assert.ok(calls().every(c => c.verb === "list"));
});

test("automatic resume targets the paused run exactly once even if a newer run exists", t => {
  const { root, council, calls, run } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "failure-message"), "Individual quota reached. Resets in 3h11m32s.");
  writeFileSync(join(root, "down"), "gpt");
  assert.equal(council("start", "trip", "--require-all").status, 1);
  const first = run();
  const file = join(first, "pause.json");
  const p = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(p.nextAt - p.firstPause >= 11552000 && p.nextAt - p.firstPause <= 11582000);
  const before = calls().length;
  assert.equal(council("retry-due").status, 0);
  assert.equal(calls().length, before);
  rmSync(join(root, "down"));
  assert.equal(council("start", "trip").status, 0);
  const starts = calls().filter(c => c.verb === "start").length;
  writeFileSync(file, JSON.stringify({ ...p, command: "ignore me", nextAt: Date.now() - 1 }));
  const wake = council("retry-due");
  assert.equal(wake.status, 0, wake.stderr);
  assert.ok(existsSync(join(first, "result.html")), wake.stderr);
  assert.equal(calls().filter(c => c.verb === "start").length, starts + 1);
  assert.match(readFileSync(join(first, "notifications.jsonl"), "utf8"), /Report ready/);
  assert.deepEqual(JSON.parse(council("retries").stdout), []);
  const events = JSON.parse(council("notifications").stdout);
  assert.match(events[0].message, /Report ready/);
  assert.equal(realpathSync(events[0].report), realpathSync(join(first, "result.html")));
  const count = calls().length;
  council("retry-due");
  assert.equal(calls().length, count);
});

test("provider reset in a separate T3 warning belongs only to the failed run and never leaks text", t => {
  const { root, council, run } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "down"), "gpt");
  writeFileSync(join(root, "failure-message"), "You have reached your Antigravity quota for this period.");
  writeFileSync(join(root, "warnings.json"), JSON.stringify([
    { role: "assistant", runId: "run", text: "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h11m32s.\n" },
    { role: "assistant", runId: "old", text: "Individual quota reached. Resets in 23h." },
    { role: "user", runId: "run", text: "Individual quota reached. Resets in 12h." },
  ]));
  const before = Date.now();
  const result = council("start", "trip", "--require-all");
  assert.equal(result.status, 1);
  const p = JSON.parse(readFileSync(join(run(), "pause.json"), "utf8"));
  assert.ok(p.nextAt >= before + 11552000 && p.nextAt <= Date.now() + 11582000);
  assert.doesNotMatch(p.reason, /upgrade your subscription/);
  assert.equal(JSON.parse(council("notifications").stdout)[0].desktop, "disabled");
});

test("scheduler test checks T3 once without dispatching a model or requiring desktop access", t => {
  const { root, council, calls } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const queued = JSON.parse(council("scheduler", "test").stdout);
  assert.equal(queued.status, "queued");
  assert.equal(council("retry-due").status, 0);
  assert.equal(council("retry-due").status, 0);
  const status = JSON.parse(council("scheduler", "status").stdout);
  assert.equal(status.lastTest.requestedAt, queued.requestedAt);
  assert.equal(status.lastTest.reachable, true);
  assert.equal(status.lastTest.desktop, "disabled");
  assert.equal(status.heartbeat, "recent");
  assert.deepEqual(calls().map(c => c.verb), ["list"]);
});

const load = (path: string) => JSON.parse(readFileSync(path, "utf8"));

test("a rejected, unchanged accounting draft cannot be certified as repaired", t => {
  const { root, council, run } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  separateArbiter(root);
  writeFileSync(join(root, "bad-repair"), "");
  writeFileSync(join(root, "cases/trip/case.md"), "# Reconcile debits of 100 and 10 against a credit of 110.");
  const response = council("start", "trip", "--mode", "tribunal", "--preset", "accountants");
  assert.equal(response.status, 0, response.stderr);
  const result = load(join(run(), "result.json"));
  assert.equal(result.verification.approvals, 0);
  assert.equal(result.verification.fatalRegressionsReported.length, 3);
  assert.equal(result.verification.status, "pending_review");
  assert.match(result.verification.reasons.join(" "), /No substantive change.*failed deterministic/);
  assert.match(response.stderr, /Human review required/);
  assert.doesNotMatch(readFileSync(join(run(), "result.html"), "utf8"), /pill-ok">POST-SYNTHESIS/);
  assert.equal(result.telemetry.steps.at(-1).step, "6-repair");
});

test("benchmark resume refuses altered answers, configuration and judge filings and only redispatches missing work", t => {
  const { root, council, calls } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "down"), 'gpt.*"ranking"');
  writeFileSync(join(root, "failure-message"), "Quota reached. Resets in 2h.");
  const failed = council("benchmark", "trip", "--methods", "solo", "--solo", "gpt,claude", "--judge-order", "single", "--no-auto-resume");
  assert.equal(failed.status, 1, failed.stdout);
  const parent = join(root, "cases/trip/benchmarks");
  const dir = join(parent, readdirSync(parent)[0]);
  const judges = readdirSync(join(dir, "steps")).filter(f => f.startsWith("judge-"));
  assert.equal(judges.length, 2);
  const turns = () => calls().filter(c => c.verb === "start" || c.verb === "send").length;
  const before = turns();
  const resume = () => council("benchmark", "trip", "--resume", "--no-auto-resume");
  for (const file of ["contenders/solo-gpt/answer.md", "routing.json", "steps/" + judges[0]]) {
    const path = join(dir, file);
    const old = readFileSync(path, "utf8");
    writeFileSync(path, file.endsWith(".md") ? "Changed during interruption" : JSON.stringify({ ...JSON.parse(old), edited: true }));
    const refused = resume();
    assert.equal(refused.status, 1, refused.stdout);
    assert.match(refused.stderr, /changed|mismatch/);
    assert.equal(turns(), before);
    writeFileSync(path, old);
  }
  rmSync(join(root, "down"));
  const completed = resume();
  assert.equal(completed.status, 0, completed.stderr);
  assert.equal(turns(), before + 1);
  const result = load(join(dir, "benchmark.json"));
  assert.equal(result.startedAtIso, result.provenance.attempts[0]);
  assert.equal(result.provenance.attempts.length, 4);
  assert.ok(Date.parse(result.startedAtIso) <= Date.parse(load(join(dir, "contenders/solo-gpt/telemetry.json")).startedAtIso));
  assert.equal(result.execution.t3Turns, turns());
  assert.equal(result.execution.cost, null);
  assert.equal(result.judgeTelemetry.steps.length, 4);
  const book = XLSX.read(readFileSync(join(dir, "benchmark.xlsx")));
  const steps = XLSX.utils.sheet_to_json<{mode:string}>(book.Sheets.Steps);
  assert.equal(steps.filter(row => row.mode === "judge").length, 4);
  assert.equal(steps.length, 6);
  assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Dispatches).length, turns());
});

test("T3 continuations, calendar Gantt and trial attrition survive export without legacy imputation", t => {
  const { root, council, calls, run } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "down"), "gpt");
  const failed = council("start", "trip", "--require-all", "--no-auto-resume");
  assert.equal(failed.status, 1);
  const raw = load(join(run(), "steps/telemetry-raw.json"));
  assert.equal(raw.steps.length, 3);
  assert.equal(raw.dispatches.length, 3);
  assert.equal(raw.dispatches.length, calls().filter(c => ["start", "send"].includes(c.verb)).length);
  assert.equal(raw.dispatches.filter((d: {reason: string}) => d.reason === "continuation").length, 0);
  rmSync(join(root, "down"));
  const started = council("start", "trip");
  assert.equal(started.status, 0, started.stderr);
  const parent = join(root, "cases/trip/runs");
  const normal = join(parent, readdirSync(parent).sort().at(-1)!);
  const result = load(join(normal, "result.json"));
  const step = result.telemetry.steps[0];
  const simulated = compileRunTelemetry(load(join(normal, "run.json")), { runStartedAtMs: 0, steps: [
    { ...step, startedAtMs: 0, endedAtMs: 1000, effectiveInputChars: 1000 },
    { ...step, startedAtMs: 10801000, endedAtMs: 10802000, effectiveInputChars: 1000 }],
    threadLastItems: {}, threadAccumulatedChars: {} }, result);
  const svg = page({ ...result, telemetry: simulated });
  const x = Number(svg.match(/<rect x="([\d.]+)" y="46"/)?.[1]);
  assert.ok(x >= 615 && x <= 620);
  assert.equal(simulated.summary.wallClockSec, 2);
  assert.equal(simulated.summary.calendarSpanSec, 10802);
  delete result.telemetry;
  writeFileSync(join(normal, "result.json"), JSON.stringify(result));
  rmSync(join(normal, "telemetry.json"));
  rmSync(join(normal, "steps/telemetry-raw.json"));
  // Removing archived evidence is a quarantine event. An actual legacy report
  // without a modern run manifest is a separate, explicitly unmeasured case.
  mkdirSync(join(parent,"legacy"));
  writeFileSync(join(parent,"legacy","result.json"), JSON.stringify(result));
  mkdirSync(join(parent, "broken"));
  writeFileSync(join(parent, "broken/result.json"), "{");
  const stats = aggregateWorkspaceStats(root);
  assert.equal(stats.runsCount, 4);
  assert.deepEqual(stats.trialCounts, { failed: 1, completed: 1, invalid: 2 });
  const book = XLSX.read(readFileSync(join(stats.outDir, "all-metrics.xlsx")));
  const rows = XLSX.utils.sheet_to_json<{status:string; provenance:string; est_input_tokens?:number}>(book.Sheets.AllRuns);
  assert.match(rows.find(r => r.status === "completed")!.provenance, /legacy/);
  assert.ok(rows.every(r => r.est_input_tokens === undefined));
  assert.equal(XLSX.utils.sheet_to_json(book.Sheets.AllSteps).length, 0);
  assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Dispatches).length, 3);
});

test("partial workbook blocks an experiment before any AI dispatch", t => {
  const { root, council, calls } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "cases/trip/sources");
  mkdirSync(dir);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(Array.from({length: 2001}, () => ["x"])), "Data");
  writeFileSync(join(dir, "input.xlsx"), XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  for (const operation of ["benchmark", "start"]) {
    const result = council(operation, "trip", "--risk", "high");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /first 2000/);
  }
  assert.ok(calls().every(c => c.verb === "list"));
});

test("an explicitly reserved judge replaces the default judging pool and supplies outside preferences", t => {
  const { root, council, calls } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = load(join(root, "seats.json"));
  const judge = { id: "external", name: "Outside", instance: "gateway", model: "grok-test", options: {} };
  writeFileSync(join(root, "seats.json"), JSON.stringify({ ...config, benchmarkJudges: [judge] }));
  const result = council("benchmark", "trip", "--methods", "solo", "--solo", "gpt,claude");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls().filter(c => c.verb === "start").map(c => c.model), [config.seats[0].model, config.seats[1].model, judge.model, judge.model]);
  const parent = join(root, "cases/trip/benchmarks");
  const benchmark = load(join(parent, readdirSync(parent)[0], "benchmark.json"));
  assert.deepEqual(benchmark.outsideJudgeIds, ["external"]);
  assert.equal(benchmark.outsideLeader, benchmark.preferenceLeader);
  assert.equal(benchmark.contenders[0].scoreStdDev, null);
  assert.equal(benchmark.judgeSummaries.length, 1);
  assert.equal(benchmark.diagnostics.orderChanges.fraction, 1);
  assert.equal(benchmark.diagnostics.hold, true);
  assert.equal(benchmark.preferenceLeader, null);
  assert.ok(benchmark.contenders.every((c: { rankOverall: number | null }) => c.rankOverall === null));
});

test("strict production separates families and adaptive remains a visible shadow", (t) => {
  const { root, council, run } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const flags = ["trip", "--mode", "tribunal", "--preset", "accountants"];
  assert.match(council("plan", ...flags).stderr, /separate arbiter/);
  const p = council("plan", ...flags, "--reviewers", "2");
  assert.equal(p.status, 0, p.stderr);
  const plan = JSON.parse(p.stdout);
  assert.equal(plan.decision.allocation.policy, "strict");
  assert.equal(plan.decision.allocation.separateArbiter, true);
  assert.equal(plan.seats.length, 2);
  assert.equal(plan.decision.target, "premium");
  assert.equal(existsSync(join(root, "calls.ndjson")), false);
  const live = council("start", ...flags, "--reviewers", "2");
  assert.equal(live.status, 0, live.stderr);
  const job = load(join(run(), "run.json"));
  assert.deepEqual(job.roles, plan.roles);
  assert.equal(job.arbiter.model, plan.arbiter.model);
  const next = JSON.parse(council("plan", ...flags, "--reviewers", "2").stdout);
  assert.equal(next.decision.allocation.index, 2);
  assert.notEqual(next.arbiter.id, job.arbiter.id);
  const a = JSON.parse(council("plan", "trip", "--rotation", "adaptive").stdout);
  assert.deepEqual(a.decision.allocation.shadow.proposals, []);
  assert.match(a.decision.allocation.shadow.source, /Shadow only/);
  assert.ok(a.decision.choices.every((c: { tier: string }) => c.tier === "standard"));
});

test("offline benchmark preview, held-out judge, exact-key seal and immutable human results", (t) => {
  const { root, council, calls } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  separateArbiter(root);
  const args = [
    "benchmark",
    "trip",
    "--methods",
    "solo,tribunal",
    "--rotation",
    "strict",
    "--reviewers",
    "2",
    "--holdout",
    "--preset",
    "lawyers",
  ];
  const preview = council(...args, "--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  const p = JSON.parse(preview.stdout);
  assert.deepEqual(p.outsideJudgeIds, ["grok"]);
  assert.equal(p.allocation.index, 1);
  assert.equal(p.plannedJudgeFilings, 2);
  const parent = join(root, "cases/trip/benchmarks");
  assert.ok(!existsSync(parent));
  assert.ok(!existsSync(join(root, "calls.ndjson")));
  const live = council(...args);
  assert.equal(live.status, 0, live.stderr);
  const stamp = readdirSync(parent)[0];
  const dir = join(parent, stamp);
  const result = load(join(dir, "benchmark.json"));
  assert.equal(result.allocation.index, 1);
  assert.deepEqual(result.outsideJudgeIds, ["grok"]);
  assert.equal(result.diagnostics.reversed.length, 3);
  for (const j of result.judgments) {
    const alt = result.diagnostics.reversed.find((v: { contenderId: string }) => v.contenderId === j.contenderId);
    assert.equal(j.blindLabel.charCodeAt(6) + alt.blindLabel.charCodeAt(6), 132);
  }
  const filings = calls().filter((c) => c.model === "grok-test" && c.verb === "start");
  assert.equal(filings.length, 2);
  assert.equal(new Set(filings.map((c) => c.message.match(/council-stage-[^/]+/)?.[0])).size, 2);
  const before = calls().length;
  const command = ["grade", "trip", "--run", stamp];
  const response = council(...command);
  assert.equal(response.status, 0, response.stderr);
  const { template } = JSON.parse(response.stdout);
  const review = load(template);
  assert.doesNotMatch(JSON.stringify(review), /grok-test|claude-opus|gpt-6/);
  const file = join(root, "expert.json");
  Object.assign(review, {
    source: "test-answer-key",
    reviewer: "expert 1",
    independent: true,
    judgeCostMicroUsd: 1000000,
  });
  const apply = () => {
    writeFileSync(file, JSON.stringify(review));
    return council(...command, "--review", file);
  };
  assert.match(apply().stderr, /Boolean verdict/);
  for (const [n, item] of review.items.entries()) {
    Object.assign(item, {
      correct: n !== 0,
      evidence: "Compared totals.",
      costMicroUsd: 1000000,
      critical: { tp: 2, fn: 0, fp: 1, tn: 2 },
    });
    assert.deepEqual(item.roles, {});
    assert.deepEqual(item.work, []);
  }
  const original = review.items[0].answer;
  review.items[0].answer = "edited";
  assert.match(apply().stderr, /Edited review/);
  review.items[0].answer = original;
  const grade = apply();
  assert.equal(grade.status, 0, grade.stderr);
  assert.equal(JSON.parse(grade.stdout).correct, 2);
  assert.match(apply().stderr, /already recorded/);
  const out = council("stats");
  assert.equal(out.status, 0, out.stderr);
  const metrics = JSON.parse(out.stdout);
  assert.equal(metrics.benchmarksCount, 1);
  const book = XLSX.read(readFileSync(join(metrics.outDir, "all-metrics.xlsx")));
  const costs = XLSX.utils.sheet_to_json<{ total_usd_per_correct: number }>(book.Sheets.TrialCosts);
  assert.equal(costs[0].total_usd_per_correct, 2);
  assert.match(readFileSync(join(metrics.outDir, "role-performance.csv"), "utf8"), /arbiter,expert,1,1,0,0,/);
  assert.equal(calls().length, before);
  const keyRun = council("benchmark", "trip", "--methods", "solo", "--judge-order", "single");
  assert.equal(keyRun.status, 0, keyRun.stderr);
  const latest = readdirSync(parent).sort().at(-1)!;
  const keyArgs = ["grade", "trip", "--run", latest, "--key", file];
  assert.match(council(...keyArgs).stderr, /expected string/);
  const answerPath = join(parent, latest, "contenders/solo-gpt/answer.md");
  const answer = readFileSync(answerPath, "utf8");
  const key = {
    source: "key",
    reviewer: "expert",
    independent: true,
    expected: answer,
    contentSha256: p.contentSha256,
  };
  writeFileSync(file, JSON.stringify(key));
  writeFileSync(answerPath, "changed");
  assert.match(council(...keyArgs).stderr, /Edited answer/);
  writeFileSync(answerPath, answer);
  const exact = council(...keyArgs);
  assert.equal(exact.status, 0, exact.stderr);
  assert.equal(JSON.parse(exact.stdout).correct, 3);
  assert.ok(!readFileSync(join(parent, latest, "adjudication.json"), "utf8").includes(answer.trim()));
});

test("an interrupted reversed pass resumes only its missing judge with a frozen allocation", (t) => {
  const { root, council, calls } = setUp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "reverse-down"), "");
  const command = ["benchmark", "trip", "--methods", "solo", "--reviewers", "2", "--holdout", "--no-auto-resume"];
  const stopped = council(...command);
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /reversed-/);
  const parent = join(root, "cases/trip/benchmarks");
  const dir = join(parent, readdirSync(parent)[0]);
  const before = load(join(dir, "routing.json")).allocation;
  assert.equal(before.index, 1);
  assert.equal(calls().filter((c) => c.verb === "start").length, 4);
  rmSync(join(root, "reverse-down"));
  const resumed = council("benchmark", "trip", "--resume");
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(calls().filter((c) => c.verb === "start").length, 5);
  const result = load(join(dir, "benchmark.json"));
  assert.deepEqual(result.allocation, before);
  assert.equal(result.judgeSummaries.length, 1);
  assert.equal(calls().filter((c) => c.verb === "send").length, 0);
  assert.equal(result.execution.t3Turns, calls().filter((c) => ["start", "send"].includes(c.verb)).length);
  const preview = council(...command, "--dry-run");
  assert.equal(JSON.parse(preview.stdout).allocation.index, 2);
});
