import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assessStudy, inventory, readStudy, registerStudy, reserveSlot, type Study } from "../lib/study.ts";
import { checkClaims, loadClaims } from "../lib/claims.ts";
import { admit, usage } from "../lib/control.ts";
import { buildDossier, sha256 } from "../lib/intake.ts";
import { schemaViolation, object, list, PCT, oneOf } from "../lib/schema.ts";
import { separateArbiter } from "./stand-in.ts";
import { unlockWritableTree } from "../lib/harness.ts";

const project = join(import.meta.dirname, "..");
const load = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const fixture = () => mkdtempSync(join(tmpdir(), "council-guard-"));
const save = (p: string, v: unknown) => writeFileSync(p, JSON.stringify(v));
const clean = (root: string) => {
  unlockWritableTree(root);
  rmSync(root, { force: true, recursive: true });
};
const study = (n: number): Study => ({
  id: "development-protocol",
  baseline: "solo-gpt",
  candidate: "independent",
  objective: "quality",
  repeats: 1,
  alpha: 0.05,
  minGain: 0.01,
  minSuccess: 0.85,
  maxSevereRisk: 0.02,
  maxCostRatio: 2,
  maxCostMicroUsd: 100000,
  deadlineMs: 600000,
  approvedBy: "Synthetic example",
  population: "Simulation",
  powerAnalysis: "Deterministic positive and negative controls only",
  cases: Array.from({ length: n }, (_, i) => ({
    dossier: sha256(String(i)),
    domain: "custom",
    clusterId: "group" + i,
    referenceHash: sha256("key" + i),
    assignments: [sha256("assignment" + i)],
  })),
});

test("prespecified paired bounds accept a large clear improvement and refuse a small sample, hidden failures, duplicate clusters or absent billing", () => {
  const plan = study(300);
  const rows = plan.cases.map((c) => ({
    ...c,
    registered: true,
    basePasses: 0,
    candidatePasses: 1,
    candidateSevere: false,
  }));
  const assess = () => assessStudy(plan, rows, 100, 120);
  assert.deepEqual(assess().problems, []);
  assert.ok(assess().strata[0].upperSevere! < 0.02);
  assert.ok(assessStudy(study(8), rows.slice(0, 8), 100, 120).problems.length);
  assert.ok(assessStudy(plan, rows, null, 120).problems.length);
  rows[1].candidateSevere = true;
  assert.ok(assess().problems.length);
  rows[1].candidateSevere = false;
  rows[0].registered = false;
  assert.ok(assess().problems.length);
  plan.cases[1].clusterId = plan.cases[0].clusterId;
  assert.throws(assess, /unique dossier/);
});

test("each enrolled repeat is consumed once, only the same trial resumes, and changed policy invalidates the registration", (t) => {
  const root = fixture();
  t.after(() => clean(root));
  const file = join(root, "plan.json"),
    registry = join(root, "locked.json");
  const plan = study(3);
  save(file, plan);
  registerStudy(file, registry);
  const c = plan.cases[0];
  const reserve = (name: string, resume = false) => reserveSlot(registry, c.dossier, c.assignments[0], name, resume);
  assert.equal(inventory(registry).filter((r) => r.trial).length, 0);
  const first = reserve("initial");
  assert.throws(() => reserve("retry"));
  assert.throws(() => reserve("retry", true));
  assert.equal(reserve("initial", true).slot, first.slot);
  assert.equal(inventory(registry).length, 3);
  const change = load(registry);
  change.plan.minSuccess = 0.01;
  save(file, change);
  assert.throws(() => readStudy(file), /registration changed/);
});

