// Only matched, blinded experiments are training data. Ordinary votes and single-model
// answers cannot tell us what a different panel would have produced on the same task.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyArchive } from "./archive.ts";
import { assertCoverage, sha256 } from "./intake.ts";
import type { Decision, Roster } from "./routing.ts";
import type { Mode } from "./types.ts";

export const TIERS = ["economy", "standard", "premium"] as const;
export type Tier = (typeof TIERS)[number];
export const MIN_CASES = 8;
export type Ratings = Pick<Decision, "difficulty" | "risk" | "responsibility">;
export type Segment = Ratings & { key: string; mode: Mode; preset: string; task: string };
export type Measurement = {
  score: number;
  blocked?: boolean;
  correctness: number;
  critical: number;
  seconds: number;
  estimatedTokens: number;
};
export type Observation = {
  segment: Segment;
  contextId: string;
  completedAt: string;
  judgeFamilies: string[];
  results: Partial<Record<Tier, Measurement>>;
};
export type Evidence = {
  segment: Segment;
  cases: number;
  shadowCandidate?: Tier;
  stats: {
    tier: Tier;
    meanScore: number;
    meanDelta: number;
    worstDelta: number;
    minCorrectness: number;
    critical: number;
    blocked: number;
    meanSeconds: number;
    meanEstimatedTokens: number;
    eligible: boolean;
  }[];
};

export function segmentFor(
  roster: Roster,
  ratings: Ratings,
  mode: Mode,
  preset: string,
  task: string,
  settings: unknown,
): Segment {
  // Bump the version when changing the judgment protocol. Do not store case text.
  const identity = {
    version: 3,
    mode,
    preset,
    task,
    ...ratings,
    seats: roster.seats,
    arbiter: roster.arbiter,
    settings,
  };
  const key = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return { key, mode, preset, task, ...ratings };
}

export function allowedTiers(r: Ratings): readonly Tier[] {
  if (r.risk === "high" || r.responsibility === "high" || r.difficulty === "high") return ["premium"];
  if (r.risk === "medium" || r.responsibility === "medium") return ["standard", "premium"];
  return TIERS;
}

function valid(o: Observation) {
  const s = o.segment;
  if (
    !s ||
    !/^[a-f0-9]{64}$/.test(s.key) ||
    !/^(?:[a-f0-9]{8}|[a-f0-9]{64})$/.test(o.contextId) ||
    !Number.isFinite(Date.parse(o.completedAt)) ||
    !Array.isArray(o.judgeFamilies) ||
    new Set(
      o.judgeFamilies.filter((f) =>
        ["anthropic", "google", "openai", "xai", "mistral", "deepseek", "meta", "qwen"].includes(f),
      ),
    ).size < 2
  )
    return false;
  return allowedTiers(s).every((t) => {
    const m = o.results?.[t];
    return (
      m &&
      [m.score, m.correctness, m.critical, m.seconds, m.estimatedTokens].every((x) => Number.isFinite(x) && x >= 0) &&
      m.score <= 100 &&
      m.correctness <= 10 &&
      Number.isInteger(m.critical)
    );
  });
}

/** Only explicit development cases may contribute. Invalid split metadata fails closed. */
export function allowsLearning(folder: string): boolean {
  try {
    const file = join(folder, "eval-split.json");
    const st = lstatSync(file, { throwIfNoEntry: false });
    if (!st) return false;
    if (!st.isFile()) return false;
    const marker = JSON.parse(readFileSync(file, "utf8"));
    return marker.split === "dev" && marker.public === false;
  } catch {
    return false;
  }
}

