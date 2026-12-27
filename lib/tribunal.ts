// Adversarial Blackboard Tribunal Engine — built on Council's consolidated validate-before-save runner.
//
// 0. swarm      optional Sharded Swarm Pre-Scan (`--shard`) on multi-section/large dossiers in ephemeral threads
// 1. discover   each AI works blind under an orthogonal specialist lens (up to 12 grounded issues)
// 2. crossexam  anonymized grounded cross-examination + second-order conflict hunt + R2 dissents
// 3. rebut      selective Phase 3 for contested own issues and Round-2 second-order conflicts
// 4. arbiter    decoupled judge applies Proof-Over-Plurality, validates escalation partition, synthesizes deliverable
// 5. verify     post-synthesis panelist audit (`5-verify`) + targeted Arbiter repair (`6-repair`) if regressions found
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as briefs from "./briefs.ts";
import { compileDossierFiles } from "./intake.ts";
import { resolveRoles } from "./presets.ts";
import {
  auditTribunalSabotage,
  auditVerificationTraces,
  computeTribunalConsensus,
  crossExamFlaw,
  emptyTelemetry,
  isQuantitativeTask,
  lintCrossExam,
  lintDiscovery,
  lintRebuttal,
  rebuttalFlaw,
  repairSynthesisFlaw,
  type TraceClaim,
  verifySynthesisFlaw,
} from "./rigor.ts";
import { createSessionRunner, requireAll, type Tools } from "./runner.ts";
import { each, list, object, oneOf, PCT, RUBRIC5, TEXT, YES } from "./schema.ts";
import { runSwarmPreScan } from "./swarm.ts";
import type { Schema } from "./t3.ts";
import { findQuote, inlineClean, quoted, shuffle } from "./text.ts";
import type {
  ArbiterFiling,
  CrossExamFiling,
  DiscoveryFiling,
  QuoteMatch,
  RebuttalFiling,
  RigorAlert,
  Run,
  Seat,
  SeatRigorTelemetry,
  SwarmPreScanSummary,
  SynthesisRepairFiling,
  SynthesisVerification,
  SynthesisVerifyFiling,
  TribunalIssue,
  TribunalResult,
} from "./types.ts";

export const MAX_DISCOVERY_ISSUES = 12;

const DISCOVERY_SCHEMA = object({
  contextId: TEXT,
  executiveStance: TEXT,
  verificationPerformed: TEXT,
  issues: list(
    object({
      title: TEXT,
      severity: oneOf("CRITICAL", "MAJOR", "MINOR"),
      anchor: TEXT,
      quote: TEXT,
      claim: TEXT,
      evidence: TEXT,
      remedy: TEXT,
      confidence: PCT,
      falsificationTest: TEXT,
    }),
    MAX_DISCOVERY_ISSUES,
  ),
});

const DISSENT_LIST = list(object({ issueId: TEXT, principle: TEXT, riskIfIgnored: TEXT }), 3);

const crossExamSchema = (peerIssueIds: string[]): Schema =>
  object({
    reviews: each(
      peerIssueIds,
      object({
        stance: oneOf("challenge", "strengthen", "verify"),
        rationale: TEXT,
        counterEvidence: TEXT,
        counterRemedy: TEXT,
        confidence: PCT,
      }),
    ),
    secondOrderConflicts: list(
      object({
        title: TEXT,
        severity: oneOf("CRITICAL", "MAJOR", "MINOR"),
        anchor: TEXT,
        claim: TEXT,
        evidence: TEXT,
        remedy: TEXT,
        confidence: PCT,
        triggeredBy: list(TEXT, 4),
      }),
      3,
    ),
    dissents: DISSENT_LIST,
  });

const rebuttalSchema = (ownIds: string[], secondOrderIds: string[]): Schema =>
  object({
    rebuttals: each(
      ownIds,
      object({
        positionDelta: oneOf("maintained", "refined", "conceded"),
        rebuttalArgument: TEXT,
        decisiveEvidence: TEXT,
        finalRemedy: TEXT,
        finalConfidence: PCT,
      }),
    ),
    votes: each(
      secondOrderIds,
      object({
        vote: oneOf("support", "amend", "oppose"),
        rationale: TEXT,
        preferredRemedy: TEXT,
        confidence: PCT,
      }),
    ),
    dissents: DISSENT_LIST,
  });

const arbiterSchema = (advocateAliases: string[], issueIds: string[], includeRubric: boolean): Schema =>
  object({
    contextId: TEXT,
    executiveVerdict: TEXT,
    overallConfidence: PCT,
    ...(includeRubric
      ? {
          rubricScores: each(
            advocateAliases,
            object({
              epistemicIndependence: RUBRIC5,
              falsificationRigor: RUBRIC5,
              evidenceGrounding: RUBRIC5,
              logicalCoherence: RUBRIC5,
              assessment: TEXT,
            }),
          ),
        }
      : {}),
    adjudications: each(
      issueIds,
      object({
        ruling: oneOf("adopted", "adopted_as_modified", "rejected", "escalate_to_human"),
        finalAction: TEXT,
        rationale: TEXT,
        confidence: PCT,
      }),
    ),
    humanEscalations: list(
      object({
        issueIds: list(TEXT, Math.max(1, issueIds.length)),
        question: TEXT,
        optionA: TEXT,
        optionB: TEXT,
        arbiterRecommendation: TEXT,
      }),
      Math.max(8, issueIds.length),
    ),
    deliverableMarkdown: TEXT,
  });

const verifySynthesisSchema = (maxAdopted: number): Schema =>
  object({
    verdict: oneOf("approved", "needs_repair"),
    checkedSummary: TEXT,
    missingRulings: list(TEXT, Math.max(1, maxAdopted)),
    regressions: list(
      object({
        anchor: TEXT,
        defect: TEXT,
        fix: TEXT,
        fatal: YES,
      }),
      4,
    ),
  });

