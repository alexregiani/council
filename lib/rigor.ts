// Anti-sycophancy & epistemic rigor linter + ReConcile confidence-weighted consensus metrics.
import type {
  CrossExamFiling,
  DiscoveryFiling,
  Exchange,
  RebuttalFiling,
  RigorAlert,
  Round,
  SeatRigorTelemetry,
  TribunalIssue,
} from "./types.ts";

const SYCOPHANTIC_PHRASES = [
  /\bi completely agree with everything\b/i,
  /\bno flaws found\b/i,
  /\bspot on across the board\b/i,
  /\bnothing to critique\b/i,
  /\bfully concur with all\b/i,
];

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
      for (const g of mine) {
        if (SYCOPHANTIC_PHRASES.some((re) => re.test(g.checked))) {
          alerts.push({
            round: label,
            seat: rater,
            code: "DIPLOMATIC_FLUFF",
            message: `Used rubber-stamp phrasing while checking ${g.author} in ${label}.`,
          });
        }
      }
    }
  }

  for (const { author, exchanges } of confrontation) {
    const stats = perSeat[author] ?? (perSeat[author] = emptyTelemetry());
    for (const ex of exchanges) {
      if (ex.criticism === "right" || ex.criticism === "partly right") {
        stats.acceptedCriticisms++;
        if (ex.criticism === "right" && ex.reply.trim().length < 20) {
          alerts.push({
            round: "3-improve",
            seat: author,
            code: "PREMATURE_CAPITULATION",
            message: `Accepted criticism ("${ex.problem.slice(0, 60)}") as right without citing concrete justification.`,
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

// --- Tribunal Mode Linting & ReConcile Consensus Math ---

export const lintDiscovery = (seat: string, filing: DiscoveryFiling): RigorAlert[] => {
  const alerts: RigorAlert[] = [];
  for (const [idx, iss] of filing.issues.entries()) {
    if (!hasConcreteAnchor(iss.anchor)) {
      alerts.push({
        round: "1-discover",
        seat,
        code: "WEAK_ANCHOR",
        message: `Finding #${idx + 1} ("${iss.title}") lacks a specific clause, page, row, or file anchor.`,
      });
    }
  }
  return alerts;
};

/** Hard gate for Round 2 cross-exam: return error string to trigger a retry if the seat rubber-stamped everything. */
export const crossExamFlaw = (filing: CrossExamFiling): string | null => {
  const entries = Object.values(filing.reviews);
  if (entries.length === 0) return null;
  const adversarial = entries.filter((e) => e.stance === "challenge" || e.stance === "strengthen").length;
  if (entries.length >= 2 && adversarial === 0) {
    return "you verified every peer claim without a single challenge or strengthening critique. Re-examine the peer claims critically and expose weaknesses, missing edge cases, or sharper remedies.";
  }
  if (entries.some((e) => e.rationale.trim().length < 12)) {
    return "one or more cross-examination rationales are empty or too brief to evaluate.";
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

    if (SYCOPHANTIC_PHRASES.some((re) => re.test(entry.rationale))) {
      alerts.push({
        round: "2-crossexam",
        seat,
        code: "DIPLOMATIC_FLUFF",
        message: `Used rubber-stamp phrasing on ${issueId}.`,
      });
    }
    if (entry.stance === "verify" && entry.counterEvidence.trim().length < 15) {
      alerts.push({
        round: "2-crossexam",
        seat,
        code: "UNVERIFIED_AGREEMENT",
        message: `Verified ${issueId} without citing independent verification proof.`,
      });
    }
  }

  if (Object.keys(filing.reviews).length > 0 && challengesIssued + strengthensIssued === 0) {
    alerts.push({
      round: "2-crossexam",
      seat,
      code: "SYCOPHANCY_ALERT",
      message: "Issued zero challenge or strengthen critiques during anonymized cross-examination.",
    });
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

    if (reb.positionDelta === "conceded" || reb.positionDelta === "refined") accepted++;
    else rejected++;

    if (reb.positionDelta === "conceded" && orig && orig.initialConfidence >= 70 && reb.decisiveEvidence.trim().length < 25) {
      alerts.push({
        round: "3-rebut",
        seat,
        code: "PREMATURE_CAPITULATION",
        message: `Conceded high-confidence ${issueId} (${orig.initialConfidence}%) without citing decisive falsifying evidence.`,
      });
    }
    if (
      reb.positionDelta === "maintained" &&
      incomingChallenges >= 2 &&
      reb.finalConfidence >= 90 &&
      reb.decisiveEvidence.trim().length < 30
    ) {
      alerts.push({
        round: "3-rebut",
        seat,
        code: "UNADDRESSED_CHALLENGE",
        message: `Maintained ${reb.finalConfidence}% confidence on ${issueId} despite ${incomingChallenges} challenges without substantive counter-proof.`,
      });
    }
  }

  return { alerts, accepted, rejected };
};

/** ReConcile-style confidence-weighted support & normalized disagreement entropy across all Tribunal issues. */
export const computeTribunalConsensus = (issues: TribunalIssue[]): void => {
  for (const iss of issues) {
    if (iss.rebuttal?.positionDelta === "conceded") {
      iss.status = "CONCEDED_WITHDRAWN";
      iss.supportScore = 0;
      iss.disagreementScore = 0;
      continue;
    }

    const norm = (c: number) => Math.max(0, Math.min(1, c > 1 ? c / 100 : c));
    let support = norm(iss.currentConfidence);
    let oppose = 0;

    const voted = new Set(iss.boardVotes.map((v) => v.voterSeat));
    for (const v of iss.boardVotes) {
      const w = norm(v.confidence);
      if (v.vote === "support") support += w;
      else if (v.vote === "amend") {
        support += w * 0.65;
        oppose += w * 0.35;
      } else oppose += w;
    }

    for (const cx of iss.crossExaminations) {
      if (voted.has(cx.reviewerSeat)) continue;
      const w = norm(cx.confidence);
      if (cx.stance === "verify") support += w;
      else if (cx.stance === "strengthen") {
        if (iss.rebuttal?.positionDelta === "refined") support += w * 0.85;
        else {
          support += w * 0.5;
          oppose += w * 0.5;
        }
      } else oppose += w;
    }

    const total = support + oppose;
    const ratio = total > 0 ? support / total : 0.5;
    const entropy = Number((1 - Math.abs(2 * ratio - 1)).toFixed(2));
    iss.supportScore = Number(ratio.toFixed(2));
    iss.disagreementScore = entropy;

    if (entropy >= 0.45 || ratio < 0.62) iss.status = "CONTESTED_DEADLOCK";
    else if (iss.rebuttal?.positionDelta === "refined") iss.status = "REFINED_CONSENSUS";
    else iss.status = "CONSENSUS_VERIFIED";
  }
};
