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

export const isQuantitativeTask = (preset?: string, taskText = ""): boolean =>
  ["accountants", "proposal", "consistency"].includes(preset ?? "") || /^Journal format:/im.test(taskText);

const CLAIMED_EXEC_RE =
  /\b(?:i|we)\s+(?:ran|executed)\b[^.\n]{0,80}\b(?:python3?|node(?:\.js)?|verify(?:-[a-f0-9]+)?\.mjs|bash|shell|script)\b|\bverify(?:-[a-f0-9]+)?\.mjs\b[^.\n]{0,40}\b(?:confirmed|returned|output|passed|verified|printed|calculated)\b/i;

export const claimsExecutedVerification = (text: string): boolean => CLAIMED_EXEC_RE.test(text);

export type TraceClaim = {
  round: string;
  step: string;
  seat: string;
  text: string;
  requireScriptIfQuantitative?: boolean;
};

/**
 * Compare self-reported `checked` / `verificationPerformed` claims against observable harness execution receipts.
 *  1. In ANY domain/mode, claiming script/tool execution in prose with 0 recorded probe executions triggers `UNVERIFIED_ARITHMETIC`.
 *  2. On quantitative runs (`accountants`, `proposal`, `consistency`, `Journal format:`) with an active harness probe,
 *     completing a primary audit or verification step with 0 recorded probe executions triggers `UNVERIFIED_ARITHMETIC`.
 */