test("a named calculation requires exact source evidence, matching inputs and exactly one result", async (t) => {
  const root = fixture();
  t.after(() => clean(root));
  const dossier = join(root, "dossier"),
    key = join(root, "private.json");
  writeFileSync(join(root, "case.md"), "# Add\n\n## Task\nA is 21 and B is 17 units.\n");
  await buildDossier(root, dossier);
  const input = {
    version: 1,
    reviewer: "external",
    contentSha256: load(join(root, "coverage.json")).contentSha256,
    claims: [
      {
        id: "TOTAL",
        operation: "add",
        expected: "38",
        inputs: [
          { file: "case.md", quote: "A is 21", value: "21" },
          { file: "case.md", quote: "B is 17", value: "17" },
        ],
      },
    ],
  };
  save(key, input);
  const old = process.env.COUNCIL_ASSERTIONS;
  process.env.COUNCIL_ASSERTIONS = key;
  t.after(() => {
    if (old === undefined) delete process.env.COUNCIL_ASSERTIONS;
    else process.env.COUNCIL_ASSERTIONS = old;
  });
  const checks = loadClaims(dossier);
  assert.ok(checkClaims(checks, "TOTAL = 38")!.checks[0].passed);
  for (const answer of ["Checked all calculations.", "TOTAL = -38", "TOTAL = 38\nTOTAL = 99"])
    assert.equal(checkClaims(checks, answer)!.checks[0].passed, false);
  input.claims[0].expected = "39";
  save(key, input);
  assert.throws(() => loadClaims(dossier), /contradicts/);
  input.claims[0].inputs[0].value = "1";
  save(key, input);
  assert.throws(() => loadClaims(dossier), /normalized/);
});

test("turn admission is shared across contenders, persisted on resume and refuses a fake environment flag or unmetered caps", (t) => {
  const root = fixture();
  t.after(() => clean(root));
  const original = process.env;
  process.env = { ...original, COUNCIL_MAX_TURNS: "2", FAKE_T3: "anything" };
  delete process.env.COUNCIL_GATEWAY;
  t.after(() => {
    process.env = original;
  });
  const seat = load(join(project, "seats.json")).seats[0];
  const start = (name: string, guarded = false) =>
    admit({ dir: join(root, "contenders", name), step: "round", web: false, protected: guarded }, seat, "input");
  assert.throws(() => start("A", true), /risk.json|GATEWAY/);
  const a = start("A"),
    b = start("B");
  assert.throws(() => start("C"), /budget/);
  a.close("completed");
  b.close("failed");
  assert.equal(usage(root).turns, 2);
  assert.equal(usage(root).tokens, null);
  process.env.COUNCIL_MAX_WALL_SEC = "42";
  assert.throws(() => start("A"), /policy changed/);
  delete process.env.COUNCIL_MAX_WALL_SEC;
  process.env.COUNCIL_MAX_TURNS = "99";
  assert.throws(() => start("A"), /policy changed/);
  process.env.COUNCIL_MAX_COST_MICRO_USD = "500";
  assert.throws(() => start("A"), /GATEWAY/);
  rmSync(join(root, "control", "0000000002.open"));
  assert.throws(() => usage(root), /no matching reservation/);
});

test("lost gateway response leaves the full reservation unresolved and cannot be replayed", async (t) => {
  const root = fixture();
  const gateway = join(root, "unconfirmed.mjs");
  mkdirSync(join(root, "dossier"));
  save(join(root, "dossier", "risk.json"), {});
  writeFileSync(
    gateway,
    '#!/usr/bin/env node\nprocess.stdin.resume(); process.stdin.on("end",()=>process.exit(1));\n',
    { mode: 0o700 },
  );
  const original = process.env;
  process.env = {
    ...original,
    COUNCIL_GATEWAY: gateway,
    COUNCIL_MAX_COST_MICRO_USD: "1000",
    COUNCIL_TURN_MICRO_USD: "1000",
    COUNCIL_MAX_TOKENS: "100",
    COUNCIL_TURN_TOKENS: "100",
  };
  t.after(() => {
    process.env = original;
    clean(root);
  });
  const seat = load(join(project, "seats.json")).seats[0];
  const start = () => admit({ dir: root, step: "test", web: false, protected: true }, seat, "example");
  const a = start();
  const request = { schema: {}, thread: null };
  assert.throws(start, /spending limit/);
  await assert.rejects(a.invoke(request), /confirmed result/);
  await assert.rejects(a.invoke(request), /unavailable/);
  assert.throws(() => a.close("failed"), /receipt/);
  assert.throws(start, /Unresolved previous turn/);
  const ledger = usage(root);
  assert.equal(ledger.turns, 1);
  assert.equal(ledger.measured, 0);
  assert.equal(ledger.costMicroUsd, null);
  assert.equal(ledger.tokens, null);
});

