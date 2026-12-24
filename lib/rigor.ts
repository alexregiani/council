// Grounded evidence gates, anti-sycophancy telemetry, and exact peer-stance consensus calculations.
import type {
  CrossExamFiling,
  DiscoveryFiling,
  Exchange,
  PeerStanceCounts,
  RebuttalFiling,
  RigorAlert,
  Round,
  SeatRigorTelemetry,
  TribunalIssue,
} from "./types.ts";

const WEAK_ANCHOR_RE = /^(?:general|overall|none|n\/a|entire document|whole file|\s*)$/i;

export const hasConcreteAnchor = (anchor: string): boolean => {
  const clean = anchor.trim();
  return clean.length >= 3 && !WEAK_ANCHOR_RE.test(clean);
};

export const emptyTelemetry = (): SeatRigorTelemetry => ({
  challengesIssued: 0,
  strengthensIssued: 0,
  verificationsIssued: 0,
  acceptedCriticisms: 0,
  rejectedCriticisms: 0,
  alerts: 0,
});

// --- Classic Council Mode Rigor Telemetry ---

export const auditCouncilRigor = (
  seatIds: string[],
  rounds: { first: Round; final: Round },
  confrontation: { author: string; exchanges: Exchange[] }[],
): { alerts: RigorAlert[]; perSeat: Record<string, SeatRigorTelemetry> } => {
  const alerts: RigorAlert[] = [];
  const perSeat: Record<string, SeatRigorTelemetry> = Object.fromEntries(seatIds.map((id) => [id, emptyTelemetry()]));

  for (const [label, round] of [
    ["2-rate", rounds.first],
    ["4-rate", rounds.final],
  ] as const) {
    for (const rater of seatIds) {
      const mine = round.given.filter((g) => g.rater === rater);
      if (mine.length === 0) continue;
      const totalProblems = mine.reduce((sum, g) => sum + g.problems.length, 0);
      perSeat[rater].challengesIssued += totalProblems;
      if (totalProblems === 0 && mine.every((g) => g.total >= 85)) {
        alerts.push({
          round: label,
          seat: rater,
          code: "SYCOPHANCY_ALERT",
          message: `Rated all peer answers >= 85 with zero criticisms in ${label}.`,
        });
      }
    }
  }

  for (const { author, exchanges } of confrontation) {
    const stats = perSeat[author] ?? (perSeat[author] = emptyTelemetry());
    for (const ex of exchanges) {
      if (ex.criticism === "right" || ex.criticism === "partly right") {
        stats.acceptedCriticisms++;
        if (ex.criticism === "right" && ex.reply.trim() === "") {
          alerts.push({
            round: "3-improve",
            seat: author,
            code: "PREMATURE_CAPITULATION",
            message: "Accepted a criticism as right without providing a rationale.",
          });
        }
      } else {
        stats.rejectedCriticisms++;
      }
    }
  }

  for (const alert of alerts) {
    if (perSeat[alert.seat]) perSeat[alert.seat].alerts++;
  }
  return { alerts, perSeat };
};

// --- Tribunal Mode Stance-Agnostic Evidence Gates & Telemetry ---

export const lintDiscovery = (seat: string, filing: DiscoveryFiling): RigorAlert[] => {
  const alerts: RigorAlert[] = [];
  for (const [idx, iss] of filing.issues.entries()) {
    if (!hasConcreteAnchor(iss.anchor)) {
      alerts.push({
        round: "1-discover",
        seat,
        code: "WEAK_ANCHOR",
        message: `Finding #${idx + 1} lacks a specific clause, page, row, or file anchor.`,
      });
    }
  }
  return alerts;
};

/**
 * Stance-agnostic Round-2 evidence gate (replaces forced-objection quotas):
 * Every review—whether `challenge`, `strengthen`, or `verify`—must supply non-empty `rationale`
 * and non-empty `counterEvidence`. Any second-order conflict must supply non-empty `claim`, `evidence`, `remedy`.
 */
