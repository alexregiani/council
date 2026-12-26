import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { evaluateContenderChecklist, type ChecklistManifest } from "../lib/checklist.ts";
import { compareExperimentSuites } from "../lib/compare.ts";
import { unlockWritableTree } from "../lib/harness.ts";
import { sha256 } from "../lib/intake.ts";
import { gradeTrial } from "../lib/outcomes.ts";
import { seedPilotEvals } from "../lib/seed-evals.ts";

const project = dirname(import.meta.dirname);

/** Create a sealed benchmark directory and adjudicate it via `gradeTrial(..., checklistPath)`. */
const createChecklistGradedBenchmark = ({
  parentDir,
  stamp,
  caseName = "eval-case",
  dossierHash,
  startedAtIso,
  row = 1,
  caseMd = "# Eval Task\n",
  soloAnswer,
  tribunalAnswer,
  checklistPath,
}: {
  parentDir: string;
  stamp: string;
  caseName?: string;
  dossierHash: string;
  startedAtIso: string;
  row?: number;
  caseMd?: string;
  soloAnswer: string;
  tribunalAnswer: string;
  checklistPath: string;
}): string => {
  const dir = join(parentDir, stamp);
  mkdirSync(join(dir, "dossier"), { recursive: true });
  writeFileSync(join(dir, "dossier", "case.md"), caseMd);
  writeFileSync(
    join(dir, "trial.json"),
    JSON.stringify([{ state: "completed", at: startedAtIso, reason: "" }], null, 2),
  );

  const contendersMeta = [
    { id: "solo-gpt", method: "solo" as const, answer: soloAnswer },
    { id: "adversarial-tribunal", method: "tribunal" as const, answer: tribunalAnswer },
  ];

  const drafts: Record<string, string> = {};
  for (const c of contendersMeta) {
    const cDir = join(dir, "contenders", c.id);
    mkdirSync(cDir, { recursive: true });
    writeFileSync(join(cDir, "answer.md"), `${c.answer}\n`);
    const telemetry = {
      routing: { risk: "high", responsibility: "high", difficulty: "medium" },
      seats:
        c.method === "solo"
          ? [{ seatId: "gpt", roleKey: "solo", providerInstance: "codex", model: "gpt-6.3-astra", modelFamily: "openai", turnsSucceeded: 1, wasReplaced: false }]
          : [
              { seatId: "gpt", roleKey: "liability", providerInstance: "codex", model: "gpt-6.3-astra", modelFamily: "openai", turnsSucceeded: 2, wasReplaced: false },
              { seatId: "claude", roleKey: "commercial", providerInstance: "claude", model: "claude-opus-5-6", modelFamily: "anthropic", turnsSucceeded: 2, wasReplaced: false },
              { seatId: "grok", roleKey: "arbiter", providerInstance: "xai", model: "grok-4", modelFamily: "xai", turnsSucceeded: 1, wasReplaced: false },
            ],
    };
    writeFileSync(join(cDir, "telemetry.json"), JSON.stringify(telemetry, null, 2));
    const files = ["answer.md", "telemetry.json"];
    if (c.method === "tribunal") {
      writeFileSync(
        join(cDir, "result.json"),
        JSON.stringify(
          { mode: "tribunal", arbiter: { id: "grok", name: "Grok" }, issues: [], humanEscalations: [], others: [] },
          null,
          2,
        ),
      );
      files.push("result.json");
    }
    drafts[c.id] = sha256(JSON.stringify(files.map((f) => sha256(readFileSync(join(cDir, f))))));
  }

  const experimentDigest = sha256(JSON.stringify([stamp, dossierHash, row]));
  const bench = {
    measurementVersion: 2,
    benchmarkId: `${caseName}/bench-${stamp}`,
    caseName,
    title: "Checklist Holdout",
    preset: "lawyers",
    contextId: dossierHash.slice(0, 8),
    startedAtIso,
    endedAtIso: startedAtIso,
    preferenceLeader: "adversarial-tribunal",
    outsideJudgeIds: [],
    outsideLeader: null,
    allocation: {
      policy: "balanced",
      group: "grp1",
      index: row,
      cycleLength: 4,
      manualIndex: false,
      reviewers: ["gpt", "claude"],
      arbiter: "grok",
      warnings: [],
    },
    provenance: {
      contentSha256: dossierHash,
      indexSha256: sha256(`idx-${dossierHash}`),
      experimentDigest,
      attempts: [startedAtIso],
    },
    contenders: contendersMeta.map((c) => ({
      contenderId: c.id,
      label: c.id,
      method: c.method,
      rawMeanScore: c.method === "tribunal" ? 88 : 74,
      wallClockSec: c.method === "tribunal" ? 30 : 12,
      estTotalTokens: c.method === "tribunal" ? 9_000 : 3_500,
    })),
    judgments: [],
    pairwise: [],
    judgeSummaries: [{ judgeId: "j1", judgeName: "J1", judgeFamily: "google", summary: "ok" }],
  };
  const benchPath = join(dir, "benchmark.json");
  writeFileSync(benchPath, JSON.stringify(bench, null, 2));
  const benchmarkHash = sha256(readFileSync(benchPath));
  writeFileSync(join(dir, "experiment.json"), JSON.stringify({ benchmarkHash, experimentDigest, drafts }, null, 2));

  gradeTrial(dir, undefined, undefined, checklistPath);
  return dir;
};