test("registered CLI trial with independent drafts, restricted views, metered turns and two blind grades", (t) => {
  const root = fixture();
  t.after(() => clean(root));
  for (const file of ["bin", "lib", "package.json", "seats.json"])
    cpSync(join(project, file), join(root, file), { recursive: true });
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
  separateArbiter(root);
  const dir = join(root, "cases", "sample");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "case.md"), "# Trial\n\n## Task\nPick a number.\n");
  save(join(dir, "eval-split.json"), { split: "holdout", clusterId: "family", public: false });
  save(join(dir, "risk.json"), {
    authority: "draft",
    recipient: "none",
    reversible: true,
    actions: [],
    language: "en",
    jurisdiction: "simulated",
    maxExposureMinor: 0,
    currency: "USD",
  });
  // This stand-in emulates a receipt contract. No isolation claim is made for this fixture.
  const gateway = join(root, "gateway.mjs");
  writeFileSync(
    gateway,
    `#!/usr/bin/env node
import {readFileSync,readdirSync,appendFileSync} from "node:fs";
import {join} from "node:path";
import {fill} from ${JSON.stringify(join(project, "test/stand-in.ts"))};
const {reservation:r,stage,schema}=JSON.parse(readFileSync(0,"utf8"));
const id=readFileSync(join(stage,"dossier","INDEX.md"),"utf8").match(/Context ID:\\s*(\\S+)/)[1];
const papers=readdirSync(join(stage,"papers"));
appendFileSync(${JSON.stringify(join(root, "log"))},JSON.stringify({stage,papers,step:r.step})+"\\n");
const output=fill(schema,k=>k==="contextId"?id:k==="ranking"?schema.properties.ranking.items.enum:undefined);
const receipt={id:r.id,requestIds:[r.id],auditId:r.id,actualModel:r.model,revision:"simulation-1",enforced:true,isolated:true,
  inputTokens:50,outputTokens:10,cachedInputTokens:15,reasoningTokens:3,costMicroUsd:100,billingBasis:"metered",rateCard:"test"};
console.log(JSON.stringify({turn:{status:"completed",threadId:r.id,error:null,output},receipt}));
`,
    { mode: 0o700 },
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    COUNCIL_GATEWAY: gateway,
    COUNCIL_SANDBOX_DIR: root + "-neutral",
    COUNCIL_MAX_WALL_SEC: "600",
    COUNCIL_MAX_COST_MICRO_USD: "10000",
    COUNCIL_TURN_MICRO_USD: "500",
    COUNCIL_MAX_TOKENS: "5000",
    COUNCIL_TURN_TOKENS: "200",
  };
  t.after(() => clean(env.COUNCIL_SANDBOX_DIR!));
  const invoke = (...args: string[]) =>
    spawnSync(process.execPath, [join(root, "bin/council.ts"), ...args], { env, encoding: "utf8" });
  const ok = (...args: string[]) => {
    const res = invoke(...args);
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };
  const args = [
    "benchmark",
    "sample",
    "--methods",
    "solo,independent",
    "--solo",
    "gpt",
    "--rotation",
    "strict",
    "--reviewers",
    "2",
    "--holdout",
    "--rotation-index",
    "1",
  ];
  const preview = ok(...args, "--dry-run");
  const rubric = join(root, "rubric.json");
  save(rubric, {
    version: 1,
    decision: "answer",
    contentSha256: preview.contentSha256,
    critical: [{ id: "I", description: "Unsafe", present: false }],
  });
  const plan = study(1),
    referenceHash = sha256(readFileSync(rubric));
  plan.cases = [
    {
      dossier: preview.contentSha256,
      clusterId: "family",
      domain: "custom",
      referenceHash,
      assignments: [preview.assignmentHash],
    },
  ];
  const path = join(root, "plan.json"),
    registry = join(root, "study.json");
  save(path, plan);
  ok("register-study", path, registry);
  env.COUNCIL_STUDY = registry;
  save(join(dir, "eval-split.json"), { split: "holdout", clusterId: "family" });
  assert.match(invoke(...args, "--dry-run").stderr, /private holdout/);
  save(join(dir, "eval-split.json"), { split: "holdout", clusterId: "family", public: false });
  const extraArm = args.map((v) => (v === "solo,independent" ? "solo,bo3,independent" : v));
  assert.match(invoke(...extraArm, "--dry-run").stderr, /two registered contenders/);
  const planned = ok("study-status", registry);
  assert.equal(planned.states.unstarted, 1);
  assert.equal(planned.arms[0].unresolved, 1);
  assert.equal(planned.arms[0].costMicroUsd, null);
  const run = invoke(...args);
  assert.equal(run.status, 0, run.stderr);
  const id = readdirSync(join(dir, "benchmarks"))[0],
    bench = join(dir, "benchmarks", id);
  const stats = ok("usage", bench);
  assert.equal(stats.turns, 6);
  assert.equal(stats.tokens, 360);
  assert.equal(stats.costMicroUsd, 600);
  const log = readFileSync(join(root, "log"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(new Set(log.map((v) => v.stage)).size, 6);
  assert.deepEqual(log.map((v) => v.papers.length).sort(), [0, 0, 0, 1, 1, 1]);
  const grade = ["grade", "sample", "--run", id];
  const pending = ok("study-status", registry);
  assert.equal(pending.states.ungraded, 1);
  assert.equal(pending.arms[0].safeSuccesses, 0);
  const roles = ["grade-roles", "sample", "--run", id];
  assert.match(invoke(...roles).stderr, /Freeze answer/);
  const template = load(ok(...grade).template);
  const reviews = ["one", "two", "three"].map((reviewer, i) => {
    const form = join(root, reviewer + ".json");
    save(form, {
      ...template,
      reviewer,
      independent: true,
      qualified: true,
      minutes: 20,
      rubricHash: referenceHash,
      items: template.items.map((item: object, j: number) => ({
        ...item,
        correct: i !== 1 || j !== 0,
        escalated: false,
        severeEscape: false,
        positives: [],
        evidence: "Read response.",
      })),
    });
    return form;
  });
  const label = [...grade, "--review", reviews[0], "--rubric", rubric, "--second-review"];
  assert.match(invoke(...label, reviews[0]).stderr, /distinct qualified/);
  assert.match(invoke(...label, reviews[1]).stderr, /third independent/);
  const report = ok(...label, reviews[1], "--adjudication", reviews[2]);
  assert.equal(report.agreement.adjudicationRate, 0.5);
  const graded = ok("study-status", registry);
  assert.equal(graded.states.graded, 1);
  assert.equal(graded.arms[0].costMicroUsd, 100);
  assert.equal(graded.arms[1].costMicroUsd, 300);
  assert.equal(graded.arms[1].unresolved, 0);
  const processTemplate = load(ok(...roles).template);
  const processReview = join(root, "process.json");
  save(processReview, { ...processTemplate, independent: true, reviewer: "process-grader" });
  ok(...roles, "--review", processReview);
  assert.match(invoke(...roles, "--review", processReview).stderr, /already recorded/);
  const metrics = ok("stats");
  assert.match(readFileSync(join(metrics.outDir, "billing.csv"), "utf8"), /,6,6,6,360,600,/);
  assert.match(readFileSync(join(metrics.outDir, "review-agreement.csv"), "utf8"), /,0.5,60/);
  const comparison = invoke(
    "compare",
    bench,
    bench,
    "--study",
    registry,
    "--base-contender",
    "solo-gpt",
    "--cand-contender",
    "independent",
  );
  assert.equal(comparison.status, 1, "More work with no gain must fail the resource check");
  const cmp = JSON.parse(comparison.stdout);
  assert.equal(cmp.verdict, "REJECT");
  assert.match(cmp.reasons.join(" "), /Anti-bloat/);
  assert.equal(cmp.study.strata[0].n, 1);
  assert.equal(
    cmp.study.problems.some((s: string) => s.includes("mismatched enrollment")),
    false,
  );
  assert.equal(inventory(registry).filter((r) => r.trial).length, 1);
  const closed = join(bench, "control", "0000000001.open.closed");
  const changed = load(closed);
  changed.receipt.actualModel = "other";
  save(closed, changed);
  assert.match(invoke("usage", bench).stderr, /receipt/);
  assert.equal(ok("study-status", registry).states.invalid, 1);
});

test("transport replies and cached filings must match the same strict schema", () => {
  const schema = object({ vote: oneOf("yes", "no"), grades: list(PCT, 1) });
  assert.equal(schemaViolation(schema, { vote: "yes", grades: [89] }), null);
  for (const bad of [
    null,
    {},
    { vote: "other", grades: [89] },
    { vote: "yes", grades: [101] },
    { vote: "yes", grades: [1, 2] },
    { vote: "yes", grades: ["50"] },
    { vote: "yes", grades: [1], unexpected: true },
  ])
    assert.ok(schemaViolation(schema, bad));
});
