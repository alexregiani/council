// Adversarial Blackboard Tribunal Engine — built directly on Council's autonomous T3 runner.
//
// 1. discover   each AI works blind under an orthogonal specialist lens, producing grounded issues
// 2. crossexam  anonymized forced-falsification attack + second-order conflict hunt
// 3. rebut      evidence-gated concession / refinement + contested issue voting + minority dissents
// 4. arbiter    decoupled judge scores the 4-axis rubric, escalates value calls, synthesizes final deliverable
import { join } from "node:path";
import * as briefs from "./briefs.ts";
import type { Tools } from "./council.ts";
import { readDossierCorpus } from "./intake.ts";
import { resolveRoles } from "./presets.ts";
import {
  computeTribunalConsensus,
  crossExamFlaw,
  emptyTelemetry,
  lintCrossExam,
  lintDiscovery,
  lintRebuttal,
} from "./rigor.ts";
import type { Schema } from "./t3.ts";
import { level, says, shuffle } from "./text.ts";
import type {
  ArbiterFiling,
  CrossExamFiling,
  DiscoveryFiling,
  RebuttalFiling,
  RigorAlert,
  RoleSpec,
  Run,
  Seat,
  SeatRigorTelemetry,
  TribunalIssue,
  TribunalResult,
} from "./types.ts";

const TEXT: Schema = { type: "string" };
const PCT: Schema = { type: "integer", minimum: 0, maximum: 100 };
const RUBRIC5: Schema = { type: "integer", minimum: 1, maximum: 5 };
const oneOf = (...words: string[]): Schema => ({ type: "string", enum: words });
const list = (items: Schema, most: number): Schema => ({ type: "array", items, maxItems: most });
const object = (properties: Record<string, Schema>): Schema => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const each = (keys: string[], entry: Schema): Schema => object(Object.fromEntries(keys.map((k) => [k, entry])));

const DISCOVERY_SCHEMA = object({
  contextId: TEXT,
  executiveStance: TEXT,
  verificationPerformed: TEXT,
  overallConfidence: PCT,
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

const crossExamSchema = (peerIssueIds: string[]): Schema =>
  object({
    crossExamSummary: TEXT,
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
  });

const rebuttalSchema = (ownIds: string[], contestedIds: string[]): Schema =>
  object({
    closingStatement: TEXT,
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
      contestedIds,
      object({
        vote: oneOf("support", "amend", "oppose"),
        rationale: TEXT,
        preferredRemedy: TEXT,
        confidence: PCT,
      }),
    ),
    dissents: list(object({ issueId: TEXT, principle: TEXT, riskIfIgnored: TEXT }), 3),
  });

const arbiterSchema = (advocateAliases: string[], issueIds: string[]): Schema =>
  object({
    executiveVerdict: TEXT,
    overallConfidence: PCT,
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
        issueId: TEXT,
        question: TEXT,
        optionA: TEXT,
        optionB: TEXT,
        arbiterRecommendation: TEXT,
      }),
      5,
    ),
    deliverableMarkdown: TEXT,
  });

const fenced = (alias: string, body: string): string =>
  `<filing from="${alias}">\n\n${level(body).replaceAll("</filing", "< /filing")}\n\n</filing>`;

const formatCrossExamPaper = (
  peers: { alias: string; filing: DiscoveryFiling; issues: TribunalIssue[] }[],
): string =>
  peers
    .map(({ alias, filing, issues }) => {
      const blocks = issues.map((iss) =>
        [
          `### ${iss.issueId} [${iss.severity}] — ${iss.title} (Confidence: ${iss.initialConfidence}%)`,
          `- Anchor: ${iss.anchor}`,
          iss.quote
            ? `- Quote: "${iss.quote}"${iss.quoteVerified ? "" : " (Quote not found verbatim in dossier.)"}`
            : "- Quote: (Omission claim)",
          `- Claim: ${iss.claim}`,
          `- Evidence: ${iss.evidence}`,
          `- Proposed remedy: ${iss.initialRemedy}`,
          `- Author's falsification test: ${iss.falsificationTest}`,
        ].join("\n"),
      );
      return `# ${alias}\n\n${fenced(alias, `Stance: ${filing.executiveStance}\n\nVerification: ${filing.verificationPerformed}\n\n${blocks.join("\n\n")}`)}`;
    })
    .join("\n\n---\n\n") + "\n";

