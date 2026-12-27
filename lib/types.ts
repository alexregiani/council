import type { Decision } from "./routing.ts";

/** One of the AIs on the council. */
export type Seat = {
  id: string;
  name: string;
  instance: string;
  model: string;
  options: Record<string, string>;
  /** Optional pinned role key (e.g. "forensic", "liability") or inline RoleSpec in seats.json. */
  role?: string | RoleSpec;
};

export type Criterion = { id: string; name: string; meaning: string };

/** Deliberation engine mode: classic peer-rated winner (`council`) or adversarial issue-ledger synthesis (`tribunal`). */
export type Mode = "council" | "tribunal";

/** Orthogonal specialist mandate assigned to a seat when using a preset or custom roles. */
export type RoleSpec = {
  key?: string;
  title: string;
  lens: string;
  falsificationMandate: string;
};

/** Persisted controller state in `steps/state.json` (never inside `dossier/`). */
export type RunnerState = {
  aliasSeed: string;
  roleSeed: string;
  slots: { originalSeatId: string; activeSeatId: string; replacedReason?: string }[];
  triedBackups: string[];
  contributors?: string[];
  retryableBackups?: Record<string,number>;
  effectiveArbiterId?: string;
};

export type SeatReplacement = {
  originalSeat: string;
  reason: string;
  replacementSeat: string;
};

/** Single-file quote verification result preserving numbers, currencies, parentheses, and operators. */
export type QuoteMatch = {
  kind: "exact" | "excerpts" | "not_found";
  file?: string;
  omitted?: string;
};

export type PeerStanceCounts = {
  verify: number;
  strengthen: number;
  challenge: number;
  support: number;
  amend: number;
  oppose: number;
  missing: number;
};

/** Anti-sycophancy or epistemic rigor warning detected programmatically. */
export type RigorAlert = {
  round: string;
  seat: string;
  code:
    | "SYCOPHANCY_ALERT"
    | "UNVERIFIED_AGREEMENT"
    | "PREMATURE_CAPITULATION"
    | "UNADDRESSED_CHALLENGE"
    | "WEAK_ANCHOR"
    | "UNVERIFIED_ARITHMETIC"
    | "SABOTAGE_OR_SELF_BIAS_ALERT";
  message: string;
};

export type EvidenceKind = "deterministic_script" | "tool_trace" | "self_report";

export type SeatRigorTelemetry = {
  challengesIssued: number;
  strengthensIssued: number;
  verificationsIssued: number;
  acceptedCriticisms: number;
  rejectedCriticisms: number;
  alerts: number;
};

/** Deterministic check performed on exported deliverable artifacts (e.g., Dr=Cr journal balance, syntax, diff headers). */
export type ArtifactCheck = {
  kind:
    | "claim"
    | "journal_balance"
    | "code_syntax"
    | "patch_format"
    | "table_export"
    | "docx_export"
    | "telemetry_export"
    | "harness_wall";
  target: string;
  passed: boolean;
  detail: string;
};

export type ExportedArtifacts = {
  files: { path: string; kind: "docx" | "xlsx" | "csv" | "patch" | "code" }[];
  checks: ArtifactCheck[];
};

export type ModelFamily = "openai" | "anthropic" | "google" | "xai" | "mistral" | "deepseek" | "meta" | "qwen" | "other";

export type Dispatch = {
  id: string; step: string; seatId: string; providerInstance: string; requestedModel: string;
  operation: "start" | "send"; reason: "initial" | "continuation" | "validation";
  invocation: number; startedAtMs: number; endedAtMs: number | null; outcome: string;
  promptChars: number; promptBytes: number; providerRequests: null; billedTokens: null; cost: null;
};