export const crossExamFlaw = (filing: CrossExamFiling): string | null => {
  for (const [issueId, entry] of Object.entries(filing.reviews)) {
    if (entry.rationale.trim() === "") {
      return `review for ${issueId} has an empty rationale.`;
    }
    if (entry.counterEvidence.trim() === "") {
      return `review for ${issueId} (${entry.stance}) has empty counterEvidence; cite dossier proof or calculation for every stance.`;
    }
  }
  for (const [idx, so] of filing.secondOrderConflicts.entries()) {
    if (so.claim.trim() === "" || so.evidence.trim() === "" || so.remedy.trim() === "") {
      return `secondOrderConflicts[${idx}] is missing claim, evidence, or remedy.`;
    }
  }
  return null;
};

/**
 * Stance-agnostic Round-3 rebuttal & vote evidence gate.
 */
export const rebuttalFlaw = (filing: RebuttalFiling): string | null => {
  for (const [issueId, reb] of Object.entries(filing.rebuttals)) {
    if (reb.rebuttalArgument.trim() === "") {
      return `rebuttal for ${issueId} has an empty rebuttalArgument.`;
    }
    if (reb.decisiveEvidence.trim() === "") {
      return `rebuttal for ${issueId} has empty decisiveEvidence.`;
    }
    if (reb.positionDelta !== "conceded" && reb.finalRemedy.trim() === "") {
      return `rebuttal for ${issueId} (${reb.positionDelta}) must include a non-empty finalRemedy.`;
    }
  }
  for (const [issueId, vote] of Object.entries(filing.votes)) {
    if (vote.rationale.trim() === "") {
      return `vote for ${issueId} has an empty rationale.`;
    }
    if (vote.vote === "amend" && vote.preferredRemedy.trim() === "") {
      return `vote for ${issueId} (amend) must include a non-empty preferredRemedy.`;
    }
  }
  return null;
};

/**
 * Stance-agnostic Phase-5 post-synthesis verification gate.
 */
export const verifySynthesisFlaw = (
  filing: {
    verdict: "approved" | "needs_repair";
    checkedSummary: string;
    missingRulings: string[];
    regressions: { anchor: string; defect: string; fix: string; fatal: boolean }[];
  },
  adoptedIds: Set<string>,
): string | null => {
  if (filing.checkedSummary.trim() === "") {
    return "checkedSummary is empty; state what rulings, numbers, or clauses you verified against the deliverable.";
  }
  for (const id of filing.missingRulings) {
    if (!adoptedIds.has(id)) {
      return `missingRulings references "${id}", which is not an adopted or adopted_as_modified ruling.`;
    }
  }
  for (const [idx, reg] of filing.regressions.entries()) {
    if (reg.defect.trim() === "" || reg.fix.trim() === "") {
      return `regressions[${idx}] has empty defect or fix.`;
    }
  }
  const hasActionableDefect = filing.missingRulings.length > 0 || filing.regressions.some((r) => r.fatal);
  if (filing.verdict === "needs_repair" && !hasActionableDefect) {
    return 'verdict is "needs_repair" but neither missingRulings nor any fatal regression was listed.';
  }
  if (filing.verdict === "approved" && hasActionableDefect) {
    return 'verdict is "approved" while missingRulings or fatal regressions were reported; use "needs_repair".';
  }
  return null;
};

export const repairSynthesisFlaw = (
  filing: {
    resolutions: Record<string, { action: "fixed" | "rejected_false_alarm"; explanation: string }>;
    deliverableMarkdown: string;
  },
  defectIds: string[],
): string | null => {
  if (filing.deliverableMarkdown.trim() === "") return "deliverableMarkdown is empty.";
  for (const id of defectIds) {
    const res = filing.resolutions[id];
    if (!res || res.explanation.trim() === "") {
      return `resolutions.${id} is missing an explanation.`;
    }
  }
  return null;
};

