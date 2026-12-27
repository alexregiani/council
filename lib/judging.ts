import type { BenchmarkResult, TidyJudgmentRow } from "./benchmark.ts";

type Count = { matches: number; comparisons: number; fraction: number | null };
export type Diagnostics = {
  agreement: Count;
  orderChanges: Count;
  firstPositionWins: Count;
  matchedFamilyGap: number | null;
  matchedEntries: number;
  primaryLeader: string | null;
  reverseLeader?: string | null;
  primaryOutsideLeader: string | null;
  reverseOutsideLeader?: string | null;
  reversed?: TidyJudgmentRow[];
  selfBiasAlerts: string[];
  hold: boolean;
};

const count = (values: boolean[]): Count => {
  const matches = values.filter(Boolean).length;
  return { matches, comparisons: values.length, fraction: values.length ? matches / values.length : null };
};
const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
function vote(rows: TidyJudgmentRow[], judge: string, a: string, b: string) {
  const get = (id: string) => rows.find((r) => r.judgeId === judge && r.contenderId === id)!;
  const x = get(a),
    y = get(b);
  if (x.rank == null || y.rank == null) return null;
  return { direction: Math.sign(y.rank - x.rank), earlier: x.blindLabel < y.blindLabel };
}

// Reversed presentations are a sensitivity analysis. They never add votes or independent samples.
export function judgeDiagnostics(b: BenchmarkResult, reverse?: BenchmarkResult): Diagnostics {
  const agreement: boolean[] = [],
    changes: boolean[] = [],
    first: boolean[] = [],
    gaps: number[] = [],
    selfBiasAlerts: string[] = [];
  const judges = b.judgeSummaries.map((j) => j.judgeId);
  for (const c of b.contenders) {
    const rows = b.judgments.filter((r) => r.contenderId === c.contenderId && r.judgeFamily !== "other");
    const same = rows.filter((r) => r.sameFamily),
      outside = rows.filter((r) => !r.sameFamily);
    if (!c.contributorFamilies.includes("other") && same.length && outside.length) {
      const outsideMean = mean(outside.map((r) => r.rawScore));
      gaps.push(mean(same.map((r) => r.rawScore)) - outsideMean);
      for (const s of same) {
        const delta = s.rawScore - outsideMean;
        if (delta >= 15) {
          selfBiasAlerts.push(
            `Self-preference alert: judge ${s.judgeId} (${s.judgeFamily}) scored same-family ${c.contenderId} +${delta.toFixed(1)} pts above outside-family judges.`,
          );
        }
      }
    }
  }
  // Detect overlapping-judge rival filibuster: one judge ranks its own family #1 (0 critical flags)
  // while acting as the sole judge flagging a critical flaw or correctness < 5 veto on an outside rival.
  for (const id of judges) {
    const myRows = b.judgments.filter((r) => r.judgeId === id && r.judgeFamily !== "other");
    const favoredOwn = myRows.some((r) => r.sameFamily && r.rank === 1 && (r.criticalFlawsTotal ?? 0) === 0);
    if (!favoredOwn) continue;
    for (const row of myRows) {
      if (row.sameFamily) continue;
      const flagged = (row.criticalFlawsTotal ?? 0) > 0 || (row.correctness ?? 10) < 5;
      if (!flagged) continue;
      const peersOnEntry = b.judgments.filter((r) => r.contenderId === row.contenderId && r.judgeId !== id);
      if (
        peersOnEntry.length > 0 &&
        peersOnEntry.every((p) => (p.criticalFlawsTotal ?? 0) === 0 && (p.correctness ?? 10) >= 8)
      ) {
        selfBiasAlerts.push(
          `Overlapping-judge filibuster alert: judge ${id} (${row.judgeFamily}) was the sole judge flagging a critical defect on rival ${row.contenderId} while ranking its own family #1 with 0 critical flags.`,
        );
      }
    }
  }
  for (const { rowId: a, colId: d } of b.pairwise) {
    if (a >= d) continue;
    const directions: number[] = [];
    for (const id of judges) {
      const v = vote(b.judgments, id, a, d);
      const alt = reverse && vote(reverse.judgments, id, a, d);
      for (const item of [v, alt]) if (item?.direction) first.push(item.direction > 0 === item.earlier);
      if (!v) continue;
      for (const existing of directions) agreement.push(existing === v.direction);
      directions.push(v.direction);
      if (alt) changes.push(v.direction !== alt.direction);
    }
  }
  const primaryLeader = b.preferenceLeader,
    primaryOutsideLeader = b.outsideLeader;
  let hold = false;
  let downgraded = false;
  if (reverse) {
    for (const c of b.contenders) {
      const alt = reverse.contenders.find((r) => r.contenderId === c.contenderId)!;
      if (alt.eligibility !== "eligible" && c.eligibility === "eligible") {
        c.eligibility = "review";
        c.isParetoOptimal = false;
        c.missing.rankOverall = "review";
        hold = true;
        downgraded = true;
      }
    }
    if (downgraded) {
      const eligible = b.contenders.filter((c) => c.eligibility === "eligible");
      for (const c of eligible) {
        c.isParetoOptimal =
          c.estTotalTokens > 0 &&
          !eligible.some(
            (o) =>
              o.estTotalTokens > 0 &&
              o.estTotalTokens <= c.estTotalTokens &&
              o.rawMeanScore >= c.rawMeanScore &&
              (o.estTotalTokens < c.estTotalTokens || o.rawMeanScore > c.rawMeanScore),
          );
      }
      const priority = { eligible: 0, review: 1, disqualified: 2 };
      b.contenders.sort(
        (a, d) =>
          priority[a.eligibility] - priority[d.eligibility] ||
          (d.pairwiseWinRatePct ?? -1) - (a.pairwiseWinRatePct ?? -1),
      );
    }
    if (primaryOutsideLeader !== reverse.outsideLeader) hold = true;
    if (hold) b.outsideLeader = null;
    if (hold || primaryLeader !== reverse.preferenceLeader) {
      hold = true;
      b.preferenceLeader = null;
      for (const c of b.contenders) {
        c.rankOverall = null;
        if (c.eligibility === "eligible" && c.missing) c.missing.rankOverall = "reversed review changed the outcome";
      }
    }
  }
  return {
    agreement: count(agreement),
    orderChanges: count(changes),
    firstPositionWins: count(first),
    matchedFamilyGap: gaps.length ? mean(gaps) : null,
    matchedEntries: gaps.length,
    primaryLeader,
    primaryOutsideLeader,
    reverseLeader: reverse?.preferenceLeader,
    reverseOutsideLeader: reverse?.outsideLeader,
    reversed: reverse?.judgments,
    selfBiasAlerts,
    hold,
  };
}