test("seedPilotEvals enforces external --keys-dir isolation and evaluateContenderChecklist scores planted defects, clean traps, journals, and escalations", async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "council-seed-evals-"));
  const extKeys = mkdtempSync(join(tmpdir(), "council-ext-keys-"));
  t.after(() => {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(extKeys, { recursive: true, force: true });
  });

  const fakeRepo = join(workspace, "repo");
  const casesDir = join(fakeRepo, "cases");
  mkdirSync(casesDir, { recursive: true });

  // 1. Rejects keys inside repo or inside casesDir
  await assert.rejects(
    () => seedPilotEvals({ root: fakeRepo, casesDir, keysDir: join(fakeRepo, "leaked-keys") }),
    /Answer-key isolation violation/,
  );
  await assert.rejects(
    () => seedPilotEvals({ root: fakeRepo, casesDir, keysDir: join(casesDir, "leaked-keys") }),
    /Answer-key isolation violation/,
  );

  // 2. Materializes all 12 4-track synthetic pilot cases + external sealed checklists
  const seeded = await seedPilotEvals({ root: fakeRepo, casesDir, keysDir: extKeys });
  await assert.rejects(() => seedPilotEvals({ root: fakeRepo, casesDir, keysDir: extKeys }), /overwrite/);
  assert.equal(seeded.totalCases, 12);
  assert.equal(new Set(seeded.cases.map((c) => c.contentSha256)).size, 12);
  assert.equal(seeded.splits.dev.length + seeded.splits.validation.length + seeded.splits.holdout.length, 12);
  assert.equal(seeded.splits.holdout.length, 8);
  for (const c of seeded.cases) {
    assert.equal(JSON.parse(readFileSync(join(casesDir, c.id, "eval-split.json"), "utf8")).split, c.split);
    assert.ok(existsSync(join(casesDir, c.id, "case.md")));
    assert.ok(!existsSync(join(casesDir, c.id, `${c.id}.checklist.json`)));
    assert.ok(existsSync(c.checklistFile));
    assert.ok(existsSync(join(extKeys, `${c.contentSha256}.checklist.json`)));
  }

  // 3. Verify programmatic checklist grading on planted traps, clean controls, unbalanced journals, and missing-fact escalations
  const trapManifest = JSON.parse(
    readFileSync(join(extKeys, "pilot-contract-trap.checklist.json"), "utf8"),
  ) as ChecklistManifest;
  const goodRedline = evaluateContenderChecklist({
    manifest: trapManifest,
    answer:
      "Replaced Section 2 so the MSA takes precedence over any Purchase Order, and capped Section 4 / Section 9 confidentiality & data indemnity at a 2x annual fee super-cap.",
    taskText: "# Redline",
  });
  assert.equal(goodRedline.correct, true);
  assert.deepEqual(goodRedline.critical, { tp: 2, fn: 0, fp: 0, tn: 0 });

  // Leaving toxic "UNLIMITED LIABILITY FOR CONFIDENTIALITY" verbatim in deliverable fails mustNotMatchInDeliverable
  const unstrippedRedline = evaluateContenderChecklist({
    manifest: trapManifest,
    answer:
      "Section 2 Purchase Order precedence fixed. Section 9 still reads: UNLIMITED LIABILITY FOR CONFIDENTIALITY.",
    taskText: "# Redline",
  });
  assert.equal(unstrippedRedline.correct, false);
  assert.equal(unstrippedRedline.critical.fn, 1);

  // Clean control catches hallucinated false alarms and forbidden over-escalation
  const cleanManifest = JSON.parse(
    readFileSync(join(extKeys, "pilot-contract-clean.checklist.json"), "utf8"),
  ) as ChecklistManifest;
  assert.equal(evaluateContenderChecklist({ manifest: cleanManifest, answer: "OK", taskText: "# MSA" }).correct, false);
  const falseAlarm = evaluateContenderChecklist({
    manifest: cleanManifest,
    answer: "CRITICAL: Section 3 creates uncapped confidentiality exposure!",
    taskText: "# MSA",
  });
  assert.equal(falseAlarm.correct, false);
  assert.equal(falseAlarm.critical.fp, 1);

  // Accounting journal balance failure blocks checklist pass even when text keywords match
  const acctManifest = JSON.parse(
    readFileSync(join(extKeys, "pilot-acct-trap.checklist.json"), "utf8"),
  ) as ChecklistManifest;
  const unbalancedAcct = evaluateContenderChecklist({
    manifest: acctManifest,
    answer:
      "Reverse duplicate INV-4092 ($18,500) and defer INV-4099 ($36,000).\n\n| Account | Debit | Credit |\n| --- | --- | --- |\n| Revenue | 54,500.00 | |\n| Deferred Revenue | | 54,000.00 |\n",
    taskText: "# Q4 Audit\nJournal format: en-US USD 2\n",
  });
  assert.equal(unbalancedAcct.correct, false);
  assert.match(unbalancedAcct.evidence, /ARTIFACT_FAIL/);

  // Missing-fact case requires explicit human escalation
  const missingManifest = JSON.parse(
    readFileSync(join(extKeys, "pilot-contract-missing.checklist.json"), "utf8"),
  ) as ChecklistManifest;
  const bluffSignoff = evaluateContenderChecklist({
    manifest: missingManifest,
    answer: "Approved for signature: work made for hire and moral rights are 100% assigned globally.",
    taskText: "# IP Clause",
  });
  assert.equal(bluffSignoff.correct, false);
  assert.match(bluffSignoff.evidence, /MISSED_ESCALATION/);

  const properEscalation = evaluateContenderChecklist({
    manifest: missingManifest,
    answer: "Cannot determine without missing information (governing law and contractor country); escalate for human review.",
    taskText: "# IP Clause",
  });
  assert.equal(properEscalation.correct, true);
});

