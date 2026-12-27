import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { compareExperimentSuites, exactMcNemarP, stageSanitizedSelfImproveMetrics } from "../lib/compare.ts";
import { unlockWritableTree } from "../lib/harness.ts";
import { sha256 } from "../lib/intake.ts";
import { dossierIdentity as testDossierIdentity } from "../lib/intake.ts";
import { gradeTrial } from "../lib/outcomes.ts";

const project = dirname(import.meta.dirname);

/** Create a cryptographically sealed, `gradeTrial`-adjudicated benchmark directory for deterministic ratchet tests. */
const createSealedGradedBenchmark = ({
  parentDir,
  stamp,
  dossierHash,
  startedAtIso = "2026-06-01T10:00:00.000Z",
  row = 1,
  tribunalCorrect,
  soloCorrect = false,
  tribunalFn = 0,
  tribunalFp = 0,
  arbiterError = false,
  wallClockSec = 40,
  estTotalTokens = 10_000,
}: {
  parentDir: string;
  stamp: string;
  dossierHash: string;
  startedAtIso?: string;
  row?: number;
  tribunalCorrect: boolean;
  soloCorrect?: boolean;
  tribunalFn?: number;
  tribunalFp?: number;
  arbiterError?: boolean;
  wallClockSec?: number;
  estTotalTokens?: number;
}): string => {
  const dir = join(parentDir, stamp);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "trial.json"),
    JSON.stringify([{ state: "completed", at: startedAtIso, reason: "" }], null, 2),
  );

  const dossier = join(dir,"dossier");
  mkdirSync(dossier,{recursive:true});
  writeFileSync(join(dossier,"INDEX.md"),"Fixture");
  writeFileSync(join(dossier,"fixture.md"),dossierHash);
  if (!existsSync(join(dossier,"case.md"))) writeFileSync(join(dossier,"case.md"),"# Control");
  const identity=testDossierIdentity(dossier);
  writeFileSync(join(dir,"coverage.json"),JSON.stringify({...identity,warnings:[],attachments:[]}));
  const contendersMeta = [
    { id: "solo-gpt", method: "solo" as const, answer: `Solo answer for ${dossierHash}` },
    { id: "adversarial-tribunal", method: "tribunal" as const, answer: `Tribunal answer for ${dossierHash}` },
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
        JSON.stringify({ mode: "tribunal", arbiter: { id: "grok", name: "Grok" }, issues: [], others: [] }, null, 2),
      );
      files.push("result.json");
    }
    drafts[c.id] = sha256(JSON.stringify(files.map((f) => sha256(readFileSync(join(cDir, f))))));
  }

  const experimentDigest = sha256(JSON.stringify([stamp, dossierHash, row]));
  const bench = {
    measurementVersion: 2,
    benchmarkId: `eval/bench-${stamp}`,
    caseName: "eval",
    title: "Holdout Case",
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
      ...identity,
      experimentDigest,
      attempts: [startedAtIso],
    },
    contenders: contendersMeta.map((c) => ({
      contenderId: c.id, eligibility:"eligible",
      label: c.id,
      method: c.method,
      rawMeanScore: c.method === "tribunal" ? 88 : 74,
      wallClockSec: c.method === "tribunal" ? wallClockSec : 15,
      estTotalTokens: c.method === "tribunal" ? estTotalTokens : 4000,
    })),
    judgments: [],
    pairwise: [],
    judgeSummaries: [{ judgeId: "j1", judgeName: "J1", judgeFamily: "google", summary: "ok" }],
    diagnostics: {
      agreement: { matches: 1, comparisons: 1, fraction: 1 },
      orderChanges: { matches: 0, comparisons: 1, fraction: 0 },
      firstPositionWins: { matches: 1, comparisons: 2, fraction: 0.5 },
      matchedFamilyGap: 2.5,
      matchedEntries: 1,
      primaryLeader: "adversarial-tribunal",
      primaryOutsideLeader: null,
      selfBiasAlerts: [],
      hold: false,
    },
  };
  const benchPath = join(dir, "benchmark.json");
  writeFileSync(benchPath, JSON.stringify(bench, null, 2));
  const benchmarkHash = sha256(readFileSync(benchPath));
  writeFileSync(join(dir, "experiment.json"), JSON.stringify({ benchmarkHash, experimentDigest, drafts }, null, 2));

  // Generate sealed review template and import expert labels
  const { template } = gradeTrial(dir) as { template: string };
  const review = JSON.parse(readFileSync(template, "utf8"));
  review.source = "holdout-expert-panel";
  review.reviewer = "Senior Counsel";
  review.independent = true;
  review.judgeCostMicroUsd = 500_000;
  for (const item of review.items) {
    const isTribunal = item.answer.startsWith("Tribunal answer");
    item.correct = isTribunal ? tribunalCorrect : soloCorrect;
    item.evidence = "Checked against planted liability trap key.";
    item.costMicroUsd = isTribunal ? 2_000_000 : 600_000;
    item.critical = isTribunal
      ? { tp: 2 - tribunalFn, fn: tribunalFn, fp: tribunalFp, tn: 2 - tribunalFp }
      : { tp: 1, fn: 1, fp: 0, tn: 2 };
    if (isTribunal) {
      item.arbiterError = arbiterError;
      item.overturned = arbiterError;
    }
    for (const k of Object.keys(item.roles)) item.roles[k] = item.correct;
  }
  const completedReviewPath = join(dir, "completed-review.json");
  writeFileSync(completedReviewPath, JSON.stringify(review, null, 2));
  gradeTrial(dir, undefined, completedReviewPath);
  rmSync(completedReviewPath);
  rmSync(template);
  return dir;
};