export const lintCrossExam = (
  seat: string,
  filing: CrossExamFiling,
): { alerts: RigorAlert[]; counts: Pick<SeatRigorTelemetry, "challengesIssued" | "strengthensIssued" | "verificationsIssued"> } => {
  const alerts: RigorAlert[] = [];
  let challengesIssued = 0;
  let strengthensIssued = 0;
  let verificationsIssued = 0;

  for (const [issueId, entry] of Object.entries(filing.reviews)) {
    if (entry.stance === "challenge") challengesIssued++;
    else if (entry.stance === "strengthen") strengthensIssued++;
    else verificationsIssued++;

    if (entry.stance === "verify" && entry.counterEvidence.trim() === "") {
      alerts.push({
        round: "2-crossexam",
        seat,
        code: "UNVERIFIED_AGREEMENT",
        message: `Verified ${issueId} without independent verification proof.`,
      });
    }
  }

  return { alerts, counts: { challengesIssued, strengthensIssued, verificationsIssued } };
};

export const lintRebuttal = (
  seat: string,
  filing: RebuttalFiling,
  ownIssues: TribunalIssue[],
): { alerts: RigorAlert[]; accepted: number; rejected: number } => {
  const alerts: RigorAlert[] = [];
  let accepted = 0;
  let rejected = 0;
  const issueMap = new Map(ownIssues.map((i) => [i.issueId, i]));

  for (const [issueId, reb] of Object.entries(filing.rebuttals)) {
    const orig = issueMap.get(issueId);
    const incomingChallenges = orig
      ? orig.crossExaminations.filter((c) => c.stance === "challenge" || c.stance === "strengthen").length
      : 0;
    const peerVerifies = orig
      ? orig.crossExaminations.filter((c) => c.stance === "verify" || c.stance === "strengthen").length
      : 0;

    if (reb.positionDelta === "conceded" || reb.positionDelta === "refined") accepted++;
    else rejected++;

    if (reb.positionDelta === "conceded" && orig && (orig.initialConfidence >= 70 || peerVerifies >= 1)) {
      if (reb.decisiveEvidence.trim() === "" || peerVerifies >= 1) {
        alerts.push({
          round: "3-rebut",
          seat,
          code: "PREMATURE_CAPITULATION",
          message:
            peerVerifies >= 1
              ? `Conceded ${issueId} despite ${peerVerifies} peer verification/strengthening review(s).`
              : `Conceded high-confidence ${issueId} (${orig.initialConfidence}%) without citing decisive falsifying evidence.`,
        });
      }
    }
    if (
      reb.positionDelta === "maintained" &&
      incomingChallenges >= 2 &&
      reb.finalConfidence >= 90 &&
      reb.decisiveEvidence.trim() === ""
    ) {
      alerts.push({
        round: "3-rebut",
        seat,
        code: "UNADDRESSED_CHALLENGE",
        message: `Maintained ${reb.finalConfidence}% confidence on ${issueId} despite ${incomingChallenges} challenges without counter-proof.`,
      });
    }
  }

  return { alerts, accepted, rejected };
};

/**
 * Exact peer-stance telemetry & calibrated peer-only consensus calculation.
 * Fixes:
 *  - Strict `c / 100` normalization (never mapping `1%` to `100%`)
 *  - Excludes author self-weight from support/oppose sums
 *  - Removes the `0.85` boost on unseen R3 edits; marks edited remedies `REFINED_UNREVIEWED`
 *  - Preserves peer support counts on conceded issues (`CONCEDED_DESPITE_PEER_SUPPORT`)
 *  - Marks 0-peer-review issues `UNREVIEWED` instead of `CONSENSUS_VERIFIED`
 */
