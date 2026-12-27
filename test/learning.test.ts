import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { limitKind, recoveryHint } from "../lib/availability.ts";
import { freezeArchive } from "../lib/archive.ts";
import { buildDossier, sha256 } from "../lib/intake.ts";
import {
  readObservations,
  allowsLearning,
  allowedTiers,
  evaluate,
  type Observation,
  type Segment,
} from "../lib/learning.ts";
import { routeModels, type Roster } from "../lib/routing.ts";

const measurement = (score: number) => ({ score, correctness: 9, critical: 0, seconds: 16, estimatedTokens: 1000 });
const example = (segment: Segment, index: number): Observation => ({
  segment,
  contextId: index.toString(16).padStart(8, "0"),
  completedAt: new Date(1000 + index).toISOString(),
  judgeFamilies: ["openai", "anthropic", "google"],
  results: { economy: measurement(88), standard: measurement(89), premium: measurement(90) },
});
const segment: Segment = {
  key: "a".repeat(64),
  mode: "tribunal",
  task: "general",
  preset: "design",
  difficulty: "medium",
  responsibility: "low",
  risk: "low",
};

test("learning compares matched dossiers once, excludes partial judges, and rejects weak quality", () => {
  const samples = Array.from({ length: 8 }, (_, i) => example(segment, i));
  assert.equal(evaluate(segment, samples).shadowCandidate, "economy");
  const repeated = Array.from({ length: 100 }, () => example(segment, 0));
  assert.equal(evaluate(segment, repeated).cases, 1);
  assert.equal(evaluate(segment, repeated).shadowCandidate, undefined);
  samples[0].results.economy!.critical = 1;
  assert.equal(evaluate(segment, samples).shadowCandidate, "standard");
  const repeat = { ...example(segment, 0), completedAt: new Date(100000).toISOString() };
  assert.equal(evaluate(segment, [repeat, ...samples]).shadowCandidate, "standard");
  assert.equal(evaluate(segment, [...samples, repeat]).cases, 8);
  samples[0].results.standard!.score = 84;
  assert.equal(evaluate(segment, samples).shadowCandidate, "premium");
  samples[0].results.standard!.score = 90;
  samples[0].results.standard!.correctness = 7.9;
  assert.equal(evaluate(segment, samples).shadowCandidate, "premium");
  samples[0].judgeFamilies = ["google", "google"];
  assert.equal(evaluate(segment, samples).cases, 7);
  samples[0] = example(segment, 0);
  delete samples[0].results.premium;
  assert.equal(evaluate(segment, samples).shadowCandidate, undefined);
});