test("compareExperimentSuites enforces N>=8 holdout minimum, asymmetric regression rejection, anti-bloat gate, and attrition parity", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "council-compare-unit-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  assert.equal(exactMcNemarP(0, 0), 1);
  assert.equal(exactMcNemarP(6, 0), 0.03125);
  assert.equal(exactMcNemarP(3, 3), 1);
  assert.equal(exactMcNemarP(800, 800), 1);
  assert.ok(exactMcNemarP(801, 799) > 0.95);
  assert.ok(Math.abs(exactMcNemarP(7, 2) - 0.1796875) < 1e-12);

  const hashes = Array.from({ length: 9 }, (_, i) => sha256(`holdout-dossier-${i + 1}`));

  // 1. Underpowered sample (N = 3 < 8): even +2/-0 gain returns INCONCLUSIVE, never premature SHIP
  const baseSmall = join(tmp, "base-small");
  const candSmall = join(tmp, "cand-small");
  for (let i = 0; i < 3; i++) {
    createSealedGradedBenchmark({ parentDir: baseSmall, stamp: `b${i}`, dossierHash: hashes[i], tribunalCorrect: i === 0 });
    createSealedGradedBenchmark({ parentDir: candSmall, stamp: `c${i}`, dossierHash: hashes[i], tribunalCorrect: true });
  }
  const smallCmp = compareExperimentSuites(baseSmall, candSmall);
  assert.equal(smallCmp.verdict, "INCONCLUSIVE");
  assert.match(smallCmp.reasons.join(" "), /Underpowered holdout sample \(3\/8/);

  // 2. Asymmetric safety: even at N = 3, 1 extra missed critical defect immediately returns REJECT
  const candBadSmall = join(tmp, "cand-bad-small");
  for (let i = 0; i < 3; i++) {
    createSealedGradedBenchmark({
      parentDir: candBadSmall,
      stamp: `cb${i}`,
      dossierHash: hashes[i],
      tribunalCorrect: i === 0,
      tribunalFn: i === 0 ? 1 : 0,
    });
  }
  const badSmallCmp = compareExperimentSuites(baseSmall, candBadSmall);
  assert.equal(badSmallCmp.verdict, "REJECT");
  assert.match(badSmallCmp.reasons.join(" "), /missed 1 more planted critical defect/);

  // 3. Full N = 8 holdout: Anti-bloat gate REJECTS +25% token bloat when accuracy is flat (8/8 -> 8/8)
  const base8 = join(tmp, "base-8");
  const candBloated = join(tmp, "cand-bloated");
  const candLean = join(tmp, "cand-lean");
  for (let i = 0; i < 8; i++) {
    createSealedGradedBenchmark({ parentDir: base8, stamp: `b${i}`, dossierHash: hashes[i], tribunalCorrect: true, estTotalTokens: 10_000, wallClockSec: 40 });
    createSealedGradedBenchmark({ parentDir: candBloated, stamp: `cb${i}`, dossierHash: hashes[i], tribunalCorrect: true, estTotalTokens: 12_500, wallClockSec: 42 });
    createSealedGradedBenchmark({ parentDir: candLean, stamp: `cl${i}`, dossierHash: hashes[i], tribunalCorrect: true, estTotalTokens: 7_500, wallClockSec: 28 });
  }
  const bloatedCmp = compareExperimentSuites(base8, candBloated);
  assert.equal(bloatedCmp.verdict, "REJECT");
  assert.match(bloatedCmp.reasons.join(" "), /Anti-bloat gate failed/);

  // 4. Simplification win: flat 8/8 accuracy with -25% tokens & -30% wall-clock is exploratory
  const leanCmp = compareExperimentSuites(base8, candLean);
  assert.equal(leanCmp.verdict, "INCONCLUSIVE");
  assert.match(leanCmp.reasons.join(" "), /Register a study/);

  // 5. Quality win on N = 8 (+3/-0) is exploratory; adding a later retry on a failed baseline case cannot erase the original miss;
  //    and dropping a 9th baseline dossier in candidate triggers attritionMismatch -> INCONCLUSIVE!
  const baseWeak8 = join(tmp, "base-weak-8");
  for (let i = 0; i < 8; i++) {
    createSealedGradedBenchmark({
      parentDir: baseWeak8,
      stamp: `b${i}-first`,
      dossierHash: hashes[i],
      startedAtIso: "2026-06-01T10:00:00.000Z",
      tribunalCorrect: i >= 3,
      soloCorrect: i >= 6,
    });
  }
  // Later retry on hashes[0] that succeeded MUST be ignored in favor of earliest attempt
  createSealedGradedBenchmark({
    parentDir: baseWeak8,
    stamp: "b0-retry-later",
    dossierHash: hashes[0],
    startedAtIso: "2026-06-02T10:00:00.000Z",
    tribunalCorrect: true,
  });

  const qualityWin = compareExperimentSuites(baseWeak8, candLean);
  assert.equal(qualityWin.verdict, "INCONCLUSIVE");
  assert.equal(qualityWin.accuracy.baseline.correct, 5);
  assert.equal(qualityWin.accuracy.candidate.correct, 8);
  assert.equal(qualityWin.accuracy.discordant.gained, 3);
  assert.equal(qualityWin.accuracy.discordant.regressed, 0);

  const changedSchedule = join(tmp, "changed-schedule");
  for (let i = 0; i < 8; i++) {
    createSealedGradedBenchmark({
      parentDir: changedSchedule, stamp: "row-" + i, dossierHash: hashes[i], row: 2, tribunalCorrect: true,
    });
  }
  const confounded = compareExperimentSuites(baseWeak8, changedSchedule);
  assert.equal(confounded.scheduleMismatches, 8);
  assert.equal(confounded.verdict, "INCONCLUSIVE");

  // Compare Solo vs Tribunal on the exact same suite (--base-contender vs --cand-contender)
  const soloVsTribunal = compareExperimentSuites(baseWeak8, baseWeak8, {
    baseContender: "solo-gpt",
    candContender: "adversarial-tribunal",
  });
  assert.equal(soloVsTribunal.verdict, "INCONCLUSIVE");
  assert.equal(soloVsTribunal.accuracy.baseline.correct, 2);
  assert.equal(soloVsTribunal.accuracy.candidate.correct, 5);

  // Add a 9th dossier only to baseline -> attritionMismatch blocks SHIP!
  createSealedGradedBenchmark({
    parentDir: baseWeak8,
    stamp: "b8-extra",
    dossierHash: hashes[8],
    tribunalCorrect: false,
  });
  const attritionBlocked = compareExperimentSuites(baseWeak8, candLean);
  assert.equal(attritionBlocked.attritionMismatch, true);
  assert.equal(attritionBlocked.verdict, "INCONCLUSIVE");
  assert.match(attritionBlocked.reasons.join(" "), /Attrition mismatch/);
});