/** One logical step can include several T3 dispatches. */
export type StepTelemetry = {
  routing?: Pick<Decision, "policy" | "risk" | "difficulty" | "responsibility"> & {
    source?: Decision["source"];
    cases?: number;
    tier?: string;
    effort?: string;
  };
  runId: string;
  caseName: string;
  mode: "council" | "tribunal" | "solo" | "judge";
  preset: string;
  stepOrder: number;
  phaseIndex: number;
  phaseName: string;
  step: string;
  seatId: string;
  seatName: string;
  providerInstance: string;
  model: string;
  modelFamily: ModelFamily;
  startedAtIso: string;
  endedAtIso: string;
  startOffsetMs: number;
  endOffsetMs: number;
  durationMs: number;
  attempts: number;
  validationRetries: number;
  status: "ok" | "retried_ok" | "failed";
  error?: string;
  promptChars: number;
  promptBytes: number | null;
  referencedFilesChars: number;
  outputChars: number;
  outputBytes: number | null;
  estInputTokens: number;
  estOutputTokens: number;
  estTotalTokens: number;
  outputCharsPerSec: number | null;
  threadId?: string;
  threadLink?: string;
  threadItemsDelta?: number;
  verifyExecutions: number;
  verifyFailures: number;
  evidenceKind: EvidenceKind;
};

/** Phase/round aggregate telemetry (wall-clock vs. cumulative compute & parallelism speedup). */
export type PhaseTelemetry = {
  phaseIndex: number;
  phaseName: string;
  callsCount: number;
  succeededCount: number;
  failedCount: number;
  validationRetries: number;
  wallClockMs: number;
  cumulativeComputeMs: number;
  parallelismFactor: number | null;
  meanStepMs: number;
  minStepMs: number;
  maxStepMs: number;
  stragglerSeat: string;
  estInputTokens: number;
  estOutputTokens: number;
  estTotalTokens: number;
};

/** Per-seat quantitative rollup combining compute/tokens, reliability, anti-sycophancy rigor, and outcome quality. */
export type SeatTelemetrySummary = {
  seatId: string;
  seatName: string;
  providerInstance: string;
  model: string;
  modelFamily: ModelFamily;
  roleKey: string;
  turnsRun: number;
  turnsSucceeded: number;
  turnsFailed: number;
  validationRetries: number;
  wasReplaced: boolean;
  totalComputeMs: number;
  meanTurnMs: number;
  maxTurnMs: number;
  promptChars: number;
  promptBytes: number | null;
  referencedFilesChars: number;
  outputChars: number;
  outputBytes: number | null;
  estInputTokens: number;
  estOutputTokens: number;
  estTotalTokens: number;
  threadItemsTotal: number | null;
  verifyExecutions: number;
  challengesIssued: number;
  strengthensIssued: number;
  verificationsIssued: number;
  criticismsAccepted: number;
  criticismsRejected: number;
  rigorAlerts: number;
  // Classic Council quality columns (null in Tribunal)
  round2Score: number | null;
  round4Score: number | null;
  scoreDelta: number | null;
  pickedByCount: number | null;
  isWinner: boolean | null;
  // Tribunal quality columns (null in Classic)
  issuesRaised: number | null;
  issuesAdopted: number | null;
  adoptionRatePct: number | null;
  quotesVerified: number | null;
  quoteVerifiedPct: number | null;
  rubricIndependence: number | null;
  rubricFalsification: number | null;
  rubricGrounding: number | null;
  rubricCoherence: number | null;
  rubricAvg: number | null;
};

/** Complete hard quantitative telemetry attached to every finished run (`result.telemetry` + `telemetry.json`). */
export type RunTelemetry = {
  routing?: Decision;
  runId: string;
  caseName: string;
  mode: "council" | "tribunal" | "solo" | "judge";
  preset: string;
  startedAtIso: string;
  endedAtIso: string;
  tokenMethod: "utf8_char_div_4_heuristic";
  dispatches: Dispatch[];
  summary: {
    /** Active merged wall-clock execution time (excludes idle gaps between crash and `resume`). */
    wallClockMs: number;
    wallClockSec: number;
    /** Raw calendar elapsed time from first turn start to final turn completion. */
    calendarSpanMs: number;
    calendarSpanSec: number;
    cumulativeComputeMs: number;
    cumulativeComputeSec: number;
    computeOverlap: number | null;
    t3Turns: number | null;
    providerRequests: null;
    billedTokens: null;
    cost: null;
    totalCalls: number;
    succeededCalls: number;
    failedCalls: number;
    totalValidationRetries: number;
    failoverCount: number;
    dossierFiles: number;
    dossierChars: number;
    estDossierTokens: number;
    totalPromptChars: number;
    totalPromptBytes: number | null;
    totalReferencedFilesChars: number;
    totalOutputChars: number;
    totalOutputBytes: number | null;
    estInputTokens: number;
    estOutputTokens: number;
    estTotalTokens: number;
    totalThreadItems: number | null;
    finalDeliverableChars: number;
    finalDeliverableWords: number;
  };
  steps: StepTelemetry[];
  phases: PhaseTelemetry[];
  seats: SeatTelemetrySummary[];
};