export const auditVerificationTraces = ({
  steps,
  claims,
  quantitative,
  hasHarnessProbe,
}: {
  steps: readonly { step: string; seatId: string; status?: string; verifyExecutions?: number }[];
  claims: readonly TraceClaim[];
  quantitative: boolean;
  hasHarnessProbe: boolean;
}): RigorAlert[] => {
  const alerts: RigorAlert[] = [];
  const stepExecs = new Map<string, number>();
  for (const s of steps) {
    stepExecs.set(s.step + "/" + s.seatId, s.status === "failed" ? 0 : (s.verifyExecutions ?? 0));
  }
  const seen = new Set<string>();
  for (const c of claims) {
    const key = `${c.round}\0${c.seat}`;
    if (seen.has(key)) continue;
    const inStep = stepExecs.get(c.step + "/" + c.seat) ?? 0;
    if (claimsExecutedVerification(c.text) && inStep === 0) {
      seen.add(key);
      alerts.push({
        round: c.round,
        seat: c.seat,
        code: "UNVERIFIED_ARITHMETIC",
        message: `Claimed script/code verification in ${c.round}, but 0 observable verification script executions were recorded in the harness trace.`,
      });
    } else if (hasHarnessProbe && quantitative && c.requireScriptIfQuantitative && inStep === 0) {
      seen.add(key);
      alerts.push({
        round: c.round,
        seat: c.seat,
        code: "UNVERIFIED_ARITHMETIC",
        message: `Quantitative audit in ${c.round} relied on self-report (0 observable verification script executions in harness trace).`,
      });
    }
  }
  return alerts;
};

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
  opts: { rightId?: string; conflictedVeto?: { beneficiary: string; displaced: string[] } } = {},
): { alerts: RigorAlert[]; perSeat: Record<string, SeatRigorTelemetry> } => {
  const rightId = opts.rightId ?? "right";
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
      if (
        mine.length >= 2 &&
        mine.every((g) => (g.scores[rightId] ?? 10) < 5) &&
        mine.every((g) => {
          const coRatings = round.given.filter((o) => o.author === g.author && o.rater !== rater);
          return coRatings.length > 0 && coRatings.every((o) => (o.scores[rightId] ?? 0) >= 7);
        })
      ) {
        alerts.push({
          round: label,
          seat: rater,
          code: "SABOTAGE_OR_SELF_BIAS_ALERT",
          message: `Vetoed every peer draft (${rightId} < 5) in ${label} while independent co-raters scored all of them >= 7.`,
        });
      }
    }
  }

  if (
    opts.conflictedVeto &&
    !alerts.some(
      (a) =>
        a.round === "4-rate" &&
        a.seat === opts.conflictedVeto!.beneficiary &&
        a.code === "SABOTAGE_OR_SELF_BIAS_ALERT",
    )
  ) {
    alerts.push({
      round: "4-rate",
      seat: opts.conflictedVeto.beneficiary,
      code: "SABOTAGE_OR_SELF_BIAS_ALERT",
      message: `Cast an uncorroborated correctness veto against peer draft(s) (${opts.conflictedVeto.displaced.join(", ")}); automatic win withheld.`,
    });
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
  for (const [id, item] of Object.entries(filing.reviews)) {
    if ([item.rationale,item.counterEvidence].some(x => x.trim().length < 8 || /^(?:ok|yes|none|n\/?a|agree|verified|looks good)[.! ]*$/i.test(x.trim())))
      return "review for " + id + " needs specific reasons and counterevidence.";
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

/**
 * Flag all-challenge cross-examination sweeps where one specialist attacks 100% of peer issues (>=3 across >=2 peers)
 * while every single one of those issues was independently verified by co-panelists.
 */
export const auditTribunalSabotage = (seatIds: string[], issues: TribunalIssue[]): RigorAlert[] => {
  if (seatIds.length < 3) return [];
  const alerts: RigorAlert[] = [];
  for (const seat of seatIds) {
    const reviewed = issues.filter((iss) => iss.originRound === 1 && iss.authorSeat !== seat);
    const myReviews = reviewed
      .map((iss) => ({
        iss,
        mine: iss.crossExaminations.find((cx) => cx.reviewerSeat === seat),
        others: iss.crossExaminations.filter((cx) => cx.reviewerSeat !== seat && cx.reviewerSeat !== iss.authorSeat),
      }))
      .filter((x) => x.mine !== undefined);
    const distinctAuthors = new Set(myReviews.map((x) => x.iss.authorSeat));
    if (
      myReviews.length >= 3 &&
      distinctAuthors.size >= 2 &&
      myReviews.every((x) => x.mine!.stance === "challenge") &&
      myReviews.every((x) => x.others.length > 0 && x.others.every((o) => o.stance === "verify"))
    ) {
      alerts.push({
        round: "2-crossexam",
        seat,
        code: "SABOTAGE_OR_SELF_BIAS_ALERT",
        message: `Challenged 100% of peer findings (${myReviews.length}/${myReviews.length}) in 2-crossexam while independent co-reviewers verified every one of them.`,
      });
    }
  }
  return alerts;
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
      if (cx.reviewerSeat === iss.authorSeat || peerSeatsSeen.has(cx.reviewerSeat)) continue;
      peerSeatsSeen.add(cx.reviewerSeat);
      if (cx.stance === "verify") counts.verify++;
      else if (cx.stance === "strengthen") counts.strengthen++;
      else counts.challenge++;
    }

    // Count Round-3 votes from peers
    const voted = new Set<string>();
    for (const v of iss.boardVotes) {
      if (v.voterSeat === iss.authorSeat || voted.has(v.voterSeat)) continue;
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
      voted.add(cx.reviewerSeat);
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
    iss.supportScore = totalReviews ? Number((0.5 + (support-oppose)/(2*(totalReviews+counts.missing))).toFixed(4)) : 0;
    iss.disagreementScore = split;

    iss.remedyEditedInR3 =
      iss.rebuttal !== undefined &&
      iss.rebuttal.positionDelta !== "conceded" &&
      iss.currentRemedy.trim() !== iss.initialRemedy.trim();

    // Proof-Over-Plurality detector: flag 1-vs-majority disputes where the minority carries verified dossier proof
    const authorHasExactQuote = iss.quote.trim() !== "" && iss.quoteMatch.kind === "exact";
    const finalStances=new Map<string,boolean>();
    for(const cx of iss.crossExaminations) if(cx.reviewerSeat!==iss.authorSeat) finalStances.set(cx.reviewerSeat,cx.stance==="challenge");
    for(const v of iss.boardVotes) if(v.voterSeat!==iss.authorSeat) finalStances.set(v.voterSeat,v.vote==="oppose");
    const dissenting=[...finalStances.values()].filter(Boolean).length;
    const majorityOpposesAuthor=dissenting>=2 && dissenting>finalStances.size/2;
    const loneChallengerWithProof =
      counts.challenge === 1 &&
      counts.verify + counts.support >= 1 &&
      iss.crossExaminations.some(
        (c) => c.stance === "challenge" && c.confidence >= 80 && c.counterEvidence.trim().length > 0,
      );
    iss.minorityProof =
      (majorityOpposesAuthor && authorHasExactQuote) ||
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

    if (counts.missing > 0 || totalWeight < totalReviews * 0.5) {
      iss.status = "UNREVIEWED";
      continue;
    }
    if (split >= 0.45 || ratio < 0.62) {
      iss.status = "CONTESTED_DEADLOCK";
    } else {
      iss.status = "PEER_SUPPORT";
    }
  }
};