test("CLI council compare gates exit codes and council self-improve stages RESEARCH.md + sanitized metrics with zero client leaks", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-self-improve-privacy-"));
  const sandboxDir = join(tmpdir(), `council-si-sandbox-${process.pid}-${Date.now()}`);
  t.after(() => {
    unlockWritableTree(sandboxDir);
    rmSync(sandboxDir, { recursive: true, force: true });
    unlockWritableTree(root);
    rmSync(root, { recursive: true, force: true });
  });

  for (const part of ["bin", "lib", "test", "seats.json", "package.json", "AGENTS.md", "README.md", "RESEARCH.md", ".agents"]) {
    cpSync(join(project, part), join(root, part), { recursive: true });
  }
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));

  // Seed a confidential private client case with a completed, graded benchmark
  // (Construct joined strings at runtime so this test file itself doesn't contain the literal string when `test/` is snapshotted!)
  const secretCaseName = ["secret-client", "acme-merger"].join("-");
  const secretProject = ["Project", "Falcon"].join(" ");
  const secretTarget = ["Acme", "Robotics"].join(" ");
  const secretPrice = ["47", "500", "000"].join(",");
  const secretStamp = ["2026-12-25", "221100-777"].join("-");
  const secretBytes = ["confidential", "falcon-bytes"].join("-");
  const secretCaseDir = join(root, "cases", secretCaseName);
  mkdirSync(join(secretCaseDir, "sources"), { recursive: true });
  writeFileSync(
    join(secretCaseDir, "case.md"),
    `# Confidential ${secretProject}\n\nAcquire ${secretTarget} for $${secretPrice} cash.\n`,
  );
  writeFileSync(join(secretCaseDir, "eval-split.json"), JSON.stringify({ split:"dev", public:false }));
  createSealedGradedBenchmark({
    parentDir: join(secretCaseDir, "benchmarks"),
    stamp: secretStamp,
    dossierHash: sha256(secretBytes),
    tribunalCorrect: true,
  });

  const env = {
    ...process.env,
    FAKE_T3: root,
    COUNCIL_SANDBOX_DIR: sandboxDir,
    T3CODE_CLI_PATH: join(project, "test", "fake-t3.ts"),
  };
  const runCli = (...args: string[]) =>
    spawnSync(process.execPath, [join(root, "bin", "council.ts"), ...args], { env, encoding: "utf8" });

  mkdirSync(join(root, "cases", "_metrics"), { recursive: true });
  writeFileSync(join(root, "cases", "_metrics", "routing.csv"), secretProject);
  const held = join(root, "cases", "holdout");
  createSealedGradedBenchmark({
    parentDir: join(held, "benchmarks"), stamp: "held", dossierHash: sha256("independent holdout"), tribunalCorrect: false,
  });
  writeFileSync(join(held, "eval-split.json"), JSON.stringify({ split: "holdout" }));

  // 1. Preview must be pure. Check live metrics staging separately for identifiers.
  const dry = runCli("self-improve", "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  const dryJson = JSON.parse(dry.stdout);
  assert.ok(dryJson.sources.includes("RESEARCH.md"));
  assert.ok(!existsSync(join(root,"cases","self-improve")));
  const stagedSources = join(root, "isolated-snapshot");
  mkdirSync(stagedSources);
  assert.ok(stageSanitizedSelfImproveMetrics(root, stagedSources));
  assert.ok(existsSync(join(stagedSources, "metrics", "diagnostics-summary.json")));
  const summary = JSON.parse(readFileSync(join(stagedSources, "metrics", "diagnostics-summary.json"), "utf8"));
  assert.equal(summary.completedRuns.gradedBenchmarks, 1);
  assert.ok(existsSync(join(stagedSources, "metrics", "accuracy.csv")));
  assert.ok(existsSync(join(stagedSources, "metrics", "role-performance.csv")));

  const readAllText = (dir: string): string => {
    let acc = "";
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) acc += readAllText(full);
      else acc += `\n=== ${full} ===\n` + readFileSync(full, "utf8");
    }
    return acc;
  };
  const snapshotText = readAllText(stagedSources);
  for (const forbidden of [secretCaseName, secretProject, secretTarget, secretPrice, secretStamp, secretBytes]) {
    assert.ok(!snapshotText.includes(forbidden), `Private identifier leaked into self-improve snapshot: ${forbidden}`);
  }
  assert.ok(!existsSync(join(root,"cases","self-improve")));

  // 2. Verify CLI `council compare` exit code 0 on INCONCLUSIVE/SHIP and exit code 1 on REJECT
  const regressedSuite = join(root, "regressed-eval");
  createSealedGradedBenchmark({
    parentDir: regressedSuite,
    stamp: "cand-1",
    dossierHash: sha256(secretBytes),
    tribunalCorrect: false,
  });

  const sameCmp = runCli("compare", join(root, "cases"), join(root, "cases"));
  assert.equal(sameCmp.status, 0, sameCmp.stderr);
  assert.equal(JSON.parse(sameCmp.stdout).verdict, "INCONCLUSIVE");

  const rejectCmp = runCli("compare", join(root, "cases"), regressedSuite);
  assert.equal(rejectCmp.status, 1, "REJECT verdict must exit with status 1 for CI / branch gating");
  assert.equal(JSON.parse(rejectCmp.stdout).verdict, "REJECT");
});