/** Everything a council or tribunal needs, fixed when it starts and kept as run.json. */
export type Run = {
  claimPolicy?:string;
  coverageHash?:string;
  experimentDigest?: string;
  dossierIdentity?: { contentSha256: string; indexSha256: string };
  requireAll?: boolean;
  routing?: Decision;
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
  /** Default is classic `council`; `tribunal` runs blind discovery -> cross-exam -> rebuttal -> arbiter -> verify. */
  mode?: Mode;
  preset?: string;
  perspective?: string;
  /** Optional orthogonal specialist role per seat id. */
  roles?: Record<string, RoleSpec>;
  /** Explicit seat-to-role assignments (e.g., `{ gpt: "forensic", claude: "gaap" }`). */
  assignments?: Record<string, string>;
  /** Keep preset roles pinned in seat order instead of shuffling by `roleSeed`. */
  pinRoles?: boolean;
  /** Optional decoupled judge seat for `tribunal` mode. */
  arbiter?: Seat;
  /** Optional backup seats used when `--failover` is active and a primary seat fails. */
  fallbacks?: Seat[];
  failover?: boolean;
  /** Opt-in Classic Council Round-2 early exit when all 6 strict consensus floors pass. */
  quick?: boolean;
  /** Omit 4-axis Advocate rubricScores in Tribunal Phase 4 for oversized runs. */
  noRubric?: boolean;
  /** Enable Sharded Swarm Pre-Scan (`0-shard-*`) before Tribunal Phase 1 on multi-section/large dossiers. */
  shard?: boolean;
  /** Skip Phase 5 post-synthesis verification (`5-verify`) in Tribunal mode. */
  noVerify?: boolean;
  /** Optional isolated read-only staging directory holding only `dossier/` and `papers/` during live execution. */
  stageDir?: string;
  /** Private seeds (loaded from steps/state.json when running via CLI). */
  aliasSeed?: string;
  roleSeed?: string;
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
  winner: string | null;
  close: boolean;
  tied?: boolean;
  sensitiveToBallot?:{rater:string;alternative:string};
  conflictedVeto?: { beneficiary: string; displaced: string[] };
  stoppedEarly?: boolean;
  /** Best first. Scores are out of 100, from the other seats only. */
  standings: { seat: string; first: number; final: number; pickedBy: string[]; wrongFor: string[] }[];
  /** Whether every seat saw the others' conclusion as its own, before and after the confrontation. */
  agreed: { first: boolean; final: boolean | null };
  rounds: { first: Round; final: Round };
  confrontation: { author: string; exchanges: Exchange[]; changes: string[] }[];
  disputed: { from: string; problem: string; reply: string; why: string }[];
  others: { seat: string; answer: string }[];
  names: Record<string, string>;
  criteria: Criterion[];
  /** Seats that stopped before the end. An answer they had given stayed in the race. */
  absent: { seat: string; reason: string }[];
  replaced?: SeatReplacement[];
  contextId: string;
  roles?: Record<string, RoleSpec>;
  rigor?: { alerts: RigorAlert[]; perSeat: Record<string, SeatRigorTelemetry> };
  artifacts?: ExportedArtifacts;
  telemetry?: RunTelemetry;
};

// --- Tribunal (Adversarial Blackboard + Decoupled Arbiter + Post-Synthesis Verification) Mode Types ---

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

export type SwarmShardCandidate = {
  swarmId: string;
  shardLabel: string;
  title: string;
  severity: Severity;
  anchor: string;
  quote: string;
  quoteMatch: QuoteMatch;
  claim: string;
  evidence: string;
};