const formatRebuttalPaper = (ownIssues: TribunalIssue[], contestedIssues: TribunalIssue[]): string => {
  const ownMd =
    ownIssues.length === 0
      ? "You raised no Round 1 issues."
      : ownIssues
          .map((iss) => {
            const reviews =
              iss.crossExaminations.length === 0
                ? "- No peer critiques recorded."
                : iss.crossExaminations
                    .map(
                      (c) =>
                        `- ${c.reviewerAlias} [${c.stance.toUpperCase()}, ${c.confidence}%]: ${c.rationale}\n  Evidence: ${c.counterEvidence}${c.counterRemedy ? `\n  Counter-remedy: ${c.counterRemedy}` : ""}`,
                    )
                    .join("\n");
            return `## ${iss.issueId} [${iss.severity}] — ${iss.title} (Your R1 confidence: ${iss.initialConfidence}%)\nAnchor: ${iss.anchor}\nYour claim: ${iss.claim}\nYour remedy: ${iss.initialRemedy}\n\nPeer cross-examinations:\n${reviews}`;
          })
          .join("\n\n");

  const contestedMd =
    contestedIssues.length === 0
      ? "No contested peer or second-order issues require voting."
      : contestedIssues
          .map((iss) => {
            const debate = iss.crossExaminations
              .map((c) => `- ${c.reviewerAlias} [${c.stance.toUpperCase()}]: ${c.rationale}`)
              .join("\n");
            return `## ${iss.issueId} [${iss.severity}] (${iss.authorAlias}${iss.originRound === 2 ? ", Second-Order Conflict" : ""}) — ${iss.title}\nAnchor: ${iss.anchor}\nClaim: ${iss.claim}\nProposed remedy: ${iss.currentRemedy}${debate ? `\n\nCross-examination:\n${debate}` : ""}`;
          })
          .join("\n\n");

  return `# Part A: Your Issues & Incoming Peer Critiques\n\n${ownMd}\n\n---\n\n# Part B: Contested Peer & Second-Order Issues\n\n${contestedMd}\n`;
};

