import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allocate, enforceSeparation } from "../lib/rotation.ts";
import { inferModelFamily } from "../lib/telemetry.ts";
import { exportOutcomes, wilson95, proposeLineup, type Outcome } from "../lib/outcomes.ts";
import { judgeDiagnostics } from "../lib/judging.ts";
import type { Roster } from "../lib/routing.ts";
import type { BenchmarkResult } from "../lib/benchmark.ts";

const seat = (id: string) => ({ id, name: id, model: id, instance: "gateway", options: {} });
const panel = ["gpt", "claude", "gemini"].map(seat);
const four = { seats: panel, arbiter: seat("grok") };
const ctx = {
  root: tmpdir(),
  trial: "test",
  domain: "test",
  tribunal: true,
  protectedTask: false,
  pinned: false,
  preview: true,
};

test("each family fills every specialist and arbiter slot once per four-row cycle", () => {
  const rows = [1, 2, 3, 4].map((i) => allocate(four, { rotationIndex: String(i) }, ctx));
  assert.deepEqual(
    rows.map((r) => r.allocation.arbiter),
    ["grok", "gpt", "claude", "gemini"],
  );
  for (let i = 0; i < 4; i++) {
    assert.equal(rows[i].allocation.cycleLength, 4);
    assert.equal(rows[i].allocation.separateArbiter, true);
    assert.equal(new Set(rows.map((r) => [...r.seats, r.arbiter!][i].model)).size, 4);
  }
  const shared = { seats: panel, arbiter: seat("gemini-carbon") };
  const pairs = new Set<string>();
  for (let i = 1; i <= 9; i++) {
    const r = allocate(shared, { rotationIndex: String(i) }, ctx);
    const family = inferModelFamily(r.arbiter!);
    const job = r.seats.findIndex((s) => inferModelFamily(s) === family);
    pairs.add(family + job);
    assert.equal(r.allocation.separateArbiter, false);
    assert.equal(r.allocation.cycleLength, 9);
  }
  assert.equal(pairs.size, 9);
});

test("the shipped Grok roster rotates four distinct families and reserves an outside benchmark judge", () => {
  const roster = JSON.parse(readFileSync(new URL("../seats.grok.json", import.meta.url), "utf8")) as Roster;
  assert.deepEqual(roster.arbiter && [roster.arbiter.instance, inferModelFamily(roster.arbiter)], ["cursor", "xai"]);

  const arbiters = [];
  const judges = [];
  for (let row = 1; row <= 4; row++) {
    const rotation = { rotation: "strict", rotationIndex: String(row) };
    const plan = allocate(roster, rotation, ctx);
    enforceSeparation(plan.allocation, plan.seats, plan.arbiter);
    assert.equal(plan.seats.length, 3);
    arbiters.push(inferModelFamily(plan.arbiter!));

    const trial = allocate(roster, { ...rotation, holdout: true, reviewers: "2" }, { ...ctx, experiment: true });
    enforceSeparation(trial.allocation, trial.seats, trial.arbiter, trial.judges);
    assert.equal(trial.judges.length, 1);
    judges.push(inferModelFamily(trial.judges[0]));
  }
  assert.deepEqual(arbiters.sort(), ["anthropic", "google", "openai", "xai"]);
  assert.deepEqual(judges.sort(), arbiters);
});