const repairSynthesisSchema = (defectIds: string[]): Schema =>
  object({
    resolutions: each(
      defectIds,
      object({
        action: oneOf("fixed", "rejected_false_alarm"),
        explanation: TEXT,
      }),
    ),
    deliverableMarkdown: TEXT,
  });

const formatQuoteStatus = (quote: string, match: QuoteMatch): string => {
  if (quote.trim() === "") return "(Omission claim — no verbatim quote)";
  const clean = inlineClean(quote, 160);
  if (match.kind === "exact") return `"${clean}" [text match: exact (${match.file ?? "dossier"})]`;
  if (match.kind === "excerpts") {
    const omitted = match.omitted ? `; omitted: "${inlineClean(match.omitted, 160)}"` : "";
    return `"${clean}" [text match: excerpts (${match.file ?? "dossier"}${omitted})]`;
  }
  return `"${clean}" [text match: not found in any single dossier file]`;
};

const aliasSlug = (alias: string): string => alias.toLowerCase().replace(/[^a-z0-9]+/g, "-");

const fencedFiling = (alias: string, body: string): string =>
  `<filing from="${alias}">\n\n${body.replaceAll("</filing", "< /filing")}\n\n</filing>`;

const fencedDeliverable = (markdownText: string): string =>
  `<deliverable>\n\n${markdownText.replaceAll("</deliverable", "< /deliverable")}\n\n</deliverable>`;

const formatCrossExamPaper = (
  peers: { alias: string; filing: DiscoveryFiling; issues: TribunalIssue[] }[],
): string =>
  peers
    .map(({ alias, filing, issues }) => {
      const blocks = issues.map((iss) =>
        [
          `### ${iss.issueId} [${iss.severity}] — ${inlineClean(iss.title)} (Confidence: ${iss.initialConfidence}%)`,
          `- Anchor: ${inlineClean(iss.anchor)}`,
          `- Quote: ${formatQuoteStatus(iss.quote, iss.quoteMatch)}`,
          `- Claim:\n${quoted(iss.claim)}`,
          `- Evidence:\n${quoted(iss.evidence)}`,
          `- Proposed remedy:\n${quoted(iss.initialRemedy)}`,
          `- Author's falsification test:\n${quoted(iss.falsificationTest)}`,
        ].join("\n"),
      );
      const body = [
        `Stance:\n${quoted(filing.executiveStance)}`,
        `Verification:\n${quoted(filing.verificationPerformed)}`,
        ...blocks,
      ].join("\n\n");
      return `# ${alias}\n\n${fencedFiling(alias, body)}`;
    })
    .join("\n\n---\n\n") + "\n";

const formatRebuttalPaper = (ownIssues: TribunalIssue[], secondOrderIssues: TribunalIssue[]): string => {
  const ownMd =
    ownIssues.length === 0
      ? "None of your Round 1 issues were challenged or strengthened."
      : ownIssues
          .map((iss) => {
            const reviews = iss.crossExaminations
              .map(
                (c) =>
                  `- ${c.reviewerAlias} [${c.stance.toUpperCase()}, ${c.confidence}%]:\n${quoted(c.rationale)}\n  Evidence:\n${quoted(c.counterEvidence)}${c.counterRemedy.trim() ? `\n  Counter-remedy:\n${quoted(c.counterRemedy)}` : ""}`,
              )
              .join("\n");
            return [
              `## ${iss.issueId} [${iss.severity}] — ${inlineClean(iss.title)} (Your R1 confidence: ${iss.initialConfidence}%)`,
              `Anchor: ${inlineClean(iss.anchor)}`,
              `Your claim:\n${quoted(iss.claim)}`,
              `Your initial remedy:\n${quoted(iss.initialRemedy)}`,
              `Peer cross-examinations:\n${reviews}`,
            ].join("\n\n");
          })
          .join("\n\n");

  const secondOrderMd =
    secondOrderIssues.length === 0
      ? "No Round-2 second-order conflicts require your vote."
      : secondOrderIssues
          .map((iss) => {
            const triggered =
              iss.triggeredBy && iss.triggeredBy.length > 0
                ? `Triggered by: ${iss.triggeredBy.map((id) => inlineClean(id, 40)).join(", ")}`
                : "Triggered by: (not specified)";
            return [
              `## ${iss.issueId} [${iss.severity}] (${iss.authorAlias}, Second-Order Conflict) — ${inlineClean(iss.title)}`,
              `Anchor: ${inlineClean(iss.anchor)}`,
              triggered,
              `Claim:\n${quoted(iss.claim)}`,
              `Evidence:\n${quoted(iss.evidence)}`,
              `Proposed remedy:\n${quoted(iss.currentRemedy)}`,
            ].join("\n\n");
          })
          .join("\n\n");

  return `# Part A: Your Contested Issues & Incoming Peer Critiques\n\n${ownMd}\n\n---\n\n# Part B: Round-2 Second-Order Conflicts\n\n${secondOrderMd}\n`;
};

const formatPeerCounts = (iss: TribunalIssue): string => {
  const c = iss.peerCounts;
  const r2 = `R2 peers: ${c.verify} verify, ${c.strengthen} strengthen, ${c.challenge} challenge`;
  const r3 =
    c.support + c.amend + c.oppose > 0
      ? ` | R3 votes: ${c.support} support, ${c.amend} amend, ${c.oppose} oppose`
      : "";
  const missing = c.missing > 0 ? ` | missing: ${c.missing}` : "";
  return `${r2}${r3}${missing}`;
};

