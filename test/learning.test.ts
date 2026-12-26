import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { limitKind, recoveryHint } from "../lib/availability.ts";
import { allowedTiers, evaluate, type Observation, type Segment } from "../lib/learning.ts";
import { routeModels, type Roster } from "../lib/routing.ts";

const measurement = (score: number) => ({ score, correctness: 9, critical: 0, seconds: 16, estimatedTokens: 1000 });
const example = (segment: Segment, index: number): Observation => ({
  segment, contextId: index.toString(16).padStart(8, "0"), completedAt: new Date(1000 + index).toISOString(),
  judgeFamilies: ["openai", "anthropic", "google"],
  results: { economy: measurement(88), standard: measurement(89), premium: measurement(90) },
});
const segment: Segment = {
  key: "a".repeat(64), mode: "tribunal", task: "general", preset: "design",
  difficulty: "medium", responsibility: "low", risk: "low",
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

test("shadow calibration never overrides routing rules or risk floors", t => {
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
  writeFileSync(marker, '{"split":"dev"}');
  const learned = route();
  assert.equal(learned.decision.evidence?.shadowCandidate, "economy");
  assert.equal(learned.decision.source, "rules");
  assert.deepEqual(learned.seats, initial.seats);
  const different = routeModels(roster, root, {}, { root, preset: "agency" });
  assert.equal(different.decision.source, "rules");
  const holdout = routeModels(roster, root, {}, { root, preset: "design", excludeContext: "00000001" });
  assert.equal(holdout.decision.evidence?.cases, 7);
  assert.equal(holdout.decision.source, "rules");
  const bad = example(key, 8);
  bad.results.economy!.critical = 1;
  bad.results.standard!.critical = 1;
  save(bad);
  assert.equal(route().decision.evidence?.shadowCandidate, "premium");
  assert.deepEqual(route().seats, initial.seats);
  roster.seats[0].model = "new-premium-model";
  assert.equal(route().decision.evidence?.cases, 0);
  for (const text of ["Proofread a client contract", "Rewrite my taxes", "Summarize VAT", "Traducir el acuerdo",
    "Revisar los impuestos", "Reescrever o contrato", "Summarize our MSA", "Proofread Form 1099"]) {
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