test("previews and manual replay never consume rows, allocations survive restarts and separate domains", (t) => {
  const root = mkdtempSync(join(tmpdir(), "rot-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = { ...ctx, root, preview: false };
  assert.equal(allocate(four, {}, { ...base, preview: true }).allocation.index, 1);
  assert.equal(allocate(four, { rotationIndex: "22" }, base).allocation.index, 22);
  assert.equal(allocate(four, {}, base).allocation.index, 1);
  assert.equal(allocate(four, {}, base).allocation.index, 2);
  assert.equal(allocate(four, {}, { ...base, domain: "lawyers" }).allocation.index, 1);
  const random = allocate(four, { rotation: "random", rotationIndex: "3" }, ctx);
  assert.deepEqual(random, allocate(four, { rotation: "random", rotationIndex: "3" }, ctx));
  assert.equal(random.allocation.cycleLength, null);
  assert.throws(() => allocate(four, { rotation: "balanced" }, { ...ctx, pinned: true }), /Pinned/);
  assert.throws(() => allocate(four, { rotationIndex: "0" }, ctx), /positive/);
  assert.equal(allocate(four, {}, { ...ctx, pinned: true }).allocation.policy, "fixed");
});

test("strict holdout cycles do not allow self-grading through a tier change or an unrecognized model", () => {
  const bench = { ...ctx, experiment: true };
  const options = { rotation: "strict", holdout: true, reviewers: "2" };
  for (let n = 1; n <= 4; n++) {
    const row = allocate(four, { ...options, rotationIndex: String(n) }, bench);
    const { seats, arbiter, judges, allocation } = row;
    assert.equal(new Set([...seats, arbiter!, ...judges].map(inferModelFamily)).size, 4);
    assert.equal(judges[0].id, ["grok", "gpt", "claude", "gemini"][n - 1]);
    enforceSeparation(allocation, seats, arbiter, judges);
    assert.throws(
      () => enforceSeparation(allocation, seats, arbiter, [{ ...judges[0], model: seats[1].model }]),
      /Independent/,
    );
    assert.throws(() => enforceSeparation(allocation, seats, arbiter, [seat("unknown")]), /Independent/);
  }
  assert.throws(() => allocate(four, { ...options, reviewers: "3" }, bench), /separate arbiter/);
  assert.throws(() => allocate({ seats: panel }, {}, { ...ctx, protectedTask: true }), /separate arbiter/);
  const row = allocate(
    { ...four, benchmarkJudges: [seat("mistral"), seat("deepseek")] },
    { rotation: "strict" },
    bench,
  );
  enforceSeparation(row.allocation, row.seats, row.arbiter, row.judges);
  assert.equal(row.judges.length, 2);
});

test("matched family gap excludes missing groups, ties count in agreement, abstentions stay missing", () => {
  const b = {
    preferenceLeader: null,
    outsideLeader: null,
    judgeSummaries: [{ judgeId: "m" }, { judgeId: "n" }, { judgeId: "o" }],
    contenders: [
      { contenderId: "a", contributorFamilies: ["openai"] },
      { contenderId: "b", contributorFamilies: ["other"] },
    ],
    judgments: ["m", "n", "o"].flatMap((id, i) =>
      ["a", "b"].map((c, j) => ({
        judgeId: id,
        contenderId: c,
        rank: i === 2 ? null : 1,
        sameFamily: i === 0,
        judgeFamily: i === 0 ? "openai" : "google",
        rawScore: i === 0 ? 90 : 60,
        blindLabel: j ? "Entry B" : "Entry A",
      })),
    ),
    pairwise: [
      { rowId: "a", colId: "b" },
      { rowId: "b", colId: "a" },
    ],
  } as unknown as BenchmarkResult;
  const d = judgeDiagnostics(b);
  assert.equal(d.matchedEntries, 1);
  assert.equal(d.matchedFamilyGap, 30);
  assert.deepEqual(d.agreement, { matches: 1, comparisons: 1, fraction: 1 });
  assert.equal(d.orderChanges.fraction, null);
  assert.equal(d.firstPositionWins.fraction, null);
});

test("repeated dossiers cannot erase original misses, costs and uncertainty require denominators", () => {
  const first: Outcome = {
    benchmark: "b1",
    started: "2026-01-01",
    dossier: "same",
    domain: "lawyers",
    method: "tribunal",
    group: "group",
    policy: "balanced",
    row: 1,
    id: "panel",
    kind: "expert",
    score: 77,
    digest: "aa",
    ratings: "test",
    grade: {
      correct: false,
      evidence: "review",
      arbiterError: true,
      overturned: true,
      critical: { tp: 1, fn: 1, fp: 2, tn: 2 },
      costMicroUsd: 700000,
    },
    people: [{ role: "arbiter", instance: "test", model: "gpt", family: "openai", success: false }],
  };
  const second = {
    ...first,
    benchmark: "b2",
    started: "2026-01-02",
    row: 2,
    score: 80.23,
    grade: { correct: true, evidence: "review" },
    people: [{ ...first.people[0], model: "claude", family: "anthropic", success: true }],
  };
  // Same lineup as `first` with permuted participant order (per-benchmark random token sort) must NOT count as rotation.
  const sameLineupPermuted: Outcome = {
    ...first,
    benchmark: "b1-repeat",
    started: "2026-01-01T12:00:00Z",
    row: 5,
    score: 79.1,
    people: [
      { role: "red", instance: "test", model: "claude", family: "anthropic", success: true },
      { role: "arbiter", instance: "test", model: "gpt", family: "openai", success: false },
    ],
  };
  const firstTwoSeats: Outcome = {
    ...first,
    score: 79.1,
    people: [
      { role: "arbiter", instance: "test", model: "gpt", family: "openai", success: false },
      { role: "red", instance: "test", model: "claude", family: "anthropic", success: true },
    ],
  };
  const rotatedTwoSeats: Outcome = {
    ...second,
    score: 82.33,
    people: [
      { role: "red", instance: "test", model: "gpt", family: "openai", success: true },
      { role: "arbiter", instance: "test", model: "claude", family: "anthropic", success: true },
    ],
  };
  const third = { ...rotatedTwoSeats, benchmark: "b3", dossier: "another" };
  const tables: Record<string, Record<string, unknown>[]> = {};
  exportOutcomes([third, rotatedTwoSeats, sameLineupPermuted, firstTwoSeats], (sheet, _file, headers, rows) => {
    tables[sheet] = rows.map((r) => Object.fromEntries(r.map((x, i) => [headers[i], x])));
  });
  const row = tables.Accuracy[0];
  assert.equal(row.correct_fraction, 0.5);
  assert.equal(row.correct_n, 2);
  assert.equal(row.detection_fraction, 0.5);
  assert.equal(row.false_positive_fraction, 0.5);
  assert.equal(row.arbiter_error_fraction, 1);
  assert.equal(row.overturned_fraction, 1);
  assert.equal(row.production_usd_per_correct, null);
  assert.equal(tables.RotationEffects.length, 1);
  assert.equal(tables.RotationEffects[0].panel_score_delta, 3.23);
  assert.equal(tables.RotationEffects[0].correct_delta, 1);
  assert.deepEqual(wilson95(0, 0), [null, null]);
  assert.ok(Math.abs(wilson95(1, 2)[0]! - 0.09453) < 0.00001);
});

test("reverse-order downgrade recomputes Pareto optimality and contender sort order", () => {
  const make = (aEligible: "eligible" | "review"): BenchmarkResult =>
    ({
      preferenceLeader: aEligible === "eligible" ? "a" : "b",
      outsideLeader: aEligible === "eligible" ? "a" : "b",
      judgeSummaries: [{ judgeId: "j1" }],
      contenders: [
        {
          contenderId: "a",
          contributorFamilies: ["openai"],
          eligibility: aEligible,
          isParetoOptimal: aEligible === "eligible",
          estTotalTokens: 1000,
          rawMeanScore: 90,
          pairwiseWinRatePct: 100,
          rankOverall: aEligible === "eligible" ? 1 : null,
          missing: {},
        },
        {
          contenderId: "b",
          contributorFamilies: ["anthropic"],
          eligibility: "eligible",
          isParetoOptimal: aEligible !== "eligible",
          estTotalTokens: 1200,
          rawMeanScore: 85,
          pairwiseWinRatePct: 50,
          rankOverall: aEligible === "eligible" ? 2 : 1,
          missing: {},
        },
      ],
      judgments: [
        {
          judgeId: "j1",
          contenderId: "a",
          rank: 1,
          sameFamily: false,
          judgeFamily: "xai",
          rawScore: 90,
          blindLabel: "Entry A",
        },
        {
          judgeId: "j1",
          contenderId: "b",
          rank: 2,
          sameFamily: false,
          judgeFamily: "xai",
          rawScore: 85,
          blindLabel: "Entry B",
        },
      ],
      pairwise: [
        { rowId: "a", colId: "b" },
        { rowId: "b", colId: "a" },
      ],
    }) as unknown as BenchmarkResult;

  const primary = make("eligible");
  const reversed = make("review");
  const diag = judgeDiagnostics(primary, reversed);
  assert.equal(diag.hold, true);
  assert.equal(primary.preferenceLeader, null);
  assert.equal(primary.outsideLeader, null);
  assert.deepEqual(
    primary.contenders.map((c) => [c.contenderId, c.eligibility, c.isParetoOptimal, c.rankOverall]),
    [
      ["b", "eligible", true, null],
      ["a", "review", false, null],
    ],
  );
  assert.equal(primary.contenders[0].missing.rankOverall, "reversed review changed the outcome");
  assert.equal(primary.contenders[1].missing.rankOverall, "review");
});

test("shadow assignment maximizes supported role performance without reusing a family or counting repeated dossiers", () => {
  const roster = [seat("gpt"), seat("claude")];
  const roles = {
    gpt: { title: "red", lens: "", falsificationMandate: "" },
    claude: { title: "blue", lens: "", falsificationMandate: "" },
  };
  const rows: Outcome[] = Array.from({ length: 8 }, (_, n) => ({
    benchmark: "b" + n,
    started: "2026-01-0" + (n + 1),
    dossier: "d" + n,
    domain: "lawyers",
    ratings: "test",
    group: "group",
    row: n + 1,
    method: "tribunal",
    policy: "balanced",
    id: "panel",
    kind: "expert",
    score: 50,
    digest: "answer",
    people: [
      { role: "red", instance: "gateway", model: "claude", family: "anthropic", success: true },
      { role: "blue", instance: "gateway", model: "gpt", family: "openai", success: n !== 0 },
      { role: "arbiter", instance: "gateway", model: "grok", family: "xai", success: true },
      { role: "red", instance: "gateway", model: "gemini", family: "google", success: true },
    ],
  }));
  const proposal = (input: Outcome[], pool?: ReturnType<typeof seat>[]) =>
    proposeLineup(input, roster, roles, seat("grok"), pool).proposals;
  assert.deepEqual(proposal([...rows.slice(0, 7), rows[0]]), []);
  assert.deepEqual(
    proposal(rows).map((r) => r.model),
    ["claude", "gpt", "grok"],
  );
  // Full candidate pool allows unscheduled/held-out 4th family to win a slot and deduplicates repeated candidates.
  const rowsWhereGeminiWinsBlue = rows.map((r) => ({
    ...r,
    people: [...r.people, { role: "blue", instance: "gateway", model: "gemini", family: "google", success: true }],
  }));
  assert.deepEqual(
    proposal(rowsWhereGeminiWinsBlue, [seat("gpt"), seat("gemini")]).map((r) => r.model),
    ["claude", "gemini", "grok"],
  );
  assert.equal(proposal([...rows, { ...rows[0], started: "2026-02-01", people: rows[1].people }])[1].cases, 8);
  rows.forEach((r) => (r.people[1].family = "anthropic"));
  assert.deepEqual(proposal(rows), []);
});