const formatArbiterBlackboard = (
  aliases: Record<string, string>,
  issues: TribunalIssue[],
  dissents: { alias: string; issueId: string; principle: string; riskIfIgnored: string }[],
  perSeat: Record<string, SeatRigorTelemetry>,
): string => {
  const seatSummary = Object.entries(aliases)
    .sort(([, a], [, b]) => a.localeCompare(b))
    .map(([seatId, alias]) => {
      const t = perSeat[seatId] ?? emptyTelemetry();
      return `- **${alias}**: R2 ${t.challengesIssued} challenge, ${t.strengthensIssued} strengthen, ${t.verificationsIssued} verify; R3 ${t.acceptedCriticisms} refined/conceded, ${t.rejectedCriticisms} maintained.`;
    })
    .join("\n");

  const issuesMd =
    issues.length === 0
      ? "No defects were filed by any panelist during Blind Discovery."
      : issues
          .map((iss) => {
            const isZeroSupportConceded = iss.status === "CONCEDED_WITHDRAWN";
            const cx = iss.crossExaminations
              .map(
                (c) =>
                  `- ${c.reviewerAlias} [${c.stance.toUpperCase()}, ${c.confidence}%]:\n${quoted(c.rationale)}\n  Proof:\n${quoted(c.counterEvidence)}${c.counterRemedy.trim() ? `\n  Counter-remedy:\n${quoted(c.counterRemedy)}` : ""}`,
              )
              .join("\n");
            const reb = iss.rebuttal
              ? `- R3 Rebuttal [${iss.rebuttal.positionDelta.toUpperCase()}, ${iss.rebuttal.finalConfidence}%]:\n${quoted(iss.rebuttal.rebuttalArgument)}\n  Decisive proof:\n${quoted(iss.rebuttal.decisiveEvidence)}`
              : "- R3 Rebuttal: None (uncontested in R2 or skipped)";
            const votes = iss.boardVotes
              .map(
                (v) =>
                  `- ${v.voterAlias} [${v.vote.toUpperCase()}, ${v.confidence}%]:\n${quoted(v.rationale)}${v.preferredRemedy.trim() ? `\n  Preferred remedy:\n${quoted(v.preferredRemedy)}` : ""}`,
              )
              .join("\n");

            const remedySection = iss.remedyEditedInR3
              ? [
                  `- Initial remedy (reviewed in R2):\n${quoted(iss.initialRemedy)}`,
                  `- R3 revised remedy (unreviewed by peers — REFINED_UNREVIEWED):\n${quoted(iss.currentRemedy)}`,
                ]
              : [`- Proposed remedy:\n${quoted(iss.currentRemedy)}`];

            const flags = [
              iss.minorityProof ? "FLAG: MINORITY_PROOF_CHECK_REQUIRED" : null,
              iss.status === "CONCEDED_DESPITE_PEER_SUPPORT" ? "FLAG: CONCEDED_DESPITE_PEER_SUPPORT" : null,
              iss.status === "UNREVIEWED" ? "FLAG: UNREVIEWED" : null,
              iss.status === "REFINED_UNREVIEWED" ? "FLAG: REFINED_UNREVIEWED" : null,
              isZeroSupportConceded ? "FLAG: CONCEDED_ZERO_PEER_SUPPORT" : null,
            ].filter(Boolean);

            return [
              `## ${iss.issueId} [${iss.severity}] — ${inlineClean(iss.title)}`,
              `- Raised by: ${iss.authorAlias} (Round ${iss.originRound})${flags.length ? ` | ${flags.join(" | ")}` : ""}`,
              `- Anchor: ${inlineClean(iss.anchor)}`,
              ...(iss.originRound === 2 && iss.triggeredBy?.length
                ? [`- Triggered by: ${iss.triggeredBy.map((id) => inlineClean(id, 40)).join(", ")}`]
                : []),
              `- Quote: ${formatQuoteStatus(iss.quote, iss.quoteMatch)}`,
              `- Peer telemetry: ${formatPeerCounts(iss)} | Author confidence: ${iss.initialConfidence}% -> ${iss.currentConfidence}%`,
              `- Claim:\n${quoted(iss.claim)}`,
              `- Evidence:\n${quoted(iss.evidence)}`,
              ...remedySection,
              cx ? `- R2 Cross-examinations:\n${cx}` : null,
              reb,
              votes ? `- R3 Votes:\n${votes}` : null,
            ]
              .filter(Boolean)
              .join("\n");
          })
          .join("\n\n");

  const dissentMd =
    dissents.length === 0
      ? ""
      : `\n\n# Registered Non-Negotiable Dissents\n\n${dissents
          .map(
            (d) =>
              `- **${d.alias}** on ${inlineClean(d.issueId, 40)}:\n${quoted(d.principle)}\n  Risk if ignored:\n${quoted(d.riskIfIgnored)}`,
          )
          .join("\n")}`;

  return `# Anonymized Panel Telemetry\n\n${seatSummary}\n\n# Shared Blackboard Issue Ledger\n\n${issuesMd}${dissentMd}\n`;
};

const formatVerificationDraftPaper = (issues: TribunalIssue[], deliverableMarkdown: string): string => {
  const adopted = issues.filter((i) =>
    ["adopted", "adopted_as_modified"].includes(i.adjudication?.ruling ?? ""),
  );
  const rejected = issues.filter((i) => i.adjudication?.ruling === "rejected");

  const adoptedMd =
    adopted.length === 0
      ? "None."
      : adopted
          .map(
            (i) =>
              `- **${i.issueId}** [${i.adjudication!.ruling.toUpperCase()}] (${inlineClean(i.anchor)}) — ${inlineClean(i.title)}\n  Required action:\n${quoted(i.adjudication!.finalAction)}`,
          )
          .join("\n");

  const rejectedMd =
    rejected.length === 0
      ? "None."
      : rejected
          .map((i) => `- **${i.issueId}** [REJECTED] (${inlineClean(i.anchor)}) — ${inlineClean(i.title)}`)
          .join("\n");

  return `# Adopted & Modified Rulings That Must Hold in Deliverable\n\n${adoptedMd}\n\n# Rejected Rulings (Must Not Sneak In)\n\n${rejectedMd}\n\n# Synthesized Deliverable Under Audit\n\n${fencedDeliverable(deliverableMarkdown)}\n`;
};