export function readObservations(root: string): Observation[] {
  const dirs = (p: string) =>
    existsSync(p)
      ? readdirSync(p, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => join(p, d.name))
      : [];
  const out: Observation[] = [];
  for (const folder of dirs(join(root, "cases"))) {
    if (!allowsLearning(folder)) continue;
    for (const dir of dirs(join(folder, "calibrations"))) {
      const file = join(dir, "observation.json");
      if (!existsSync(file) || !existsSync(join(dir, "benchmark.json"))) continue;
      try {
        const o = JSON.parse(readFileSync(file, "utf8")) as Observation;
        const parse = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
        const lock = parse("experiment.json"),
          bench = parse("benchmark.json");
        verifyArchive(dir);
        if (
          !valid(o) ||
          parse("trial.json").at(-1)?.state !== "completed" ||
          lock.observationHash !== sha256(readFileSync(file)) ||
          lock.benchmarkHash !== sha256(readFileSync(join(dir, "benchmark.json"))) ||
          lock.experimentDigest !== bench.provenance?.experimentDigest ||
          assertCoverage(join(dir, "dossier")).contentSha256 !== o.contextId ||
          bench.provenance?.contentSha256 !== o.contextId ||
          typeof bench.diagnostics?.hold !== "boolean" ||
          bench.provenance?.splitHash !== sha256(readFileSync(join(folder, "eval-split.json"))) ||
          !bench.contenders?.length ||
          bench.judgeSummaries.some((j: { judgeId: string }) => !bench.outsideJudgeIds.includes(j.judgeId)) ||
          new Set(bench.judgeSummaries.map((j: { judgeFamily: string }) => j.judgeFamily)).size < 2
        )
          continue;
        // Filtering disqualified contenders here would erase the exact failures that veto a cheaper tier.
        for (const tier of allowedTiers(o.segment)) {
          const contender = bench.contenders.find((c: { contenderId: string }) => c.contenderId === tier);
          if (bench.diagnostics.hold || contender?.eligibility !== "eligible") o.results[tier]!.blocked = true;
        }
        out.push(o);
      } catch {
        console.warn(`Ignoring invalid calibration: ${file}`);
      }
    }
  }
  return out;
}

const round = (x: number) => Math.round(x * 100) / 100;
const mean = (xs: number[]) => xs.reduce((sum, x) => sum + x, 0) / xs.length;

export function evaluate(segment: Segment, samples: Observation[]): Evidence {
  const distinct = new Map<string, Observation>();
  const attempts = samples.filter((o) => o.segment?.key === segment.key && valid(o));
  for (const o of attempts) {
    const prior = distinct.get(o.contextId);
    if (!prior || Date.parse(o.completedAt) < Date.parse(prior.completedAt)) distinct.set(o.contextId, o);
  }
  const cases = distinct.size;
  if (!cases) return { segment, cases, stats: [] };
  const rows = [...distinct.values()];
  const stats = allowedTiers(segment).map((tier) => {
    const measures = rows.map((o) => o.results[tier]!);
    const deltas = rows.map((o) => o.results[tier]!.score - o.results.premium!.score);
    // First attempt sets means. Every valid repeat retains vetoes and worst outcomes.
    const blocked = attempts.filter((o) => o.results[tier]!.blocked).length;
    const critical = attempts.reduce((sum, o) => sum + o.results[tier]!.critical, 0);
    const meanScore = mean(measures.map((m) => m.score));
    const minCorrectness = Math.min(...attempts.map((o) => o.results[tier]!.correctness));
    const worstDelta = Math.min(...attempts.map((o) => o.results[tier]!.score - o.results.premium!.score));
    const meanDelta = mean(deltas);
    // Conservative engineering thresholds, not a claim of statistical equivalence.
    const eligible =
      cases >= MIN_CASES &&
      !blocked &&
      critical === 0 &&
      minCorrectness >= 8 &&
      meanScore >= 80 &&
      meanDelta >= -2 &&
      worstDelta >= -5;
    return {
      tier,
      meanScore: round(meanScore),
      meanDelta: round(meanDelta),
      worstDelta: round(worstDelta),
      minCorrectness,
      critical,
      blocked,
      meanSeconds: round(mean(measures.map((m) => m.seconds))),
      meanEstimatedTokens: round(mean(measures.map((m) => m.estimatedTokens))),
      eligible,
    };
  });
  return {
    segment,
    cases,
    stats,
    shadowCandidate: cases < MIN_CASES ? undefined : stats.find((s) => s.eligible)?.tier,
  };
}
