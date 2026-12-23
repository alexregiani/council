// Adversarial Blackboard Tribunal Engine — built on Council's consolidated validate-before-save runner.
//
// 1. discover   each AI works blind under an orthogonal specialist lens, producing grounded issues
// 2. crossexam  anonymized grounded cross-examination + second-order conflict hunt + R2 dissents
// 3. rebut      selective Phase 3 for contested own issues and Round-2 second-order conflicts (ISS-208 Option A)
// 4. arbiter    decoupled judge validates contextId & escalation partition, grades rubric, synthesizes deliverable
import { join } from "node:path";
import * as briefs from "./briefs.ts";
import { compileDossierFiles } from "./intake.ts";
import { resolveRoles } from "./presets.ts";
import {
  computeTribunalConsensus,
  crossExamFlaw,
  emptyTelemetry,
  lintCrossExam,
  lintDiscovery,
  lintRebuttal,
  rebuttalFlaw,
} from "./rigor.ts";
import { createSessionRunner, type Tools } from "./runner.ts";
import { each, list, object, oneOf, PCT, RUBRIC5, TEXT } from "./schema.ts";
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
  TribunalIssue,
  TribunalResult,
} from "./types.ts";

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
    6,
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

/**
 * Anonymized Blackboard sent to the Decoupled Arbiter:
 *  - Strips provider names, model names, specialist role titles, and heuristic validator alerts
 *  - Spotlights every panelist field with `> ` blockquoting (`quoted()`) to prevent section forgery
 *  - Preserves ALL issues (including conceded ones!) so premature capitulation can never erase peer-verified bugs
 */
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
              iss.status === "CONCEDED_DESPITE_PEER_SUPPORT" ? "FLAG: CONCEDED_DESPITE_PEER_SUPPORT" : null,
              iss.status === "UNREVIEWED" ? "FLAG: UNREVIEWED" : null,
              iss.status === "REFINED_UNREVIEWED" ? "FLAG: REFINED_UNREVIEWED" : null,
              isZeroSupportConceded ? "FLAG: CONCEDED_ZERO_PEER_SUPPORT" : null,
            ].filter(Boolean);

            if (isZeroSupportConceded) {
              return [
                `## ${iss.issueId} [${iss.severity}] — ${inlineClean(iss.title)} *(Conceded, 0 peer support)*`,
                `- Raised by: ${iss.authorAlias} | Anchor: ${inlineClean(iss.anchor)} | ${formatPeerCounts(iss)}`,
                `- Quote: ${formatQuoteStatus(iss.quote, iss.quoteMatch)}`,
                `- Claim:\n${quoted(iss.claim)}`,
                reb,
              ].join("\n");
            }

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

export const holdTribunal = async (run: Run, tools: Tools): Promise<TribunalResult> => {
  const initialRoleSeed = tools.state?.roleSeed ?? run.roleSeed;
  const baseRoles =
    run.roles ?? resolveRoles(run.seats, { preset: run.preset, force: true, roleSeed: initialRoleSeed })!;
  const runner = createSessionRunner(run, tools, baseRoles);
  const roles = runner.roles!;

  const alerts: RigorAlert[] = [];
  const perSeat: Record<string, SeatRigorTelemetry> = Object.fromEntries(
    [...runner.allSeatsById.keys()].map((id) => [id, emptyTelemetry()]),
  );

  // Phase 1: Blind Independent Discovery (allows 0 issues if verificationPerformed is non-empty)
  const discovered = await runner.runRound<DiscoveryFiling>({
    name: "1-discover",
    question: (seat) => ({ brief: briefs.tribunalDiscover(run, roles[seat.id]), schema: DISCOVERY_SCHEMA }),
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

    // Phase 3: Selective Evidence-Gated Rebuttal (ISS-208 Option A: own contested R1 issues + peer R2 conflicts only)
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
          voterSeat: seatId,
          voterAlias: aliases[seatId],
        });
      }
      for (const d of reb.dissents) {
        dissents.push({ ...d, seat: seatId, alias: aliases[seatId] });
      }
    }
  }

  for (const alert of alerts) {
    if (perSeat[alert.seat]) perSeat[alert.seat].alerts++;
  }

  computeTribunalConsensus(issues, Math.max(0, runner.activeSeats().length - 1));

  // Phase 4: Decoupled Arbiter (isolated fresh thread, strict validation, retry, and --failover)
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

  // Ruling-based KPI metrics (no masking or double-counting)
  const adoptedIssues = issues.filter((i) =>
    ["adopted", "adopted_as_modified"].includes(i.adjudication?.ruling ?? ""),
  ).length;
  const escalatedIssues = issues.filter((i) => i.adjudication?.ruling === "escalate_to_human").length;
  const escalationCards = verdict.humanEscalations.length;
  const rejectedIssues = issues.filter((i) => i.adjudication?.ruling === "rejected").length;
  const concededIssues = issues.filter((i) => i.rebuttal?.positionDelta === "conceded").length;
  const contestedCount = issues.filter((i) => i.status === "CONTESTED_DEADLOCK").length;
  const activeCount = issues.filter((i) => i.status !== "CONCEDED_WITHDRAWN").length;

  return {
    mode: "tribunal",
    title: run.title,
    preset: run.preset,
    perspective: run.perspective,
    answer: verdict.deliverableMarkdown,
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