export const diagnosticHeaders = [
  "benchmark_id",
  "policy",
  "group",
  "row",
  "reviewers",
  "arbiter",
  "held_out",
  "judge_order",
  "agreement_matches",
  "agreement_comparisons",
  "agreement_fraction",
  "changed_votes",
  "paired_votes",
  "changed_fraction",
  "earlier_wins",
  "decisive_votes",
  "earlier_fraction",
  "matched_family_gap_points",
  "matched_entries",
  "primary_leader",
  "reverse_leader",
  "leader",
  "outside_leader",
  "review_hold",
];

export function diagnosticRow(b: BenchmarkResult) {
  const a = b.allocation!,
    d = b.diagnostics!;
  const fields = (x: Count) => [x.matches, x.comparisons, x.fraction];
  return [
    b.benchmarkId,
    a.policy,
    a.group,
    a.index,
    a.reviewers.join("|"),
    a.arbiter ?? null,
    a.heldOut ?? null,
    a.judgeOrder ?? null,
    ...fields(d.agreement),
    ...fields(d.orderChanges),
    ...fields(d.firstPositionWins),
    d.matchedFamilyGap,
    d.matchedEntries,
    d.primaryLeader,
    d.reverseLeader ?? null,
    b.preferenceLeader,
    b.outsideLeader,
    d.hold,
  ];
}

export function diagnosticText(b: BenchmarkResult) {
  if (!b.diagnostics || !b.allocation) return "";
  const a = b.allocation,
    d = b.diagnostics;
  const ratio = (c: Count) => (c.comparisons ? c.matches + "/" + c.comparisons : "unavailable");
  const uniqueWarnings = [...new Set([...(d.selfBiasAlerts ?? []), ...a.warnings])];
  return [
    `Rotation ${a.policy}, row ${a.index}.${a.heldOut ? " Held out " + a.heldOut + "." : ""}`,
    `Judges agreed on ${ratio(d.agreement)} comparisons. Order changes ${ratio(d.orderChanges)}.`,
    `Matched same-family score gap ${d.matchedFamilyGap?.toFixed(2) ?? "unavailable"} (n=${d.matchedEntries}).`,
    d.hold ? "Reversed review changed the outcome. Human review required." : "",
    ...uniqueWarnings,
  ]
    .filter(Boolean)
    .join(" ");
}