test("shadow calibration never overrides routing rules or risk floors", (t) => {
  const root = mkdtempSync(join(tmpdir(), "learned-route-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const roster: Roster = JSON.parse(readFileSync(join(import.meta.dirname, "..", "seats.json"), "utf8"));
  const brief = join(root, "case.md");
  writeFileSync(brief, "# Compare the proposed layouts");
  const route = () => routeModels(roster, root, {}, { root, preset: "design" });
  const initial = route();
  assert.equal(initial.seats[0].model, "gpt-6.2-sol");
  const key = initial.decision.evidence!.segment;
  const save = (o: Observation) => {
    const dir = join(root, "cases", "sample", "calibrations", o.contextId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "observation.json"), JSON.stringify(o));
    writeFileSync(join(dir, "benchmark.json"), "{}");
  };
  for (let i = 0; i < 8; i++) save(example(key, i));
  const marker = join(root, "cases", "sample", "eval-split.json");
  for (const body of ['{"split":"holdout"}', '{"split":"validation"}', "corrupt"]) {
    writeFileSync(marker, body);
    assert.equal(route().decision.evidence?.cases, 0);
  }
  for (const body of ['{"split":"dev"}', '{"split":"dev","public":true}']) {
    writeFileSync(marker, body);
    assert.equal(allowsLearning(join(root, "cases", "sample")), false);
  }
  writeFileSync(marker, '{"split":"dev","public":false}');
  assert.equal(allowsLearning(join(root, "cases", "sample")), true);
  const learned = route();
  assert.equal(learned.decision.evidence?.cases, 0, "Unsealed observations must be excluded");
  assert.equal(learned.decision.source, "rules");
  assert.deepEqual(learned.seats, initial.seats);
  const different = routeModels(roster, root, {}, { root, preset: "agency" });
  assert.equal(different.decision.source, "rules");
  const holdout = routeModels(roster, root, {}, { root, preset: "design", excludeContext: "00000001" });
  assert.equal(holdout.decision.evidence?.cases, 0);
  assert.equal(holdout.decision.source, "rules");
  const bad = example(key, 8);
  bad.results.economy!.critical = 1;
  bad.results.standard!.critical = 1;
  save(bad);
  assert.equal(route().decision.evidence?.shadowCandidate, undefined);
  assert.deepEqual(route().seats, initial.seats);
  roster.seats[0].model = "new-premium-model";
  assert.equal(route().decision.evidence?.cases, 0);
  for (const text of [
    "Proofread a client contract",
    "Rewrite my taxes",
    "Summarize VAT",
    "Traducir el acuerdo",
    "Revisar los impuestos",
    "Reescrever o contrato",
    "Summarize our MSA",
    "Proofread Form 1099",
  ]) {
    writeFileSync(brief, "# " + text);
    const plan = routeModels(roster, root, { difficulty: "low", risk: "low" }, { root });
    assert.equal(plan.decision.source, "protected", text);
    assert.equal(plan.decision.risk, "high");
    assert.equal(plan.seats[0].model, "new-premium-model");
    assert.throws(() => routeModels(roster, root, {}, { root, calibration: "economy" }), /Protected task/);
  }
});

test("responsibility and risk stay independent of difficulty and sample size", () => {
  assert.deepEqual(allowedTiers({ ...segment, risk: "medium" }), ["standard", "premium"]);
  assert.deepEqual(allowedTiers({ ...segment, responsibility: "medium" }), ["standard", "premium"]);
  for (const axis of ["risk", "responsibility", "difficulty"]) {
    assert.deepEqual(allowedTiers({ ...segment, [axis]: "high" }), ["premium"]);
  }
});

test("provider limits distinguish long resets, burst limits and context overflow", () => {
  assert.equal(limitKind("Individual quota reached. Resets in 3h11m32s."), "quota");
  assert.equal(limitKind("429 insufficient_quota"), "billing");
  assert.equal(limitKind("429 Too Many Requests"), "rate");
  assert.equal(limitKind("context_length_exceeded"), "context");
  assert.match(recoveryHint("context window exceeded"), /Waiting will not help/);
  assert.equal(limitKind("API unavailable"), undefined);
});

test("a sealed development calibration keeps negative observations and excludes contributors", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "calibration-archive-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, "cases", "sample");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "case.md"), "# Compare the layouts");
  const marker = JSON.stringify({ split: "dev", public: false });
  writeFileSync(join(folder, "eval-split.json"), marker);
  const judges = ["openai", "google"].map((judgeFamily) => ({ judgeId: judgeFamily, judgeFamily }));
  for (const mixed of [false, true]) {
    const dir = join(folder, "calibrations", mixed ? "mixed" : "outside");
    mkdirSync(dir, { recursive: true });
    await buildDossier(folder, join(dir, "dossier"));
    const contentSha256 = JSON.parse(readFileSync(join(dir, "coverage.json"), "utf8")).contentSha256;
    const sample = {
      ...example(segment, 1),
      judgeFamilies: judges.map((j) => j.judgeFamily),
      contextId: contentSha256,
    };
    const experimentDigest = sha256("experiment");
    const bench = {
      provenance: { experimentDigest, contentSha256, splitHash: sha256(marker) },
      diagnostics: { hold: false },
      contenders: Object.keys(sample.results).map((contenderId) => ({
        contenderId,
        eligibility: contenderId === "economy" ? "disqualified" : "eligible",
      })),
      outsideJudgeIds: judges.map((j) => j.judgeId),
      judgeSummaries: mixed ? [...judges, { judgeId: "insider", judgeFamily: "anthropic" }] : judges,
    };
    const put = (key: string, data: unknown) => writeFileSync(join(dir, key + ".json"), JSON.stringify(data));
    put("trial", [{ state: "completed" }]);
    put("observation", sample);
    put("benchmark", bench);
    put("experiment", {
      experimentDigest,
      observationHash: sha256(JSON.stringify(sample)),
      benchmarkHash: sha256(JSON.stringify(bench)),
    });
    freezeArchive(dir);
  }
  const observed = readObservations(root);
  assert.equal(observed.length, 1);
  assert.equal(observed[0].results.economy?.blocked, true);
  assert.equal(evaluate(segment, observed).stats[0].blocked, 1);
});