export const computeTribunalConsensus = (issues: TribunalIssue[], totalPeersPerIssue?: number): void => {
  const norm = (c: number) => Math.max(0, Math.min(1, c / 100));

  for (const iss of issues) {
    const counts: PeerStanceCounts = {
      verify: 0,
      strengthen: 0,
      challenge: 0,
      support: 0,
      amend: 0,
      oppose: 0,
      missing: 0,
    };

    const peerSeatsSeen = new Set<string>();
    let support = 0;
    let oppose = 0;

    // Count Round-2 cross-examinations from peers
    for (const cx of iss.crossExaminations) {
      if (cx.reviewerSeat === iss.authorSeat) continue;
      peerSeatsSeen.add(cx.reviewerSeat);
      if (cx.stance === "verify") counts.verify++;
      else if (cx.stance === "strengthen") counts.strengthen++;
      else counts.challenge++;
    }

    // Count Round-3 votes from peers
    const voted = new Set<string>();
    for (const v of iss.boardVotes) {
      if (v.voterSeat === iss.authorSeat) continue;
      voted.add(v.voterSeat);
      peerSeatsSeen.add(v.voterSeat);
      const w = norm(v.confidence);
      if (v.vote === "support") {
        counts.support++;
        support += w;
      } else if (v.vote === "amend") {
        counts.amend++;
        support += w * 0.5;
        oppose += w * 0.5;
      } else {
        counts.oppose++;
        oppose += w;
      }
    }

    // Incorporate Round-2 stances for peers who did not cast a Round-3 vote (never adding author self-weight or 0.85 refined credit)
    for (const cx of iss.crossExaminations) {
      if (cx.reviewerSeat === iss.authorSeat || voted.has(cx.reviewerSeat)) continue;
      const w = norm(cx.confidence);
      if (cx.stance === "verify") {
        support += w;
      } else if (cx.stance === "strengthen") {
        support += w * 0.5;
        oppose += w * 0.5;
      } else {
        oppose += w;
      }
    }

    if (totalPeersPerIssue !== undefined) {
      counts.missing = Math.max(0, totalPeersPerIssue - peerSeatsSeen.size);
    }
    iss.peerCounts = counts;

    const totalReviews = peerSeatsSeen.size;
    const totalWeight = support + oppose;
    const ratio = totalReviews === 0 ? 0 : totalWeight > 0 ? support / totalWeight : 0.5;
    const split = totalReviews === 0 ? 0 : Number((1 - Math.abs(2 * ratio - 1)).toFixed(2));
    iss.supportScore = Number(ratio.toFixed(2));
    iss.disagreementScore = split;

    iss.remedyEditedInR3 =
      iss.rebuttal !== undefined &&
      iss.rebuttal.positionDelta !== "conceded" &&
      iss.currentRemedy.trim() !== iss.initialRemedy.trim();

    // Proof-Over-Plurality detector: flag 1-vs-majority disputes where the minority carries verified dossier proof
    const authorHasExactQuote = iss.quote.trim() !== "" && iss.quoteMatch.kind === "exact";
    const majorityOpposesAuthor =
      counts.challenge + counts.oppose > counts.verify + counts.strengthen + counts.support &&
      counts.challenge + counts.oppose >= 2;
    const loneChallengerWithProof =
      counts.challenge === 1 &&
      counts.verify + counts.support >= 1 &&
      iss.crossExaminations.some(
        (c) => c.stance === "challenge" && c.confidence >= 80 && c.counterEvidence.trim().length > 0,
      );
    iss.minorityProof =
      (majorityOpposesAuthor && (authorHasExactQuote || iss.currentConfidence >= 85)) ||
      loneChallengerWithProof;

    if (iss.rebuttal?.positionDelta === "conceded") {
      iss.status =
        counts.verify + counts.strengthen + counts.support >= 1
          ? "CONCEDED_DESPITE_PEER_SUPPORT"
          : "CONCEDED_WITHDRAWN";
      continue;
    }

    if (totalReviews === 0) {
      iss.status = "UNREVIEWED";
      continue;
    }

    if (iss.remedyEditedInR3) {
      iss.status = "REFINED_UNREVIEWED";
      continue;
    }

    if (split >= 0.45 || ratio < 0.62) {
      iss.status = "CONTESTED_DEADLOCK";
    } else {
      iss.status = "CONSENSUS_VERIFIED";
    }
  }
};