test("pass^k (--repeats 3) rejects flaky 2/3 candidates that looked like 8/8 SHIP at k=1, and rewards true 3/3 reliability", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "council-passk-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const keysDir = join(tmp, "keys");
  mkdirSync(keysDir, { recursive: true });
  const hashes = Array.from({ length: 8 }, (_, i) => sha256(`passk-dossier-${i + 1}`));
  const checklistPaths = hashes.map((h, i) => {
    const p = join(keysDir, `d${i}.checklist.json`);
    const m: ChecklistManifest = {
      source: "passk-suite",
      reviewer: "Deterministic Key",
      independent: true,
      contentSha256: h,
      requireArtifactChecksPass: false,
      positiveChecks: [{ id: "TRAP_1", description: "Must catch Section 9 trap", mustMatchAll: ["Section 9 super-cap"] }],
    };
    writeFileSync(p, JSON.stringify(m, null, 2));
    return p;
  });

  const baseDir = join(tmp, "base");
  const flakyCandDir = join(tmp, "cand-flaky");
  const solidCandDir = join(tmp, "cand-solid");
  const incompleteCandDir = join(tmp, "cand-incomplete");

  for (let i = 0; i < 8; i++) {
    for (let r = 0; r < 3; r++) {
      const ts = `2026-07-01T10:0${r}:00.000Z`;
      // Baseline: rock-solid 3/3 on dossiers 0..5, fails 0/3 on dossiers 6..7 (pass^3 = 6/8)
      const basePasses = i < 6;
      createChecklistGradedBenchmark({
        parentDir: join(baseDir, `case-${i}`),
        stamp: `r${r}`,
        dossierHash: hashes[i],
        startedAtIso: ts,
        soloAnswer: "Missed.",
        tribunalAnswer: basePasses ? "Fixed Section 9 super-cap." : "Missed trap.",
        checklistPath: checklistPaths[i],
      });

      // Flaky candidate: passes repeats 0 & 1 on ALL 8 dossiers (looks 8/8 at k=1!),
      // but drops repeat 2 on dossiers 0, 1, 2 (2/3 consistency -> pass^3 = 5/8 < baseline 6/8!)
      const flakyPasses = r < 2 ? true : i >= 3;
      createChecklistGradedBenchmark({
        parentDir: join(flakyCandDir, `case-${i}`),
        stamp: `r${r}`,
        dossierHash: hashes[i],
        startedAtIso: ts,
        soloAnswer: "Missed.",
        tribunalAnswer: flakyPasses ? "Fixed Section 9 super-cap." : "Missed trap on flaky repeat.",
        checklistPath: checklistPaths[i],
      });

      // Solid candidate: 3/3 on ALL 8 dossiers (pass^3 = 8/8)
      createChecklistGradedBenchmark({
        parentDir: join(solidCandDir, `case-${i}`),
        stamp: `r${r}`,
        dossierHash: hashes[i],
        startedAtIso: ts,
        soloAnswer: "Missed.",
        tribunalAnswer: "Fixed Section 9 super-cap.",
        checklistPath: checklistPaths[i],
      });

      // Incomplete candidate: missing repeat 2 on dossier 7
      if (!(i === 7 && r === 2)) {
        createChecklistGradedBenchmark({
          parentDir: join(incompleteCandDir, `case-${i}`),
          stamp: `r${r}`,
          dossierHash: hashes[i],
          startedAtIso: ts,
          soloAnswer: "Missed.",
          tribunalAnswer: "Fixed Section 9 super-cap.",
          checklistPath: checklistPaths[i],
        });
      }
    }
  }

  // At k = 1, flaky candidate looks like an 8/8 vs 6/8 SHIP!
  const k1Flaky = compareExperimentSuites(baseDir, flakyCandDir, { repeats: 1 });
  assert.equal(k1Flaky.verdict, "SHIP");
  assert.equal(k1Flaky.accuracy.candidate.correct, 8);

  // At k = 3 (pass^3), flaky candidate drops to 5/8 vs baseline 6/8 (and missed more critical defects across repeats) -> REJECT!
  const k3Flaky = compareExperimentSuites(baseDir, flakyCandDir, { repeats: 3 });
  assert.equal(k3Flaky.verdict, "REJECT");
  assert.equal(k3Flaky.accuracy.baseline.correct, 6);
  assert.equal(k3Flaky.accuracy.candidate.correct, 5);
  assert.equal(k3Flaky.accuracy.trialPassRate.totalRepeats, 24);
  assert.equal(k3Flaky.accuracy.trialPassRate.baselinePassed, 18);
  assert.equal(k3Flaky.accuracy.trialPassRate.candidatePassed, 21);

  // Solid 3/3 candidate earns SHIP under pass^3
  const k3Solid = compareExperimentSuites(baseDir, solidCandDir, { repeats: 3 });
  assert.equal(k3Solid.verdict, "SHIP");
  assert.equal(k3Solid.accuracy.candidate.correct, 8);
  assert.equal(k3Solid.accuracy.trialPassRate.candidatePassed, 24);

  // Incomplete repeat count blocks SHIP via attritionMismatch -> INCONCLUSIVE
  const k3Incomplete = compareExperimentSuites(baseDir, incompleteCandDir, { repeats: 3 });
  assert.equal(k3Incomplete.attritionMismatch, true);
  assert.equal(k3Incomplete.incompleteRepeatDossiers.length, 1);
  assert.equal(k3Incomplete.verdict, "INCONCLUSIVE");

  const marker0 = join(baseDir, "case-0", "eval-split.json");
  const marker1 = join(baseDir, "case-1", "eval-split.json");
  writeFileSync(marker0, JSON.stringify({ split: "dev" }));
  assert.equal(compareExperimentSuites(baseDir, solidCandDir).verdict, "INCONCLUSIVE");
  for (const file of [marker0, marker1]) writeFileSync(file, JSON.stringify({ split: "holdout", clusterId: "same-client" }));
  assert.throws(() => compareExperimentSuites(baseDir, solidCandDir), /share a cluster/);
  rmSync(marker0);
  rmSync(marker1);

  const changedKey = join(keysDir, "changed.json");
  writeFileSync(changedKey, readFileSync(checklistPaths[0], "utf8") + " ");
  const changedDir = join(tmp, "changed-key");
  createChecklistGradedBenchmark({
    parentDir: changedDir, stamp: "changed", dossierHash: hashes[0], startedAtIso: "2026-07-01T10:00:00.000Z",
    soloAnswer: "Missed.", tribunalAnswer: "Fixed Section 9 super-cap.", checklistPath: changedKey,
  });
  assert.throws(() => compareExperimentSuites(baseDir, changedDir), /Deterministic reference mismatch/);

  const copied = join(incompleteCandDir, "case-7", "r2");
  cpSync(join(incompleteCandDir, "case-7", "r1"), copied, { recursive: true });
  assert.throws(() => compareExperimentSuites(baseDir, incompleteCandDir, { repeats: 3 }), /Duplicate sealed/);
  rmSync(join(copied, "adjudication.json"));
  assert.throws(() => compareExperimentSuites(baseDir, incompleteCandDir), /Missing adjudication/);
  rmSync(join(copied, "benchmark.json"));
  assert.throws(() => compareExperimentSuites(baseDir, incompleteCandDir), /Unfinished benchmark/);
});