export type SwarmPreScanSummary = {
  shardCount: number;
  candidateCount: number;
  shards: { id: string; label: string; findings: number }[];
};

export type DiscoveryFiling = {
  contextId: string;
  executiveStance: string;
  verificationPerformed: string;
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

export type MinorityDissent = {
  issueId: string;
  principle: string;
  riskIfIgnored: string;
};

export type CrossExamFiling = {
  reviews: Record<string, CrossExamEntry>;
  secondOrderConflicts: SecondOrderFinding[];
  dissents: MinorityDissent[];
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

export type RebuttalFiling = {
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
  issueIds: string[];
  question: string;
  optionA: string;
  optionB: string;
  arbiterRecommendation: string;
};

export type ArbiterFiling = {
  contextId: string;
  executiveVerdict: string;
  overallConfidence: number;
  rubricScores?: Record<string, RubricScore>;
  adjudications: Record<string, IssueAdjudication>;
  humanEscalations: HumanEscalation[];
  deliverableMarkdown: string;
};

export type SynthesisRegression = {
  anchor: string;
  defect: string;
  fix: string;
  fatal: boolean;
};

export type SynthesisVerifyFiling = {
  verdict: "approved" | "needs_repair";
  checkedSummary: string;
  missingRulings: string[];
  regressions: SynthesisRegression[];
};

export type SynthesisRepairFiling = {
  resolutions: Record<string, { action: "fixed" | "rejected_false_alarm"; explanation: string }>;
  deliverableMarkdown: string;
};

export type SynthesisVerification = {
  status: "panel_approved" | "panel_repaired" | "skipped" | "incomplete" | "pending_review";
  reasons?: string[];
  checkedAnswerSha256?: string;
  evidence?:{coverage:"complete"; assertionsChecked:number; assertionsPassed:number; humanAuthorized:false};
  finalReview?: { reviewers: number; approvals: number; unresolved: string[] };
  reviewers: number;
  approvals: number;
  missingRulingsReported: string[];
  fatalRegressionsReported: (SynthesisRegression & { fromAlias: string })[];
  resolutions?: { id: string; summary: string; action: "fixed" | "rejected_false_alarm"; explanation: string }[];
};

export type TribunalIssueStatus =
  | "PEER_SUPPORT"
  | "REFINED_CONSENSUS"
  | "REFINED_UNREVIEWED"
  | "UNREVIEWED"
  | "CONCEDED_WITHDRAWN"
  | "CONCEDED_DESPITE_PEER_SUPPORT"
  | "CONTESTED_DEADLOCK";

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
  quoteMatch: QuoteMatch;
  claim: string;
  evidence: string;
  initialRemedy: string;
  currentRemedySha256?: string;
  currentRemedy: string;
  remedyEditedInR3: boolean;
  /** True when a 1-seat minority claim or challenge carries verified dossier proof against a majority stance. */
  minorityProof: boolean;
  initialConfidence: number;
  currentConfidence: number;
  falsificationTest: string;
  triggeredBy?: string[];
  crossExaminations: (CrossExamEntry & { remedySha256?:string; reviewerSeat: string; reviewerAlias: string })[];
  rebuttal?: RebuttalEntry;
  boardVotes: (ContestedVote & { remedySha256?:string; voterSeat: string; voterAlias: string })[];
  peerCounts: PeerStanceCounts;
  status: TribunalIssueStatus;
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
  swarm?: SwarmPreScanSummary;
  verification?: SynthesisVerification;
  artifacts?: ExportedArtifacts;
  telemetry?: RunTelemetry;
  metrics: {
    totalIssues: number;
    adoptedIssues: number;
    escalatedIssues: number;
    escalationCards: number;
    rejectedIssues: number;
    concededIssues: number;
    rejectedOrConcededIssues: number;
    disagreementRate: number;
    meanConfidence: number;
  };
  rigor: { alerts: RigorAlert[]; perSeat: Record<string, SeatRigorTelemetry> };
  absent: { seat: string; reason: string }[];
  replaced?: SeatReplacement[];
};

export type AnyResult = Result | TribunalResult;