export const arbiterFlaw = (
  verdict: ArbiterFiling,
  expectedContextId: string,
  issueIds: string[],
): string | null => {
  if (verdict.contextId.trim() !== expectedContextId) {
    return "contextId does not match INDEX.md; read the locked dossier before ruling.";
  }
  if (verdict.executiveVerdict.trim() === "") return "executiveVerdict is empty.";
  if (verdict.deliverableMarkdown.trim() === "") return "deliverableMarkdown is empty.";

  const escalatedSet = new Set<string>();
  for (const id of issueIds) {
    const adj = verdict.adjudications[id];
    if (!adj) return `missing adjudication for ${id}.`;
    if (adj.rationale.trim() === "") return `adjudication for ${id} has an empty rationale.`;
    if ((adj.ruling === "adopted" || adj.ruling === "adopted_as_modified") && adj.finalAction.trim() === "") {
      return `adjudication for ${id} (${adj.ruling}) has an empty finalAction.`;
    }
    if (adj.ruling === "escalate_to_human") escalatedSet.add(id);
  }

  const covered = new Set<string>();
  for (const [idx, card] of verdict.humanEscalations.entries()) {
    if (!Array.isArray(card.issueIds) || card.issueIds.length === 0) {
      return `humanEscalations[${idx}] has empty issueIds.`;
    }
    if (
      card.question.trim() === "" ||
      card.optionA.trim() === "" ||
      card.optionB.trim() === "" ||
      card.arbiterRecommendation.trim() === ""
    ) {
      return `humanEscalations[${idx}] is missing question, optionA, optionB, or arbiterRecommendation.`;
    }
    for (const id of card.issueIds) {
      if (!escalatedSet.has(id)) {
        return `humanEscalations[${idx}] references "${id}" which was not ruled escalate_to_human.`;
      }
      if (covered.has(id)) {
        return `escalated issue "${id}" appears in multiple humanEscalations cards.`;
      }
      covered.add(id);
    }
  }
  for (const id of escalatedSet) {
    if (!covered.has(id)) {
      return `issue "${id}" was ruled escalate_to_human but is missing from humanEscalations[].issueIds.`;
    }
  }
  return null;
};

/** Apply the export checks to the exact reviewed answer before any success is published. */
export function reconcileVerification(result: TribunalResult): void {
  const v = result.verification;
  if (!v) return;
  const reasons = v.reasons ??= [];
  const checks = result.artifacts?.checks;
  const claims=checks?.filter(c=>c.kind==="claim")??[];
  v.evidence={coverage:"complete",assertionsChecked:claims.length,assertionsPassed:claims.filter(c=>c.passed).length,humanAuthorized:false};
  if (v.checkedAnswerSha256 !== createHash("sha256").update(result.answer).digest("hex"))
    reasons.push("Answer changed after verification.");
  if (!checks?.length || checks.some(c => !c.passed)) reasons.push("Missing or failed deterministic checks.");
  if (result.humanEscalations.length && !reasons.includes("Human decisions outstanding.")) reasons.push("Human decisions outstanding.");
  if (reasons.length) v.status = "pending_review";
}

