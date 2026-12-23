/** One of the AIs on the council. */
export type Seat = {
  id: string;
  name: string;
  instance: string;
  model: string;
  options: Record<string, string>;
};

export type Criterion = { id: string; name: string; meaning: string };

/** Deliberation engine mode: classic peer-rated winner (`council`) or adversarial issue-ledger synthesis (`tribunal`). */
export type Mode = "council" | "tribunal";

/** Orthogonal specialist mandate assigned to a seat when using a preset or custom roles. */
export type RoleSpec = {
  title: string;
  lens: string;
  falsificationMandate: string;
};

/** Anti-sycophancy or epistemic rigor warning detected programmatically. */
export type RigorAlert = {
  round: string;
  seat: string;
  code:
    | "SYCOPHANCY_ALERT"
    | "DIPLOMATIC_FLUFF"
    | "UNVERIFIED_AGREEMENT"
    | "PREMATURE_CAPITULATION"
    | "UNADDRESSED_CHALLENGE"
    | "WEAK_ANCHOR";
  message: string;
};

export type SeatRigorTelemetry = {
  challengesIssued: number;
  strengthensIssued: number;
  verificationsIssued: number;
  acceptedCriticisms: number;
  rejectedCriticisms: number;
  alerts: number;
};

/** Everything a council or tribunal needs, fixed when it starts and kept as run.json. */
export type Run = {
  id: string;
  title: string;
  root: string;
  dir: string;
  /** Fingerprint of the shared files. Two seats with the same id read the same bytes. */
  contextId: string;
  seats: Seat[];
  /** What answers are scored on. The first is always whether it is right. */
  criteria: Criterion[];
  web: boolean;
  /** Default is classic `council`; `tribunal` runs blind discovery -> cross-exam -> rebuttal -> decoupled arbiter. */
  mode?: Mode;
  preset?: string;
  perspective?: string;
  /** Optional orthogonal specialist role per seat id. */
  roles?: Record<string, RoleSpec>;
  /** Optional decoupled judge seat for `tribunal` mode. */
  arbiter?: Seat;
  /** Optional backup seats used when `--failover` is active and a primary seat fails in round 1. */
  fallbacks?: Seat[];
  failover?: boolean;
};

// --- Classic Council Mode Types ---

export type Answer = { contextId: string; answer: string; unsure: string[] };

export type Problem = { quote: string; problem: string; serious: boolean };

export type Rating = {
  checked: string;
  problems: Problem[];
  best: string;
  sameConclusion: boolean;
  scores: Record<string, number>;
};

/** What a seat submits after reading the others, under the letters it knows them by. */
export type Ballot = { answers: Record<string, Rating>; why: string; pick: string };

/** One seat's rating of another's answer, with the names back on. `total` is out of 100. */
export type Given = Rating & { rater: string; author: string; total: number };

/** All the ratings of one round, and which answer each seat would give the user. */
export type Round = { given: Given[]; picks: { rater: string; pick: string; why: string }[] };

export type Reply = { criticism: "right" | "partly right" | "wrong"; reply: string };
export type Improved = { replies?: Record<string, Reply>; answer: string; changes: string[]; unsure: string[] };

/** A criticism, and what the author did with it. */
export type Exchange = Problem & Reply & { from: string };

/** What one of the others makes of the last correction. */
export type Verdict = {
  problems: Record<string, { settled: boolean; why: string }>;
  broken: string;
  send: "new" | "earlier";
};

export type Result = {
  mode?: "council";
  title: string;
  answer: string;
  unsure: string[];
  winner: string;
  close: boolean;
  /** Best first. Scores are out of 100, from the other seats only. */
  standings: { seat: string; first: number; final: number; pickedBy: string[]; wrongFor: string[] }[];
  /** Whether every seat saw the others' conclusion as its own, before and after the confrontation. */
  agreed: { first: boolean; final: boolean };
  rounds: { first: Round; final: Round };
  confrontation: { author: string; exchanges: Exchange[]; changes: string[] }[];
  disputed: { from: string; problem: string; reply: string; why: string }[];
  others: { seat: string; answer: string }[];
  names: Record<string, string>;
  criteria: Criterion[];
  /** Seats that stopped before the end. An answer they had given stayed in the race. */
  absent: { seat: string; reason: string }[];
  contextId: string;
  roles?: Record<string, RoleSpec>;
  rigor?: { alerts: RigorAlert[]; perSeat: Record<string, SeatRigorTelemetry> };
};

// --- Tribunal (Adversarial Blackboard + Decoupled Arbiter) Mode Types ---