const formatArbiterBlackboard = (
  aliases: Record<string, string>,
  roles: Record<string, RoleSpec>,
  issues: TribunalIssue[],
  dissents: { alias: string; issueId: string; principle: string; riskIfIgnored: string }[],
  alerts: RigorAlert[],
  perSeat: Record<string, SeatRigorTelemetry>,
): string => {
  const seatSummary = Object.entries(aliases)
    .sort(([, a], [, b]) => a.localeCompare(b))
    .map(([seatId, alias]) => {
      const t = perSeat[seatId] ?? emptyTelemetry();
      const seatAlerts = alerts.filter((a) => a.seat === seatId);
      return `- **${alias}** (${roles[seatId]?.title ?? "Panelist"}): ${t.challengesIssued} challenges, ${t.strengthensIssued} strengthens, ${t.verificationsIssued} verifications; R3 accepted/refined ${t.acceptedCriticisms}, maintained ${t.rejectedCriticisms}. Validator alerts: ${seatAlerts.length === 0 ? "None" : seatAlerts.map((a) => `[${a.code}] ${a.message}`).join("; ")}`;
    })
    .join("\n");

  const issuesMd = issues
    .map((iss) => {
      const cx = iss.crossExaminations
        .map(
          (c) =>
            `  - ${c.reviewerAlias} [${c.stance.toUpperCase()}, ${c.confidence}%]: ${c.rationale} (Proof: ${c.counterEvidence})${c.counterRemedy ? ` -> Counter-remedy: ${c.counterRemedy}` : ""}`,
        )
        .join("\n");
      const reb = iss.rebuttal
        ? `- R3 Rebuttal [${iss.rebuttal.positionDelta.toUpperCase()}, ${iss.rebuttal.finalConfidence}%]: ${iss.rebuttal.rebuttalArgument} (Decisive proof: ${iss.rebuttal.decisiveEvidence})`
        : "- R3 Rebuttal: None";
      const votes = iss.boardVotes
        .map((v) => `  - ${v.voterAlias} [${v.vote.toUpperCase()}, ${v.confidence}%]: ${v.rationale}`)
        .join("\n");
      return [
        `## ${iss.issueId} [${iss.severity}] — ${iss.title}`,
        `- Raised by: ${iss.authorAlias} (Round ${iss.originRound}) | Status: ${iss.status}`,
        `- Anchor: ${iss.anchor}${iss.quote ? ` | Quote verified: ${iss.quoteVerified ? "yes" : "no"}` : ""}`,
        `- Confidence: ${iss.initialConfidence}% -> ${iss.currentConfidence}% | ReConcile support: ${Math.round(iss.supportScore * 100)}% | Disagreement entropy: ${Math.round(iss.disagreementScore * 100)}%`,
        `- Claim: ${iss.claim}`,
        `- Evidence: ${iss.evidence}`,
        `- Current remedy: ${iss.currentRemedy}`,
        cx ? `- R2 Cross-examinations:\n${cx}` : null,
        reb,
        votes ? `- R3 Contested votes:\n${votes}` : null,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");

  const dissentMd =
    dissents.length === 0
      ? ""
      : `\n\n# Registered Non-Negotiable Dissents\n\n${dissents
          .map((d) => `- **${d.alias}** on ${d.issueId}: ${d.principle} (Risk if ignored: ${d.riskIfIgnored})`)
          .join("\n")}`;

  return `# Anonymized Anti-Sycophancy Telemetry\n\n${seatSummary}\n\n# Shared Blackboard Issue Ledger\n\n${issuesMd}${dissentMd}\n`;
};

export const holdTribunal = async (run: Run, { ask, drop, paper }: Tools): Promise<TribunalResult> => {
  const absent: TribunalResult["absent"] = [];
  const replaced: NonNullable<TribunalResult["replaced"]> = [];
  const threads: Record<string, string> = {};

  let seats = [...run.seats];
  const allSeatsById = new Map<string, Seat>(run.seats.map((s) => [s.id, s]));
  const baseRoles = run.roles ?? resolveRoles(run.seats, { preset: run.preset, force: true })!;
  const roles: Record<string, RoleSpec> = { ...baseRoles };
  const fallbackQueue = run.failover && run.fallbacks ? [...run.fallbacks] : [];

  const alerts: RigorAlert[] = [];
  const perSeat: Record<string, SeatRigorTelemetry> = Object.fromEntries(
    run.seats.map((s) => [s.id, emptyTelemetry()]),
  );

  const get = async <A>(
    step: string,
    seat: Seat,
    brief: string,
    schema: Schema,
    flaw: (value: A) => string | null = () => null,
  ): Promise<A> => {
    const first = await ask<A>(step, seat, brief, schema, threads[seat.id]);
    threads[seat.id] = first.thread;
    const problem = flaw(first.value);
    if (problem === null) return first.value;
    const second = await ask<A>(`${step}-again`, seat, briefs.again(problem), schema, first.thread);
    const still = flaw(second.value);
    if (still !== null) throw new Error(still);
    return second.value;
  };

  const round = async <A>(
    name: string,
    question: (seat: Seat) => { brief: string; schema: Schema },
    flaw: (value: A) => string | null,
    allowFailover = false,
  ): Promise<Record<string, A>> => {
    const given: Record<string, A> = {};
    const gone: TribunalResult["absent"] = [];
    const added: Seat[] = [];

    await Promise.all(
      seats.map(async (seat) => {
        try {
          const { brief, schema } = question(seat);
          given[seat.id] = await get(`${name}-${seat.id}`, seat, brief, schema, flaw);
        } catch (error) {
          const reason = (error as Error).message;
          gone.push({ seat: seat.id, reason });
          if (allowFailover && fallbackQueue.length > 0) {
            const backup = fallbackQueue.shift()!;
            if (!allSeatsById.has(backup.id)) {
              allSeatsById.set(backup.id, backup);
              roles[backup.id] = roles[seat.id];
              perSeat[backup.id] = emptyTelemetry();
              try {
                const { brief, schema } = question(backup);
                given[backup.id] = await get(`${name}-${backup.id}`, backup, brief, schema, flaw);
                added.push(backup);
                replaced.push({ originalSeat: seat.id, reason, replacementSeat: backup.id });
              } catch (backupError) {
                gone.push({ seat: backup.id, reason: (backupError as Error).message });
              }
            }
          }
        }
      }),
    );

    absent.push(...gone);
    seats = [...seats.filter(({ id }) => id in given), ...added];
    if (seats.length < 2) {
      const reasons = absent.map(({ seat, reason }) => `${allSeatsById.get(seat)?.name ?? seat}: ${reason}`);
      throw new Error(`It takes two AIs to cross-examine each other, and ${seats.length} is left. ${reasons.join(" ")}`);
    }
    for (const { seat, reason } of gone) drop(`${name}-${seat}`, reason);
    return Object.fromEntries(seats.map(({ id }) => [id, given[id]]));
  };

  // Phase 1: Blind Independent Discovery
  const discovered = await round<DiscoveryFiling>(
    "1-discover",
    (seat) => ({ brief: briefs.tribunalDiscover(run, roles[seat.id]), schema: DISCOVERY_SCHEMA }),
    ({ contextId, executiveStance, issues }) =>
      contextId.trim() !== run.contextId
        ? "it does not give the context ID in INDEX.md, so the shared files were not read."
        : executiveStance.trim() === ""
          ? "executiveStance is empty."
          : issues.length === 0
            ? "no issues were filed in blind discovery."
            : null,
    true,
  );

  // Shuffled anonymous Advocate aliases (deterministic per run.id so resume matches)
  const circle = shuffle(seats.map((s) => s.id), run.id);
  const aliasLetters = ["Advocate A", "Advocate B", "Advocate C", "Advocate D", "Advocate E"];
  const aliases: Record<string, string> = Object.fromEntries(circle.map((id, idx) => [id, aliasLetters[idx]]));

  // Verify quotes against dossier corpus and compile canonical Issue Ledger
  const corpus = readDossierCorpus(join(run.dir, "dossier"));
  const issues: TribunalIssue[] = [];
  let issueNum = 1;

  for (const seatId of circle) {
    const filing = discovered[seatId];
    alerts.push(...lintDiscovery(seatId, filing));
    for (const raw of filing.issues) {
      const issueId = `ISS-${String(issueNum++).padStart(2, "0")}`;
      issues.push({
        issueId,
        originRound: 1,
        authorSeat: seatId,
        authorAlias: aliases[seatId],
        title: raw.title.trim(),
        severity: raw.severity,
        anchor: raw.anchor.trim(),
        quote: raw.quote.trim(),
        quoteVerified: raw.quote.trim() === "" ? true : says(corpus, raw.quote),
        claim: raw.claim.trim(),
        evidence: raw.evidence.trim(),
        initialRemedy: raw.remedy.trim(),
        currentRemedy: raw.remedy.trim(),
        initialConfidence: raw.confidence,
        currentConfidence: raw.confidence,
        falsificationTest: raw.falsificationTest.trim(),
        crossExaminations: [],
        boardVotes: [],
        status: "CONTESTED_DEADLOCK",
        supportScore: raw.confidence / 100,
        disagreementScore: 0,
      });
    }
  }

  // Phase 2: Anonymized Forced-Falsification Cross-Examination (circular peer reading order)
  const peerOrder = Object.fromEntries(
    circle.map((id, at) => [id, [...circle.slice(at + 1), ...circle.slice(0, at)]]),
  );

  const crossExams = await round<CrossExamFiling>(
    "2-crossexam",
    (seat) => {
      const peers = peerOrder[seat.id].map((peerId) => ({
        alias: aliases[peerId],
        filing: discovered[peerId],
        issues: issues.filter((i) => i.authorSeat === peerId),
      }));
      const peerIssueIds = peers.flatMap((p) => p.issues.map((i) => i.issueId));
      const file = paper(`2-crossexam-for-${seat.id}`, formatCrossExamPaper(peers));
      return {
        brief: briefs.tribunalCrossExam(run, roles[seat.id], aliases[seat.id], file),
        schema: crossExamSchema(peerIssueIds),
      };
    },
    crossExamFlaw,
  );

  // Attach cross-examinations and register second-order conflicts
  const issueMap = new Map(issues.map((i) => [i.issueId, i]));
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
        claim: so.claim.trim(),
        evidence: so.evidence.trim(),
        initialRemedy: so.remedy.trim(),
        currentRemedy: so.remedy.trim(),
        initialConfidence: so.confidence,
        currentConfidence: so.confidence,
        falsificationTest: "Cross-remedy interaction stress-test",
        triggeredBy: so.triggeredBy,
        crossExaminations: [],
        boardVotes: [],
        status: "CONTESTED_DEADLOCK",
        supportScore: so.confidence / 100,
        disagreementScore: 0.5,
      };
      issues.push(created);
      issueMap.set(issueId, created);
    }
  }

  // Phase 3: Evidence-Gated Rebuttal & Contested Issue Voting
  const rebuttals = await round<RebuttalFiling>(
    "3-rebut",
    (seat) => {
      const own = issues.filter((i) => i.originRound === 1 && i.authorSeat === seat.id);
      const contested = issues.filter(
        (i) =>
          i.authorSeat !== seat.id &&
          (i.originRound === 2 ||
            i.crossExaminations.some((c) => c.stance === "challenge" || c.stance === "strengthen")),
      );
      const file = paper(`3-rebut-for-${seat.id}`, formatRebuttalPaper(own, contested));
      return {
        brief: briefs.tribunalRebut(run, roles[seat.id], aliases[seat.id], file),
        schema: rebuttalSchema(
          own.map((i) => i.issueId),
          contested.map((i) => i.issueId),
        ),
      };
    },
    ({ closingStatement }) => (closingStatement.trim() === "" ? "closingStatement is empty." : null),
  );

  const dissents: TribunalResult["dissents"] = [];
  for (const seatId of circle) {
    const reb = rebuttals[seatId];
    if (!reb) continue;
    const own = issues.filter((i) => i.originRound === 1 && i.authorSeat === seatId);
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

  for (const alert of alerts) {
    if (perSeat[alert.seat]) perSeat[alert.seat].alerts++;
  }

  computeTribunalConsensus(issues);

  // Phase 4: Decoupled Arbiter (runs in a fresh isolated thread — never one of the debaters' threads)
  const arbiterSeat: Seat = run.arbiter ?? {
    ...seats[0],
    id: "arbiter",
    name: `${seats[0].name} (Arbiter)`,
  };
  const blackboardPaper = paper(
    "4-blackboard",
    formatArbiterBlackboard(aliases, roles, issues, dissents, alerts, perSeat),
  );
  const advocateAliases = Object.values(aliases).sort();
  const arbiterSub = await ask<ArbiterFiling>(
    "4-arbiter",
    arbiterSeat,
    briefs.tribunalArbiter(run, blackboardPaper),
    arbiterSchema(
      advocateAliases,
      issues.map((i) => i.issueId),
    ),
    undefined,
  );
  const verdict = arbiterSub.value;

  for (const iss of issues) {
    if (verdict.adjudications[iss.issueId]) {
      iss.adjudication = verdict.adjudications[iss.issueId];
    }
  }

  const aliasToSeat = Object.fromEntries(Object.entries(aliases).map(([s, a]) => [a, s]));
  const rubricScores = advocateAliases.map((alias) => {
    const score = verdict.rubricScores[alias];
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
  });

  const adoptedIssues = issues.filter((i) =>
    ["adopted", "adopted_as_modified"].includes(i.adjudication?.ruling ?? ""),
  ).length;
  const escalatedIssues =
    verdict.humanEscalations.length ||
    issues.filter((i) => i.adjudication?.ruling === "escalate_to_human").length;
  const rejectedOrConcededIssues = issues.filter(
    (i) => i.status === "CONCEDED_WITHDRAWN" || i.adjudication?.ruling === "rejected",
  ).length;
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
    names: Object.fromEntries([...allSeatsById.entries()].map(([id, s]) => [id, s.name])),
    aliases,
    roles,
    arbiter: { id: arbiterSeat.id, name: arbiterSeat.name },
    rubricScores,
    issues,
    humanEscalations: verdict.humanEscalations,
    dissents,
    metrics: {
      totalIssues: issues.length,
      adoptedIssues,
      escalatedIssues,
      rejectedOrConcededIssues,
      disagreementRate: activeCount > 0 ? Number((contestedCount / activeCount).toFixed(2)) : 0,
      meanConfidence:
        issues.length > 0
          ? Math.round(issues.reduce((sum, i) => sum + i.currentConfidence, 0) / issues.length)
          : 0,
    },
    rigor: { alerts, perSeat },
    absent,
    ...(replaced.length > 0 ? { replaced } : {}),
  };
};