export const holdTribunal = async (run: Run, tools: Tools): Promise<TribunalResult> => {
  const initialRoleSeed = tools.state?.roleSeed ?? run.roleSeed;
  const baseRoles =
    run.roles ??
    resolveRoles(run.seats, {
      preset: run.preset,
      assignments: run.assignments,
      pinRoles: run.pinRoles,
      force: true,
      roleSeed: initialRoleSeed,
    })!;
  const runner = createSessionRunner(run, tools, baseRoles);
  const roles = runner.roles!;

  const alerts: RigorAlert[] = [];
  const perSeat: Record<string, SeatRigorTelemetry> = Object.fromEntries(
    [...runner.allSeatsById.keys()].map((id) => [id, emptyTelemetry()]),
  );
  const taskPath = join(run.dir, "dossier", "case.md");
  const quantitative = isQuantitativeTask(run.preset, existsSync(taskPath) ? readFileSync(taskPath, "utf8") : "");
  const hasHarnessProbe = Boolean(run.stageDir && tools.telemetry);
  const preArbiterTraceClaims: TraceClaim[] = [];

  // Phase 0 (Optional): Sharded Swarm Pre-Scan (`--shard`) on multi-section/large dossiers
  let swarmSummary: SwarmPreScanSummary | undefined;
  let swarmMapPaper: string | undefined;
  if (run.shard === true) {
    const swarmOut = await runSwarmPreScan(run, runner, tools);
    if (swarmOut) {
      swarmMapPaper = swarmOut.paperPath;
      swarmSummary = swarmOut.summary;
    }
  }

  // Phase 1: Blind Independent Discovery (up to 12 issues; allows 0 if verificationPerformed is non-empty)
  const discovered = await runner.runRound<DiscoveryFiling>({
    name: "1-discover",
    question: (seat) => ({
      brief: briefs.tribunalDiscover(run, roles[seat.id], swarmMapPaper),
      schema: DISCOVERY_SCHEMA,
    }),
    flaw: ({ contextId, executiveStance, verificationPerformed, issues }) =>
      contextId.trim() !== run.contextId
        ? "it does not give the context ID in INDEX.md, so the shared files were not read."
        : executiveStance.trim() === ""
          ? "executiveStance is empty."
          : issues.length === 0 && verificationPerformed.trim() === ""
            ? "issues is empty and verificationPerformed is blank; document what you verified."
            : null,
    allowFailover: true,
    minQuorumReason: "cross-examine each other",
    onBackupAssigned: (backup) => {
      if (!perSeat[backup.id]) perSeat[backup.id] = emptyTelemetry();
    },
  });

  // Shuffled anonymous Advocate aliases seeded by private aliasSeed (from steps/state.json)
  const active = runner.activeSeats();
  const circle = shuffle(active.map((s) => s.id), runner.state.aliasSeed);
  const aliasLetters = ["Advocate A", "Advocate B", "Advocate C", "Advocate D", "Advocate E"];
  const aliases: Record<string, string> = Object.fromEntries(circle.map((id, idx) => [id, aliasLetters[idx]]));

  // Compile each dossier file separately for non-destructive single-file quote matching
  const dossierFiles = compileDossierFiles(join(run.dir, "dossier"));
  const issues: TribunalIssue[] = [];
  let issueNum = 1;

  for (const seatId of circle) {
    const filing = discovered[seatId];
    alerts.push(...lintDiscovery(seatId, filing));
    preArbiterTraceClaims.push({
      round: "1-discover",
      step: `1-discover-${seatId}`,
      seat: seatId,
      text: filing.verificationPerformed,
      requireScriptIfQuantitative: true,
    });
    for (const raw of filing.issues) {
      const issueId = `ISS-${String(issueNum++).padStart(2, "0")}`;
      const match = findQuote(dossierFiles, raw.quote);
      issues.push({
        issueId,
        originRound: 1,
        authorSeat: seatId,
        authorAlias: aliases[seatId],
        title: raw.title.trim(),
        severity: raw.severity,
        anchor: raw.anchor.trim(),
        quote: raw.quote.trim(),
        quoteVerified: raw.quote.trim() === "" ? true : match.kind === "exact",
        quoteMatch: match,
        claim: raw.claim.trim(),
        evidence: raw.evidence.trim(),
        initialRemedy: raw.remedy.trim(),
        currentRemedy: raw.remedy.trim(),
        remedyEditedInR3: false,
        minorityProof: false,
        initialConfidence: raw.confidence,
        currentConfidence: raw.confidence,
        falsificationTest: raw.falsificationTest.trim(),
        crossExaminations: [],
        boardVotes: [],
        peerCounts: { verify: 0, strengthen: 0, challenge: 0, support: 0, amend: 0, oppose: 0, missing: 0 },
        status: "UNREVIEWED",
        supportScore: 0,
        disagreementScore: 0,
      });
    }
  }

  const issueMap = new Map(issues.map((i) => [i.issueId, i]));
  const dissents: TribunalResult["dissents"] = [];

  // Phase 2: Anonymized Grounded Cross-Examination (only if at least one issue was raised)
  if (issues.length > 0) {
    const peerOrder = Object.fromEntries(
      circle.map((id, at) => [id, [...circle.slice(at + 1), ...circle.slice(0, at)]]),
    );
    const scheduledR2 = runner.activeSeats().filter((seat) => {
      const peerIds = new Set(peerOrder[seat.id]);
      return issues.some((i) => peerIds.has(i.authorSeat));
    });

    const crossExams =
      scheduledR2.length === 0
        ? {}
        : await runner.runRound<CrossExamFiling>({
            name: "2-crossexam",
            scheduledSeats: scheduledR2,
            question: (seat) => {
              const peers = peerOrder[seat.id].map((peerId) => ({
                alias: aliases[peerId],
                filing: discovered[peerId],
                issues: issues.filter((i) => i.authorSeat === peerId),
              }));
              const peerIssueIds = peers.flatMap((p) => p.issues.map((i) => i.issueId));
              const file = tools.paper(`2-crossexam-${aliasSlug(aliases[seat.id])}`, formatCrossExamPaper(peers));
              return {
                brief: briefs.tribunalCrossExam(run, roles[seat.id], aliases[seat.id], file),
                schema: crossExamSchema(peerIssueIds),
              };
            },
            flaw: crossExamFlaw,
            minQuorumReason: "cross-examine each other",
          });

    let secondOrderNum = 1;
    for (const reviewerId of circle) {
      const cx = crossExams[reviewerId];
      if (!cx) continue;
      const { alerts: cxAlerts, counts } = lintCrossExam(reviewerId, cx);
      alerts.push(...cxAlerts);
      Object.assign(perSeat[reviewerId], counts);

      for (const [issueId, entry] of Object.entries(cx.reviews)) {
        const target = issueMap.get(issueId);
        if (!target || target.authorSeat === reviewerId) continue;
        target.crossExaminations.push({
          ...entry,
          remedySha256:createHash("sha256").update(target.initialRemedy).digest("hex"),
          reviewerSeat: reviewerId,
          reviewerAlias: aliases[reviewerId],
        });
      }

      for (const so of cx.secondOrderConflicts) {
        const issueId = `ISS-2${String(secondOrderNum++).padStart(2, "0")}`;
        const created: TribunalIssue = {
          issueId,
          originRound: 2,
          authorSeat: reviewerId,
          authorAlias: aliases[reviewerId],
          title: so.title.trim(),
          severity: so.severity,
          anchor: so.anchor.trim(),
          quote: "",
          quoteVerified: true,
          quoteMatch: { kind: "exact" },
          claim: so.claim.trim(),
          evidence: so.evidence.trim(),
          initialRemedy: so.remedy.trim(),
          currentRemedy: so.remedy.trim(),
          remedyEditedInR3: false,
          minorityProof: false,
          initialConfidence: so.confidence,
          currentConfidence: so.confidence,
          falsificationTest: "Cross-remedy interaction stress-test",
          triggeredBy: so.triggeredBy,
          crossExaminations: [],
          boardVotes: [],
          peerCounts: { verify: 0, strengthen: 0, challenge: 0, support: 0, amend: 0, oppose: 0, missing: 0 },
          status: "UNREVIEWED",
          supportScore: 0,
          disagreementScore: 0,
        };
        issues.push(created);
        issueMap.set(issueId, created);
      }

      for (const d of cx.dissents) {
        dissents.push({ ...d, seat: reviewerId, alias: aliases[reviewerId] });
      }
    }

    // Phase 3: Selective Evidence-Gated Rebuttal (contested own R1 issues + peer R2 conflicts only)
    const r3WorkBySeat = new Map<string, { own: TribunalIssue[]; secondOrder: TribunalIssue[] }>();
    const scheduledR3: Seat[] = [];
    for (const seat of runner.activeSeats()) {
      const own = issues.filter(
        (i) =>
          i.originRound === 1 &&
          i.authorSeat === seat.id &&
          i.crossExaminations.some((c) => c.stance === "challenge" || c.stance === "strengthen"),
      );
      const secondOrder = issues.filter((i) => i.originRound === 2 && i.authorSeat !== seat.id);
      r3WorkBySeat.set(seat.id, { own, secondOrder });
      if (own.length > 0 || secondOrder.length > 0) scheduledR3.push(seat);
    }

    const rebuttals =
      scheduledR3.length === 0
        ? {}
        : await runner.runRound<RebuttalFiling>({
            name: "3-rebut",
            scheduledSeats: scheduledR3,
            question: (seat) => {
              const { own, secondOrder } = r3WorkBySeat.get(seat.id)!;
              const file = tools.paper(
                `3-rebut-${aliasSlug(aliases[seat.id])}`,
                formatRebuttalPaper(own, secondOrder),
              );
              return {
                brief: briefs.tribunalRebut(run, roles[seat.id], aliases[seat.id], file),
                schema: rebuttalSchema(
                  own.map((i) => i.issueId),
                  secondOrder.map((i) => i.issueId),
                ),
              };
            },
            flaw: rebuttalFlaw,
            minQuorumReason: "rebut each other",
          });

    for (const seatId of circle) {
      const reb = rebuttals[seatId];
      if (!reb) continue;
      const own = r3WorkBySeat.get(seatId)?.own ?? [];
      const { alerts: rAlerts, accepted, rejected } = lintRebuttal(seatId, reb, own);
      alerts.push(...rAlerts);
      perSeat[seatId].acceptedCriticisms += accepted;
      perSeat[seatId].rejectedCriticisms += rejected;

      for (const [issueId, entry] of Object.entries(reb.rebuttals)) {
        const target = issueMap.get(issueId);
        if (!target || target.authorSeat !== seatId) continue;
        target.rebuttal = entry;
        target.currentConfidence = entry.finalConfidence;
        if (entry.positionDelta !== "conceded" && entry.finalRemedy.trim() !== "") {
          target.currentRemedy = entry.finalRemedy.trim();
        }
      }
      for (const [issueId, vote] of Object.entries(reb.votes)) {
        const target = issueMap.get(issueId);
        if (!target || target.authorSeat === seatId) continue;
        target.boardVotes.push({
          ...vote,
          remedySha256:createHash("sha256").update(target.initialRemedy).digest("hex"),
          voterSeat: seatId,
          voterAlias: aliases[seatId],
        });
      }
      for (const d of reb.dissents) {
        dissents.push({ ...d, seat: seatId, alias: aliases[seatId] });
      }
    }
  }

  alerts.push(...auditTribunalSabotage(circle, issues));
  alerts.push(
    ...auditVerificationTraces({
      steps: tools.telemetry?.snapshot().steps ?? [],
      claims: preArbiterTraceClaims,
      quantitative,
      hasHarnessProbe,
    }),
  );

  for (const alert of alerts) {
    if (perSeat[alert.seat]) perSeat[alert.seat].alerts++;
  }

  computeTribunalConsensus(issues, Math.max(0, run.seats.length - 1));

  // Phase 4: Decoupled Arbiter (isolated fresh thread, Proof-Over-Plurality rule, strict validation & failover)
  for(const issue of issues) issue.currentRemedySha256=createHash("sha256").update(issue.currentRemedy).digest("hex");
  const fallbackArbiter: Seat = {
    ...runner.activeSeats()[0],
    id: "arbiter",
    name: `${runner.activeSeats()[0].name} (Arbiter)`,
  };
  const primaryArbiter: Seat = run.arbiter ?? fallbackArbiter;
  const blackboardPaper = tools.paper(
    "4-blackboard",
    formatArbiterBlackboard(aliases, issues, dissents, perSeat),
  );
  const advocateAliases = Object.values(aliases).sort();
  const issueIds = issues.map((i) => i.issueId);
  const includeRubric = run.noRubric !== true;

  const { seat: effectiveArbiter, value: verdict } = await runner.runArbiter<ArbiterFiling>({
    primaryArbiter,
    brief: briefs.tribunalArbiter(run, blackboardPaper),
    schema: arbiterSchema(advocateAliases, issueIds, includeRubric),
    flaw: (v) => arbiterFlaw(v, run.contextId, issueIds),
  });

  for (const iss of issues) {
    if (verdict.adjudications[iss.issueId]) {
      iss.adjudication = verdict.adjudications[iss.issueId];
    }
  }

  // Phase 5: Post-Synthesis Verification (`5-verify`) & Targeted Repair (`6-repair`)
  let finalDeliverable = verdict.deliverableMarkdown.trim();
  const adoptedIds = new Set(
    issues
      .filter((i) => ["adopted", "adopted_as_modified"].includes(i.adjudication?.ruling ?? ""))
      .map((i) => i.issueId),
  );

  let verification: SynthesisVerification = {
    status: "skipped",
    reviewers: 0,
    approvals: 0,
    missingRulingsReported: [],
    fatalRegressionsReported: [],
  };

  if (run.noVerify !== true && runner.activeSeats().length > 0) {
    const draftPaper = tools.paper("5-draft", formatVerificationDraftPaper(issues, finalDeliverable));
    const verifySeats = runner.activeSeats();

    const failures: string[] = [];
    const verifyEntries = await Promise.all(
      verifySeats.map(async (seat) => {
        try {
          const v = await runner.get<SynthesisVerifyFiling>(
            `5-verify-${seat.id}`,
            seat,
            briefs.tribunalVerifySynthesis(run, aliases[seat.id], draftPaper),
            verifySynthesisSchema(adoptedIds.size),
            (val) => verifySynthesisFlaw(val, adoptedIds), null,
          );
          return { seatId: seat.id, alias: aliases[seat.id], filing: v };
        } catch (err) {
          failures.push(seat.id + " — " + (err as Error).message);
          runner.absent.push({ seat: seat.id, reason: (err as Error).message });
          return null;
        }
      }),
    );

    const validVerifications = verifyEntries.filter((x): x is NonNullable<typeof x> => x !== null);
    if (failures.length && (requireAll(run) || validVerifications.length < 2)) {
      throw new Error("Final verification incomplete. " + failures.join(" | "));
    }
    const verifyTraceAlerts = auditVerificationTraces({
      steps: tools.telemetry?.snapshot().steps ?? [],
      claims: validVerifications.map((v) => ({
        round: "5-verify",
        step: `5-verify-${v.seatId}`,
        seat: v.seatId,
        text: v.filing.checkedSummary,
        requireScriptIfQuantitative: true,
      })),
      quantitative,
      hasHarnessProbe,
    });
    for (const a of verifyTraceAlerts) {
      alerts.push(a);
      if (perSeat[a.seat]) perSeat[a.seat].alerts++;
    }
    const missingSet = new Set<string>();
    const fatalRegs: (SynthesisVerifyFiling["regressions"][number] & { fromAlias: string })[] = [];
    let approvals = 0;

    for (const { alias, filing } of validVerifications) {
      if (filing.verdict === "approved") approvals++;
      for (const id of filing.missingRulings) missingSet.add(id);
      for (const reg of filing.regressions) {
        if (reg.fatal) fatalRegs.push({ ...reg, fromAlias: alias });
      }
    }

    const missingRulingsReported = [...missingSet].sort();
    if (missingRulingsReported.length === 0 && fatalRegs.length === 0) {
      verification = {
        status: "panel_approved",
        reviewers: validVerifications.length,
        approvals,
        missingRulingsReported: [],
        fatalRegressionsReported: [],
      };
    } else {
      // Build numbered defect docket D1..Dk and ask effective Arbiter once in an isolated repair thread
      const defectItems: { id: string; summary: string; detail: string }[] = [];
      for (const missId of missingRulingsReported) {
        const iss = issueMap.get(missId);
        const did = `D${defectItems.length + 1}`;
        defectItems.push({
          id: did,
          summary: `Missing/contradicted adopted ruling ${missId}`,
          detail: `## ${did} — Adopted ruling ${missId} omitted or contradicted\n- Anchor: ${inlineClean(iss?.anchor ?? "")}\n- Required action:\n${quoted(iss?.adjudication?.finalAction ?? "")}`,
        });
      }
      for (const reg of fatalRegs) {
        const did = `D${defectItems.length + 1}`;
        defectItems.push({
          id: did,
          summary: `Fatal regression at ${inlineClean(reg.anchor, 60)}: ${inlineClean(reg.defect, 100)}`,
          detail: `## ${did} — Fatal synthesis regression (${reg.fromAlias})\n- Anchor: ${inlineClean(reg.anchor)}\n- Defect:\n${quoted(reg.defect)}\n- Proposed fix:\n${quoted(reg.fix)}`,
        });
      }

      const defectsPaper = tools.paper(
        "6-defects",
        `# Post-Synthesis Defects Requiring Repair\n\n${defectItems.map((d) => d.detail).join("\n\n")}\n\n# Earlier Deliverable Draft\n\n${fencedDeliverable(finalDeliverable)}\n`,
      );
      const defectIds = defectItems.map((d) => d.id);

      try {
        const repaired = await runner.get<SynthesisRepairFiling>(
          "6-repair",
          effectiveArbiter,
          briefs.tribunalRepairSynthesis(run, defectsPaper),
          repairSynthesisSchema(defectIds),
          (val) => repairSynthesisFlaw(val, defectIds),
          null,
        );
        const before = finalDeliverable;
        finalDeliverable = repaired.deliverableMarkdown.trim();
        verification = {
          status: "pending_review",
          reviewers: validVerifications.length,
          approvals,
          missingRulingsReported,
          fatalRegressionsReported: fatalRegs,
          resolutions: defectItems.map((d) => ({
            id: d.id,
            summary: d.summary,
            action: repaired.resolutions[d.id].action,
            explanation: repaired.resolutions[d.id].explanation,
          })),
        };
        const reasons: string[] = [];
        if (before.replace(/\s+/g, "") === finalDeliverable.replace(/\s+/g, ""))
          reasons.push("No substantive change to the rejected draft.");
        if (defectIds.some(id => repaired.resolutions[id].action !== "fixed"))
          reasons.push("The arbiter disputed a required correction.");
        if (!reasons.length) {
          // One bounded recheck, in fresh reviewer threads. Require explicit evidence for every fix.
          const revised = tools.paper("7-final", formatVerificationDraftPaper(issues, finalDeliverable) +
            "\n# Defects to check independently\n" + defectItems.map(d => d.detail).join("\n\n"));
          const schema = object({
            ...verifySynthesisSchema(adoptedIds.size).properties as Record<string, Schema>,
            fixes: each(defectIds, object({ verdict: oneOf("resolved", "unresolved"), quote: TEXT, rationale: TEXT })),
          });
          type Recheck = SynthesisVerifyFiling & { fixes: Record<string, { verdict: string; quote: string; rationale: string }> };
          const checks = await Promise.allSettled(verifySeats.map(seat => runner.get<Recheck>(
            `7-recheck-${seat.id}`, seat,
            briefs.tribunalVerifySynthesis(run, aliases[seat.id], revised) +
            "\nRecheck the exact final draft. For every D-number, supply fixes.verdict, an exact quote from the new draft proving resolution and a rationale. If unproven, report unresolved. Check for new regressions.",
            schema, v => verifySynthesisFlaw(v, adoptedIds), null)));
          const failures = checks.flatMap((v, i) => v.status === "rejected" ? [verifySeats[i].id + " — " + String(v.reason)] : []);
          if (failures.length && requireAll(run)) throw new Error("Final recheck incomplete. " + failures.join(" | "));
          let approvals = 0;
          for (const v of checks) {
            if (v.status === "rejected") continue;
            const unresolved = defectIds.filter(id => {
              const fix = v.value.fixes?.[id];
              return fix?.verdict !== "resolved" || !fix.quote.trim() || !fix.rationale.trim() || !finalDeliverable.includes(fix.quote.trim());
            });
            if (v.value.verdict === "approved" && !unresolved.length) approvals++;
            else reasons.push("Final review failed. " + [...unresolved, v.value.checkedSummary].join(" "));
          }
          if (failures.length || approvals !== verifySeats.length || approvals < 2)
            reasons.push("Final approval missing from at least one reviewer.");
          verification.finalReview = { reviewers: checks.length - failures.length, approvals, unresolved: [...reasons] };
          if (!reasons.length) verification.status = "panel_repaired";
        }
        verification.reasons = reasons;
      } catch (err) {
        if (requireAll(run)) throw err;
        runner.absent.push({ seat: effectiveArbiter.id, reason: (err as Error).message });
        verification = {
          status: "incomplete",
          reviewers: validVerifications.length,
          approvals,
          missingRulingsReported,
          fatalRegressionsReported: fatalRegs,
        };
      }
    }
  }

  verification.checkedAnswerSha256 = createHash("sha256").update(finalDeliverable).digest("hex");
  const reasons = verification.reasons ??= [];
  if (verification.status === "panel_approved" && verification.approvals !== verification.reviewers)
    reasons.push("Every final reviewer must explicitly approve.");
  if (alerts.some(a=>a.code==="UNVERIFIED_ARITHMETIC")) reasons.push("Unresolved calculation evidence.");
  if (verification.reviewers !== run.seats.length || verification.reviewers < 2)
    reasons.push("Missing final review coverage.");
  if (run.stageDir && (quantitative || run.routing?.risk==="high" || run.routing?.responsibility==="high"))
    reasons.push("Consequential or quantitative draft requires independent claim checks and human authorization.");
  if (run.routing?.allocation?.policy === "strict" && dissents.length)
    reasons.push("Unresolved specialist dissent requires human review.");
  if (run.routing?.allocation?.separateArbiter === false && (run.routing.risk === "high" || run.routing.responsibility === "high"))
    reasons.push("High-stakes draft with overlapping or unknown arbiter family requires human review.");
  if (verdict.humanEscalations.length) reasons.push("Human decisions outstanding.");
  if (reasons.length) verification.status = "pending_review";

  const aliasToSeat = Object.fromEntries(Object.entries(aliases).map(([s, a]) => [a, s]));
  const rubricScores =
    includeRubric && verdict.rubricScores
      ? advocateAliases
          .filter((alias) => verdict.rubricScores?.[alias] !== undefined)
          .map((alias) => {
            const score = verdict.rubricScores![alias];
            const average = Number(
              (
                (score.epistemicIndependence +
                  score.falsificationRigor +
                  score.evidenceGrounding +
                  score.logicalCoherence) /
                4
              ).toFixed(2),
            );
            return { seat: aliasToSeat[alias], alias, average, score };
          })
      : [];

  const adoptedIssues = issues.filter((i) =>
    ["adopted", "adopted_as_modified"].includes(i.adjudication?.ruling ?? ""),
  ).length;
  const escalatedIssues = issues.filter((i) => i.adjudication?.ruling === "escalate_to_human").length;
  const escalationCards = verdict.humanEscalations.length;
  const rejectedIssues = issues.filter((i) => i.adjudication?.ruling === "rejected").length;
  const concededIssues = issues.filter((i) => i.rebuttal?.positionDelta === "conceded").length;
  const contestedCount = issues.filter(i=>i.status !== "CONCEDED_WITHDRAWN" &&
    (i.status === "CONTESTED_DEADLOCK" || i.crossExaminations.some(c=>c.stance==="challenge") ||
      i.boardVotes.some(v=>v.vote==="oppose"))).length;
  const activeCount = issues.filter((i) => i.status !== "CONCEDED_WITHDRAWN").length;

  return {
    mode: "tribunal",
    title: run.title,
    preset: run.preset,
    perspective: run.perspective,
    answer: finalDeliverable,
    executiveVerdict: verdict.executiveVerdict,
    overallConfidence: verdict.overallConfidence,
    contextId: run.contextId,
    names: Object.fromEntries([...runner.allSeatsById.entries()].map(([id, s]) => [id, s.name])),
    aliases,
    roles,
    arbiter: { id: effectiveArbiter.id, name: effectiveArbiter.name },
    rubricScores,
    issues,
    humanEscalations: verdict.humanEscalations,
    dissents,
    ...(swarmSummary ? { swarm: swarmSummary } : {}),
    verification,
    metrics: {
      totalIssues: issues.length,
      adoptedIssues,
      escalatedIssues,
      escalationCards,
      rejectedIssues,
      concededIssues,
      rejectedOrConcededIssues: rejectedIssues,
      disagreementRate: activeCount > 0 ? Number((contestedCount / activeCount).toFixed(2)) : 0,
      meanConfidence:
        issues.length > 0
          ? Math.round(issues.reduce((sum, i) => sum + i.currentConfidence, 0) / issues.length)
          : 0,
    },
    rigor: { alerts, perSeat },
    absent: runner.absent,
    ...(runner.replaced.length > 0 ? { replaced: runner.replaced } : {}),
  };
};