export type Severity = "CRITICAL" | "MAJOR" | "MINOR";

export type RawFinding = {
  title: string;
  severity: Severity;
  anchor: string;
  quote: string;
  claim: string;
  evidence: string;
  remedy: string;
  confidence: number;
  falsificationTest: string;
};

export type DiscoveryFiling = {
  contextId: string;
  executiveStance: string;
  verificationPerformed: string;
  overallConfidence: number;
  issues: RawFinding[];
};

export type CrossExamEntry = {
  stance: "challenge" | "strengthen" | "verify";
  rationale: string;
  counterEvidence: string;
  counterRemedy: string;
  confidence: number;
};

export type SecondOrderFinding = {
  title: string;
  severity: Severity;
  anchor: string;
  claim: string;
  evidence: string;
  remedy: string;
  confidence: number;
  triggeredBy: string[];
};

export type CrossExamFiling = {
  crossExamSummary: string;
  reviews: Record<string, CrossExamEntry>;
  secondOrderConflicts: SecondOrderFinding[];
};

export type RebuttalEntry = {
  positionDelta: "maintained" | "refined" | "conceded";
  rebuttalArgument: string;
  decisiveEvidence: string;
  finalRemedy: string;
  finalConfidence: number;
};

export type ContestedVote = {
  vote: "support" | "amend" | "oppose";
  rationale: string;
  preferredRemedy: string;
  confidence: number;
};

export type MinorityDissent = {
  issueId: string;
  principle: string;
  riskIfIgnored: string;
};

export type RebuttalFiling = {
  closingStatement: string;
  rebuttals: Record<string, RebuttalEntry>;
  votes: Record<string, ContestedVote>;
  dissents: MinorityDissent[];
};

export type RubricScore = {
  epistemicIndependence: number;
  falsificationRigor: number;
  evidenceGrounding: number;
  logicalCoherence: number;
  assessment: string;
};

export type IssueAdjudication = {
  ruling: "adopted" | "adopted_as_modified" | "rejected" | "escalate_to_human";
  finalAction: string;
  rationale: string;
  confidence: number;
};

export type HumanEscalation = {
  issueId: string;
  question: string;
  optionA: string;
  optionB: string;
  arbiterRecommendation: string;
};

export type ArbiterFiling = {
  executiveVerdict: string;
  overallConfidence: number;
  rubricScores: Record<string, RubricScore>;
  adjudications: Record<string, IssueAdjudication>;
  humanEscalations: HumanEscalation[];
  deliverableMarkdown: string;
};

export type TribunalIssue = {
  issueId: string;
  originRound: 1 | 2;
  authorSeat: string;
  authorAlias: string;
  title: string;
  severity: Severity;
  anchor: string;
  quote: string;
  quoteVerified: boolean;
  claim: string;
  evidence: string;
  initialRemedy: string;
  currentRemedy: string;
  initialConfidence: number;
  currentConfidence: number;
  falsificationTest: string;
  triggeredBy?: string[];
  crossExaminations: (CrossExamEntry & { reviewerSeat: string; reviewerAlias: string })[];
  rebuttal?: RebuttalEntry;
  boardVotes: (ContestedVote & { voterSeat: string; voterAlias: string })[];
  status: "CONSENSUS_VERIFIED" | "REFINED_CONSENSUS" | "CONCEDED_WITHDRAWN" | "CONTESTED_DEADLOCK";
  supportScore: number;
  disagreementScore: number;
  adjudication?: IssueAdjudication;
};

export type TribunalResult = {
  mode: "tribunal";
  title: string;
  preset?: string;
  perspective?: string;
  answer: string;
  executiveVerdict: string;
  overallConfidence: number;
  contextId: string;
  names: Record<string, string>;
  aliases: Record<string, string>;
  roles: Record<string, RoleSpec>;
  arbiter: { id: string; name: string };
  rubricScores: { seat: string; alias: string; average: number; score: RubricScore }[];
  issues: TribunalIssue[];
  humanEscalations: HumanEscalation[];
  dissents: (MinorityDissent & { seat: string; alias: string })[];
  metrics: {
    totalIssues: number;
    adoptedIssues: number;
    escalatedIssues: number;
    rejectedOrConcededIssues: number;
    disagreementRate: number;
    meanConfidence: number;
  };
  rigor: { alerts: RigorAlert[]; perSeat: Record<string, SeatRigorTelemetry> };
  absent: { seat: string; reason: string }[];
  replaced?: { originalSeat: string; reason: string; replacementSeat: string }[];
};

export type AnyResult = Result | TribunalResult;