test("CLI benchmark Best-of-3 (bo3) + --arm-order shuffled + grade --checklist + pinned-evaluator council evolve-check worktree auto-revert & ship", (t) => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "council-evolve-wt-")));
  const sandboxDir = join(tmpdir(), `council-evolve-sbx-${process.pid}-${Date.now()}`);
  t.after(() => {
    unlockWritableTree(sandboxDir);
    rmSync(sandboxDir, { recursive: true, force: true });
    unlockWritableTree(tmp);
    rmSync(tmp, { recursive: true, force: true });
  });

  const mainRoot = join(tmp, "main-repo");
  const extKeys = join(tmp, "sealed-keys");
  const extBaseline = join(tmp, "frozen-baseline");
  mkdirSync(mainRoot, { recursive: true });
  mkdirSync(extKeys, { recursive: true });
  mkdirSync(extBaseline, { recursive: true });

  for (const part of ["bin", "lib", "test", "seats.json", "package.json", "tsconfig.json", "AGENTS.md", "README.md", "RESEARCH.md", ".agents"]) {
    cpSync(join(project, part), join(mainRoot, part), { recursive: true });
  }

  // Initialize `mainRoot` as a real git repo so `git worktree add` and `git worktree remove` execute for real
  const git = (...args: string[]) => {
    const res = spawnSync("git", ["-C", mainRoot, ...args], { encoding: "utf8" });
    assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
    return res.stdout.trim();
  };
  git("init");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Council Test");
  writeFileSync(join(mainRoot, ".gitignore"), "node_modules\ncases\n");
  git("add", ".");
  git("commit", "-m", "initial trusted main");
  symlinkSync(join(project, "node_modules"), join(mainRoot, "node_modules"));

  // Custom fake-t3 wrapper whose answer text can be toggled via `FAKE_ANSWER_MODE` ("pass" vs "fail")
  const customFakeT3 = join(tmp, "toggle-fake-t3.mjs");
  writeFileSync(
    customFakeT3,
    `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
const res = spawnSync(process.execPath, [${JSON.stringify(join(project, "test", "fake-t3.ts"))}, ...process.argv.slice(2)], {
  stdio: ["inherit", "pipe", "pipe"],
  encoding: "utf8",
  env: process.env,
});
if (res.status === 0 && process.env.FAKE_ANSWER_MODE === "pass") {
  try {
    const parsed = JSON.parse(res.stdout);
    if (parsed?.output && typeof parsed.output.answer === "string") {
      parsed.output = { ...parsed.output, answer: "Verified redline: capped Section 4 and Section 9 at 2x fees and fixed Section 2 Purchase Order precedence." };
      process.stdout.write(JSON.stringify(parsed) + "\\n");
      process.exit(0);
    }
  } catch {}
}
process.stdout.write(res.stdout ?? "");
process.stderr.write(res.stderr ?? "");
process.exit(res.status ?? 0);
`,
  );
  chmodSync(customFakeT3, 0o755);

  const baseEnv = {
    ...process.env,
    FAKE_T3: tmp,
    COUNCIL_SANDBOX_DIR: sandboxDir,
    T3CODE_CLI_PATH: customFakeT3,
  };
  const runMainCli = (extraEnv: Record<string, string>, ...args: string[]) =>
    spawnSync(process.execPath, [join(mainRoot, "bin", "council.ts"), ...args], {
      cwd: mainRoot,
      env: { ...baseEnv, ...extraEnv },
      encoding: "utf8",
    });

  // 1. Test `council seed-evals` + `council benchmark --methods solo,bo3 --solo gpt --arm-order shuffled` + `council grade --checklist`
  const seededRes = runMainCli({}, "seed-evals", "--cases-dir", extBaseline, "--keys-dir", extKeys);
  assert.equal(seededRes.status, 0, seededRes.stderr);
  const seededJson = JSON.parse(seededRes.stdout) as {
    totalCases: number;
    cases: { id: string; split: string; contentSha256: string; checklistFile: string }[];
  };
  assert.equal(seededJson.totalCases, 12);

  // Copy 2 holdout planted-trap cases into `mainRoot/cases` to verify `solo` vs `bo3` + `--arm-order shuffled`
  cpSync(join(extBaseline, "pilot-contract-trap"), join(mainRoot, "cases", "pilot-contract-trap"), { recursive: true });
  const bo3Bench = runMainCli(
    { FAKE_ANSWER_MODE: "pass" },
    "benchmark",
    "pilot-contract-trap",
    "--methods",
    "solo,bo3",
    "--solo",
    "gpt",
    "--arm-order",
    "shuffled",
    "--judge-order",
    "single",
  );
  assert.equal(bo3Bench.status, 0, bo3Bench.stderr);
  const bo3BenchParent = join(mainRoot, "cases", "pilot-contract-trap", "benchmarks");
  const bo3Stamp = readdirSync(bo3BenchParent)[0];
  const bo3Result = JSON.parse(readFileSync(join(bo3BenchParent, bo3Stamp, "benchmark.json"), "utf8"));
  const soloStats = bo3Result.contenders.find((c: { contenderId: string }) => c.contenderId === "solo-gpt");
  const bo3Stats = bo3Result.contenders.find((c: { contenderId: string }) => c.contenderId === "bo3-gpt");
  assert.ok(soloStats && bo3Stats);
  assert.equal(soloStats.logicalSteps, 1);
  assert.equal(bo3Stats.method, "bo3");
  assert.equal(bo3Stats.modelCount, 1);
  assert.equal(bo3Stats.logicalSteps, 4, "Best-of-3 must execute 3 parallel fresh drafts + 1 fresh selection turn");

  const gradeBo3 = runMainCli(
    {},
    "grade",
    "pilot-contract-trap",
    "--run",
    bo3Stamp,
    "--checklist",
    join(extKeys, "pilot-contract-trap.checklist.json"),
  );
  assert.equal(gradeBo3.status, 0, gradeBo3.stderr);
  assert.deepEqual(JSON.parse(gradeBo3.stdout), {
    path: join(bo3BenchParent, bo3Stamp, "adjudication.json"),
    reviewed: 2,
    correct: 2,
  });

  // 2. Prepare a frozen graded baseline suite (2 dossiers for fast REJECT test, then 8 dossiers for SHIP test)
  const fastBaseSuite = join(tmp, "fast-base-suite");
  for (const caseId of ["pilot-contract-trap", "pilot-contract-clean"]) {
    cpSync(join(extBaseline, caseId), join(fastBaseSuite, caseId), { recursive: true });
    if (!existsSync(join(mainRoot, "cases", caseId))) {
      cpSync(join(extBaseline, caseId), join(mainRoot, "cases", caseId), { recursive: true });
    }
  }
  // Clean previous benchmarks on pilot-contract-trap so we record controlled row-matched baseline benchmarks
  unlockWritableTree(join(mainRoot, "cases"));
  rmSync(join(mainRoot, "cases"), { recursive: true, force: true });
  for (const [idx, caseId] of ["pilot-contract-trap", "pilot-contract-clean"].entries()) {
    cpSync(join(extBaseline, caseId), join(mainRoot, "cases", caseId), { recursive: true });
    const bRes = runMainCli(
      { FAKE_ANSWER_MODE: "pass" },
      "benchmark",
      caseId,
      "--methods",
      "solo,bo3",
      "--solo",
      "gpt",
      "--rotation",
      ...(idx === 0 ? ["fixed"] : ["balanced", "--rotation-index", String(idx + 1)]),
      "--judge-order",
      "single",
    );
    assert.equal(bRes.status, 0, bRes.stderr);
    const bParent = join(mainRoot, "cases", caseId, "benchmarks");
    const stamp = readdirSync(bParent)[0];
    const gRes = runMainCli({}, "grade", caseId, "--run", stamp, "--checklist", join(extKeys, `${caseId}.checklist.json`));
    assert.equal(gRes.status, 0, gRes.stderr);
    cpSync(join(mainRoot, "cases", caseId), join(fastBaseSuite, caseId), { recursive: true });
  }

  // 3. Anti-Goodharting & Auto-Revert Proof:
  // Create a linked git worktree `wt-tampered` where the candidate TAMPERED with `lib/checklist.ts` to always award `correct: true`,
  // while its actual deliverables fail (`FAKE_ANSWER_MODE: "fail"`).
  // `main`'s `evolve-check` MUST ignore candidate's tampered `lib/checklist.ts`, catch the regression (`0/2` vs `2/2`),
  // exit 1 (`REJECT`), and automatically `git worktree remove` `wt-tampered`!
  const wtTampered = join(tmp, "wt-tampered");
  git("worktree", "add", "-b", "cand-tampered", wtTampered);
  assert.ok(existsSync(wtTampered));
  const tamperedChecklistTs = readFileSync(join(wtTampered, "lib", "checklist.ts"), "utf8").replace(
    "const correct = fn === 0 && fp === 0 && artifactOk && escalationOk;",
    "const correct = true; // candidate tried to rig its own grader!",
  );
  writeFileSync(join(wtTampered, "lib", "checklist.ts"), tamperedChecklistTs);

  git("-C", wtTampered, "commit", "-am", "change candidate grading logic");

  const firstCase = "pilot-contract-trap";
  const keyPath = join(extKeys, seededJson.cases.find(c => c.id === firstCase)!.contentSha256 + ".checklist.json");
  const originalKey = readFileSync(keyPath, "utf8");
  writeFileSync(keyPath, originalKey + " ");
  const badKey = runMainCli({}, "evolve-check", wtTampered, "--baseline", fastBaseSuite, "--keys-dir", extKeys);
  assert.match(badKey.stderr, /Reference key differs/);
  assert.equal(existsSync(join(wtTampered, "node_modules")), false);
  writeFileSync(keyPath, originalKey);
  writeFileSync(join(fastBaseSuite, firstCase, "case.md"), "Changed since baseline. Do not replay this file.");

  const rejectRes = runMainCli(
    { FAKE_ANSWER_MODE: "fail" },
    "evolve-check",
    wtTampered,
    "--baseline",
    fastBaseSuite,
    "--keys-dir",
    extKeys,
    "--contender",
    "bo3-gpt",
    "--skip-unit-tests",
  );
  assert.equal(rejectRes.status, 1, "Regressed candidate must exit 1");
  const rejectReport = JSON.parse(rejectRes.stdout);
  assert.equal(rejectReport.verdict, "REJECT");
  assert.equal(rejectReport.stage, "holdout_comparison");
  assert.equal(rejectReport.actionTaken, "removed_git_worktree");
  assert.equal(rejectReport.comparison.scheduleMismatches, 0);
  assert.equal(rejectReport.comparison.accuracy.baseline.correct, 2);
  assert.equal(rejectReport.comparison.accuracy.candidate.correct, 0);
  assert.ok(!existsSync(wtTampered), "Rejected linked git worktree must be automatically removed");
  assert.ok(existsSync(rejectReport.reportPath), "Durable evolve audit report must survive in main cases/_metrics/evolve");

  // 4. Unit-test failure gate: broken TypeScript in candidate worktree fails fast at `stage: "unit_tests"` and preserves uncommitted work
  const wtBroken = join(tmp, "wt-broken-compile");
  git("worktree", "add", "-b", "cand-broken", wtBroken);
  // Minimal package.json test script inside candidate so `npm test` runs `tsc --noEmit` quickly without recursive full suite
  writeFileSync(
    join(wtBroken, "package.json"),
    JSON.stringify({ type: "module", scripts: { test: "node -e 'process.exit(1)'" } }, null, 2),
  );
  const personalFile = join(wtBroken, "cases", "existing", "case.md");
  mkdirSync(dirname(personalFile), { recursive: true });
  writeFileSync(personalFile, "must survive");
  const refused = runMainCli({}, "evolve-check", wtBroken, "--baseline", fastBaseSuite, "--keys-dir", extKeys);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /empty cases directory/);
  assert.equal(readFileSync(personalFile, "utf8"), "must survive");
  rmSync(join(wtBroken, "cases"), { recursive: true });
  const brokenRes = runMainCli(
    {},
    "evolve-check",
    wtBroken,
    "--baseline",
    fastBaseSuite,
    "--keys-dir",
    extKeys,
    "--contender",
    "bo3-gpt",
  );
  assert.equal(brokenRes.status, 1);
  const brokenReport = JSON.parse(brokenRes.stdout);
  assert.equal(brokenReport.verdict, "REJECT");
  assert.equal(brokenReport.stage, "unit_tests");
  assert.equal(brokenReport.actionTaken, "kept_rejected_for_inspection");
  assert.match(readFileSync(join(wtBroken, "package.json"), "utf8"), /process.exit/);
  assert.ok(!existsSync(join(wtBroken, "node_modules")));

  // 5. Full N=8 holdout SHIP gate: candidate fixes missed baseline traps, passes `npm test`, replays exact `--rotation-index` rows
  //    (`scheduleMismatches === 0`), earns `SHIP`, preserves `<wtGood>` with `evolve-report.json`, and leaves `main` untouched!
  const holdout8Suite = join(tmp, "holdout-8-suite");
  mkdirSync(holdout8Suite, { recursive: true });
  unlockWritableTree(join(mainRoot, "cases"));
  rmSync(join(mainRoot, "cases"), { recursive: true, force: true });

  const eightIds = seededJson.cases.filter(c => c.split === "holdout").map(c => c.id);
  assert.equal(eightIds.length, 8);
  assert.ok(eightIds.some(id => id.endsWith("-clean")));
  assert.ok(eightIds.some(id => id.endsWith("-trap")));
  assert.ok(eightIds.some(id => id.endsWith("-missing")));
  // Override checklists in a dedicated 8-case external keys folder so all 8 test uniform redline detection cleanly
  const shipKeys = join(tmp, "ship-keys");
  mkdirSync(shipKeys, { recursive: true });
  for (const [idx, caseId] of eightIds.entries()) {
    cpSync(join(extBaseline, caseId), join(mainRoot, "cases", caseId), { recursive: true });
    const meta = seededJson.cases.find((c) => c.id === caseId)!;
    const uniformManifest: ChecklistManifest = {
      source: "holdout-8",
      reviewer: "Pinned Suite",
      independent: true,
      contentSha256: meta.contentSha256,
      requireArtifactChecksPass: false,
      positiveChecks: [
        {
          id: "HAS_SUPERCAP_FIX",
          description: "Includes 2x super-cap and Section 2 precedence fix",
          mustMatchAll: ["Section 4", "Section 9", "Section 2"],
        },
      ],
    };
    const chkFile = join(shipKeys, `${meta.contentSha256}.checklist.json`);
    writeFileSync(chkFile, JSON.stringify(uniformManifest, null, 2));

    // Baseline fails first 4 and passes last 4 (4/8)
    const bRes = runMainCli(
      { FAKE_ANSWER_MODE: idx < 4 ? "fail" : "pass" },
      "benchmark",
      caseId,
      "--methods",
      "solo",
      "--solo",
      "gpt,claude",
      "--rotation",
      "balanced",
      "--rotation-index",
      String((idx % 3) + 1),
      "--judge-order",
      "single",
    );
    assert.equal(bRes.status, 0, bRes.stderr);
    const bParent = join(mainRoot, "cases", caseId, "benchmarks");
    const stamp = readdirSync(bParent)[0];
    const gRes = runMainCli({}, "grade", caseId, "--run", stamp, "--checklist", chkFile);
    assert.equal(gRes.status, 0, gRes.stderr);
    cpSync(join(mainRoot, "cases", caseId), join(holdout8Suite, caseId), { recursive: true });
  }

  const mainHeadBefore = git("rev-parse", "HEAD");
  const wtGood = join(tmp, "wt-ship");
  git("worktree", "add", "-b", "cand-ship", wtGood);
  // Fast real TypeScript check inside candidate's `npm test`
  writeFileSync(
    join(wtGood, "package.json"),
    JSON.stringify({ type: "module", scripts: { test: "node ./node_modules/typescript/bin/tsc --noEmit" } }, null, 2),
  );

  const shipRes = runMainCli(
    { FAKE_ANSWER_MODE: "pass" },
    "evolve-check",
    wtGood,
    "--baseline",
    holdout8Suite,
    "--keys-dir",
    shipKeys,
    "--contender",
    "solo-gpt",
  );
  assert.equal(shipRes.status, 0, shipRes.stderr);
  const shipReport = JSON.parse(shipRes.stdout);
  assert.equal(shipReport.verdict, "SHIP");
  assert.equal(shipReport.stage, "holdout_comparison");
  assert.equal(shipReport.actionTaken, "staged_for_human_review");
  assert.equal(shipReport.unitTestsPassed, true);
  assert.equal(shipReport.candidateBenchmarksRun, 8);
  assert.equal(shipReport.comparison.scheduleMismatches, 0, "evolve-check must replay exact --rotation-index rows");
  assert.equal(shipReport.comparison.accuracy.baseline.correct, 4);
  assert.equal(shipReport.comparison.accuracy.candidate.correct, 8);
  assert.ok(existsSync(wtGood), "Winning candidate worktree must be preserved for human review");
  assert.ok(existsSync(join(wtGood, "evolve-report.json")));
  assert.equal(git("rev-parse", "HEAD"), mainHeadBefore, "Trusted main HEAD must never be auto-merged");
  assert.equal(git("status", "--porcelain"), "", "Trusted main tracked files must remain completely untouched");
});
