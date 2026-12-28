// Logical-step timings and T3 dispatches. Token counts are character-based estimates.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { limitKind } from "./availability.ts";
import { dossierDirOf } from "./briefs.ts";
import type {
  AnyResult,
  Dispatch,
  EvidenceKind,
  ExportedArtifacts,
  ModelFamily,
  PhaseTelemetry,
  Result,
  Run,
  RunTelemetry,
  Seat,
  SeatTelemetrySummary,
  StepTelemetry,
  TribunalResult,
} from "./types.ts";

export const inferModelFamily = (seat: Pick<Seat, "model" | "instance">): ModelFamily => {
  // Model identifiers take precedence over an account name (e.g. a gateway).
  const s = seat.model.toLowerCase();
  if (/\b(mistral|mixtral)\b/.test(s)) return "mistral";
  if (s.includes("deepseek")) return "deepseek";
  if (s.includes("llama")) return "meta";
  if (s.includes("qwen")) return "qwen";
  if (/\b(grok|xai)\b/.test(s)) return "xai";
  if (s.includes("claude") || s.includes("anthropic")) return "anthropic";
  if (s.includes("gpt") || s.includes("codex") || s.includes("openai") || /\bo[134]\b/.test(s)) return "openai";
  if (s.includes("gemini") || s.includes("antigravity") || s.includes("google")) return "google";
  return seat.instance ? inferModelFamily({ instance: "", model: seat.instance }) : "other";
};

export const parseStepPhase = (step: string): { phaseIndex: number; phaseName: string } => {
  const m = /^(\d+)-([a-z]+)/i.exec(step.trim());
  if (!m) return { phaseIndex: 99, phaseName: step };
  const idx = Number(m[1]);
  const rawName = m[2].toLowerCase();
  if (idx === 0) return { phaseIndex: 0, phaseName: "0-swarm" };
  return { phaseIndex: idx, phaseName: `${idx}-${rawName}` };
};

/** Recursively count files and UTF-8 characters in a dossier folder. */
export const measureDossierStats = (dossierDir: string): { files: number; chars: number } => {
  if (!existsSync(dossierDir)) return { files: 0, chars: 0 };
  let files = 0;
  let chars = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "originals") continue;
        walk(full);
      } else if (entry.isFile()) {
        files += 1;
        try {
          // Only read text-like files for char count; fall back to byte size on binary images
          if (/\.(png|jpe?g|webp|gif|pdf|docx?|xlsx?)$/i.test(entry.name)) {
            chars += Math.min(statSync(full).size, 16_000);
          } else {
            chars += readFileSync(full, "utf8").length;
          }
        } catch {
          // ignore unreadable entries
        }
      }
    }
  };
  walk(dossierDir);
  return { files, chars };
};

/** Sum character lengths of intermediate `.md` paper files explicitly cited inside backticks in `brief`. */
export const measureCitedPapersChars = (brief: string): number => {
  const seen = new Set<string>();
  let total = 0;
  const re = /`([^`\n]+\.md)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(brief)) !== null) {
    const p = m[1].trim();
    if (seen.has(p) || p.endsWith("/INDEX.md") || p.endsWith("/case.md")) continue;
    seen.add(p);
    if (existsSync(p)) {
      try {
        total += readFileSync(p, "utf8").length;
      } catch {
        // ignore
      }
    }
  }
  return total;
};

export type RawStepRecord = {
  step: string;
  seatId: string;
  seatName: string;
  providerInstance: string;
  model: string;
  startedAtMs: number;
  endedAtMs: number;
  attempts: number;
  validationRetries: number;
  status: "ok" | "retried_ok" | "failed";
  error?: string;
  promptChars: number;
  promptBytes?: number;
  referencedFilesChars: number;
  effectiveInputChars: number;
  outputChars: number;
  outputBytes?: number;
  threadId?: string;
  threadLink?: string;
  threadItemsDelta?: number;
  verifyExecutions?: number;
  verifyFailures?: number;
};

/**
 * Compute exact active execution time as the merged union of `[startMs, endMs]` intervals.
 * Prevents multi-hour idle gaps before `council resume` from inflating wall-clock latency or crushing speedup.
 */
export const computeMergedActiveMs = (intervals: readonly { startMs: number; endMs: number }[]): number => {
  if (intervals.length === 0) return 0;
  const sorted = intervals
    .map((iv) => ({ startMs: iv.startMs, endMs: Math.max(iv.startMs, iv.endMs) }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  let total = 0;
  let curStart = sorted[0].startMs;
  let curEnd = sorted[0].endMs;
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i];
    if (next.startMs <= curEnd) {
      curEnd = Math.max(curEnd, next.endMs);
    } else {
      total += curEnd - curStart;
      curStart = next.startMs;
      curEnd = next.endMs;
    }
  }
  total += curEnd - curStart;
  return total;
};

export type QueuedTurn = { step: string; seat: Seat };
export type PersistedRawTelemetry = {
  queued?: (QueuedTurn & { queuedAtMs: number })[];
  dispatches?: Dispatch[];
  invocation?: number;
  dispatchCoveragePartial?: boolean;
  runStartedAtMs: number;
  steps: RawStepRecord[];
  threadLastItems: Record<string, number>;
  threadAccumulatedChars: Record<string, number>;
};

export class TelemetryRecorder {
  private readonly filePath: string;
  private readonly dossierChars: number;
  private data: PersistedRawTelemetry;
  private readonly writeFn: (path: string, content: string) => void;

  constructor(dir: string, dossierDir: string, writeFn: (path: string, content: string) => void) {
    mkdirSync(join(dir, "steps"), { recursive: true });
    this.filePath = join(dir, "steps", "telemetry-raw.json");
    this.writeFn = writeFn;
    this.dossierChars = measureDossierStats(dossierDir).chars;
    if (existsSync(this.filePath)) {
      this.data = JSON.parse(readFileSync(this.filePath, "utf8")) as PersistedRawTelemetry;
      if (!Array.isArray(this.data.steps)) throw new Error("Malformed telemetry checkpoint");
      if (!this.data.dispatches && this.data.steps.length) this.data.dispatchCoveragePartial = true;
      this.data.invocation = (this.data.invocation ?? 1) + 1;
      delete this.data.queued;
    } else {
      this.data = {
        runStartedAtMs: Date.now(),
        invocation: 1, dispatches: [],
        steps: [],
        threadLastItems: {},
        threadAccumulatedChars: {},
      };
      this.flush();
    }
  }

  private flush(): void {
    this.writeFn(this.filePath, JSON.stringify(this.data, null, 2));
  }

  queue(entries: QueuedTurn[]) {
    if (!entries.length) return () => {};
    const queued = entries.map(entry => ({ ...entry, queuedAtMs: Date.now() }));
    (this.data.queued ??= []).push(...queued);
    this.flush();
    return () => {
      this.data.queued = this.data.queued?.filter(entry => !queued.includes(entry));
      if (!this.data.queued?.length) delete this.data.queued;
      this.flush();
    };
  }

  dispatch(step: string, seat: Seat, validation = false) {
    return (operation: "start" | "send", continuation: boolean, message: string, dispatchId?:string) => {
      const event: Dispatch = {
        id: dispatchId ?? randomUUID(), invocation: this.data.invocation ?? 1, step, seatId: seat.id,
        providerInstance: seat.instance, requestedModel: seat.model, operation,
        reason: continuation ? "continuation" : validation ? "validation" : "initial",
        startedAtMs: Date.now(), endedAtMs: null, outcome: "pending",
        promptChars: message.length, promptBytes: Buffer.byteLength(message),
        providerRequests: null, billedTokens: null, cost: null,
      };
      if (this.data.queued) this.data.queued = this.data.queued.filter(entry => entry.step !== step || entry.seat.id !== seat.id);
      (this.data.dispatches ??= []).push(event);
      this.flush();
      return (status: string) => {
        event.endedAtMs = Date.now();
        event.outcome = status;
        this.flush();
      };
    };
  }

  record(entry: {
    step: string;
    seat: Seat;
    isNewThread: boolean;
    startedAtMs: number;
    endedAtMs: number;
    attempts: number;
    validationRetries: number;
    status: "ok" | "retried_ok" | "failed";
    error?: string;
    brief: string;
    retryBrief?: string;
    firstAttemptOutputChars?: number;
    firstAttemptOutputBytes?: number;
    outputChars: number;
    outputBytes?: number;
    threadId?: string;
    threadMeta?: { link?: string; itemCount?: number; runCount?: number };
    verifyExecutions?: number;
    verifyFailures?: number;
  }): void {
    const initialPromptChars = entry.brief.length;
    const retryPromptChars = entry.retryBrief ? entry.retryBrief.length : 0;
    const continuations = (this.data.dispatches ?? []).filter(d =>
      d.invocation === this.data.invocation && d.step === entry.step && d.seatId === entry.seat.id &&
      d.startedAtMs >= entry.startedAtMs && d.reason === "continuation");
    const continuationChars = continuations.reduce((n, d) => n + d.promptChars, 0);
    const promptChars = initialPromptChars + retryPromptChars + continuationChars;
    const promptBytes =
      continuations.reduce((n, d) => n + d.promptBytes, 0) + Buffer.byteLength(entry.brief, "utf8") + (entry.retryBrief ? Buffer.byteLength(entry.retryBrief, "utf8") : 0);
    const paperChars = measureCitedPapersChars(entry.brief);
    const referencedFilesChars = (entry.isNewThread && !entry.step.startsWith("0-shard-") ? this.dossierChars : 0) + paperChars;
    const priorChars = entry.threadId && !entry.isNewThread ? (this.data.threadAccumulatedChars[entry.threadId] ?? 0) : 0;

    // Attempt 1 processes (priorChars + initialPromptChars + referencedFilesChars).
    // If Attempt 2 runs (`retryBrief`), the provider processes a second full turn in the same thread:
    // (attempt1Input + firstAttemptOutputChars + retryPromptChars).
    const attempt1Input = priorChars + initialPromptChars + referencedFilesChars;
    const firstOutChars = entry.firstAttemptOutputChars ?? 0;
    const attempt2Input =
      entry.attempts > 1 ? attempt1Input + firstOutChars + retryPromptChars : 0;
    // Hidden T3 context is unavailable. Include observed continuation prompts only.
    const sent = this.data.dispatches?.filter(d=>d.invocation===this.data.invocation && d.step===entry.step &&
      d.seatId===entry.seat.id && d.startedAtMs>=entry.startedAtMs);
    const noStart = entry.status==="failed" && (!sent?.length || /open in another .*client/i.test(entry.error??""));
    const effectiveInputChars = noStart ? 0 : attempt1Input + attempt2Input + continuationChars;

    const totalOutputChars = firstOutChars + entry.outputChars;
    const totalOutputBytes = entry.outputBytes === undefined || (firstOutChars && entry.firstAttemptOutputBytes === undefined)
      ? undefined : (entry.firstAttemptOutputBytes ?? 0) + entry.outputBytes;

    let threadItemsDelta: number | undefined;
    if (entry.threadId && entry.threadMeta?.itemCount !== undefined) {
      const prevItems = entry.isNewThread ? 0 : (this.data.threadLastItems[entry.threadId] ?? 0);
      threadItemsDelta = Math.max(0, entry.threadMeta.itemCount - prevItems);
      this.data.threadLastItems[entry.threadId] = entry.threadMeta.itemCount;
    }
    if (entry.threadId && entry.status !== "failed") {
      this.data.threadAccumulatedChars[entry.threadId] =
        priorChars + promptChars + referencedFilesChars + totalOutputChars;
    }

    const rec: RawStepRecord = {
      step: entry.step,
      seatId: entry.seat.id,
      seatName: entry.seat.name,
      providerInstance: entry.seat.instance,
      model: entry.seat.model,
      startedAtMs: entry.startedAtMs,
      endedAtMs: Math.max(entry.startedAtMs, entry.endedAtMs),
      attempts: entry.attempts,
      validationRetries: entry.validationRetries,
      status: entry.status,
      ...(entry.error ? { error: entry.error } : {}),
      promptChars,
      promptBytes,
      referencedFilesChars,
      effectiveInputChars,
      outputChars: totalOutputChars,
      outputBytes: totalOutputBytes,
      ...(entry.threadId ? { threadId: entry.threadId } : {}),
      ...(entry.threadMeta?.link ? { threadLink: entry.threadMeta.link } : {}),
      ...(threadItemsDelta !== undefined ? { threadItemsDelta } : {}),
      verifyExecutions: entry.verifyExecutions ?? 0,
      verifyFailures: entry.verifyFailures ?? 0,
    };

    this.data.steps.push(rec);
    this.flush();
  }

  snapshot(): PersistedRawTelemetry {
    return this.data;
  }
}

const sumKnown = (steps: StepTelemetry[], key: "promptBytes" | "outputBytes" | "threadItemsDelta") =>
  steps.every(s => s[key] != null) ? steps.reduce((a, s) => a + s[key]!, 0) : null;

const round2 = (n: number): number => Math.round(n * 100) / 100;

const isTribunalResult = (r?: AnyResult): r is TribunalResult => r !== undefined && r.mode === "tribunal";
const isClassicResult = (r?: AnyResult): r is Result => r !== undefined && r.mode !== "tribunal";

/** Compile structured `RunTelemetry` joining raw turn timings/tokens with council/tribunal quality metrics. */
export const compileRunTelemetry = (
  run: Run,
  raw: PersistedRawTelemetry,
  result?: AnyResult,
  modeOverride?: RunTelemetry["mode"],
): RunTelemetry => {
  const mode: RunTelemetry["mode"] = modeOverride ?? (run.mode === "tribunal" ? "tribunal" : "council");
  const caseName = run.id.split("/")[0] ?? run.id;
  const preset = run.preset ?? (mode === "tribunal" ? "custom" : "none");
  const dossierStats = measureDossierStats(existsSync(join(run.dir, "dossier")) ? join(run.dir, "dossier") : dossierDirOf(run));

  const orderedRaw = [...raw.steps].sort((a, b) => a.startedAtMs - b.startedAtMs);
  const originMs = orderedRaw.length > 0 ? Math.min(raw.runStartedAtMs, orderedRaw[0].startedAtMs) : raw.runStartedAtMs;
  const finalMs =
    orderedRaw.length > 0 ? Math.max(...orderedRaw.map((s) => s.endedAtMs)) : Math.max(originMs, Date.now());

  const steps: StepTelemetry[] = orderedRaw.map((r, idx) => {
    const { phaseIndex, phaseName } = parseStepPhase(r.step);
    const plan = run.routing;
    const options = [...run.seats, ...(run.fallbacks ?? []), run.arbiter].find(s => s?.id === r.seatId)?.options;
    const durationMs = Math.max(0, r.endedAtMs - r.startedAtMs);
    const estInputTokens = Math.ceil(r.effectiveInputChars / 4);
    const estOutputTokens = Math.ceil(r.outputChars / 4);
    return {
      routing: plan && {
        source: plan.source, cases: plan.evidence?.cases, policy: plan.policy, risk: plan.risk, difficulty: plan.difficulty, responsibility: plan.responsibility,
        tier: plan.choices.find(c => c.id === r.seatId && c.model === r.model)?.tier,
        effort: options?.reasoningEffort ?? options?.effort ?? options?.thought_level,
      },
      runId: run.id,
      caseName,
      mode,
      preset,
      stepOrder: idx + 1,
      phaseIndex,
      phaseName,
      step: r.step,
      seatId: r.seatId,
      seatName: r.seatName,
      providerInstance: r.providerInstance,
      model: r.model,
      modelFamily: inferModelFamily({ instance: r.providerInstance, model: r.model }),
      startedAtIso: new Date(r.startedAtMs).toISOString(),
      endedAtIso: new Date(r.endedAtMs).toISOString(),
      startOffsetMs: Math.max(0, r.startedAtMs - originMs),
      endOffsetMs: Math.max(0, r.endedAtMs - originMs),
      durationMs,
      attempts: r.attempts,
      validationRetries: r.validationRetries,
      status: r.status,
      ...(r.error ? { error: r.error } : {}),
      promptChars: r.promptChars,
      promptBytes: r.promptBytes ?? null,
      referencedFilesChars: r.referencedFilesChars,
      outputChars: r.outputChars,
      outputBytes: r.outputBytes ?? null,
      estInputTokens,
      estOutputTokens,
      estTotalTokens: estInputTokens + estOutputTokens,
      outputCharsPerSec: durationMs > 0 ? round2((r.outputChars * 1000) / durationMs) : null,
      ...(r.threadId ? { threadId: r.threadId } : {}),
      ...(r.threadLink ? { threadLink: r.threadLink } : {}),
      ...(r.threadItemsDelta !== undefined ? { threadItemsDelta: r.threadItemsDelta } : {}),
      verifyExecutions: r.verifyExecutions ?? 0,
      verifyFailures: r.verifyFailures ?? 0,
      evidenceKind:
        (r.verifyExecutions ?? 0) > 0
          ? ("deterministic_script" as EvidenceKind)
            : ("self_report" as EvidenceKind),
    };
  });

  // Group by phase
  const byPhase = new Map<string, StepTelemetry[]>();
  for (const s of steps) {
    const key = `${s.phaseIndex}::${s.phaseName}`;
    const arr = byPhase.get(key) ?? [];
    arr.push(s);
    byPhase.set(key, arr);
  }

  const phases: PhaseTelemetry[] = [...byPhase.values()]
    .sort((a, b) => a[0].phaseIndex - b[0].phaseIndex || a[0].startOffsetMs - b[0].startOffsetMs)
    .map((group) => {
      const wallClockMs = computeMergedActiveMs(
        group.map((g) => ({ startMs: g.startOffsetMs, endMs: g.endOffsetMs })),
      );
      const cumulativeComputeMs = group.reduce((acc, g) => acc + g.durationMs, 0);
      const durations = group.map((g) => g.durationMs);
      const slowest = [...group].sort((a, b) => b.durationMs - a.durationMs)[0];
      const estInputTokens = group.reduce((acc, g) => acc + g.estInputTokens, 0);
      const estOutputTokens = group.reduce((acc, g) => acc + g.estOutputTokens, 0);
      return {
        phaseIndex: group[0].phaseIndex,
        phaseName: group[0].phaseName,
        callsCount: group.length,
        succeededCount: group.filter((g) => g.status !== "failed").length,
        failedCount: group.filter((g) => g.status === "failed").length,
        validationRetries: group.reduce((acc, g) => acc + g.validationRetries, 0),
        wallClockMs,
        cumulativeComputeMs,
        parallelismFactor: wallClockMs > 0 ? round2(cumulativeComputeMs / wallClockMs) : null,
        meanStepMs: Math.round(cumulativeComputeMs / group.length),
        minStepMs: Math.min(...durations),
        maxStepMs: Math.max(...durations),
        stragglerSeat: slowest?.seatId ?? "",
        estInputTokens,
        estOutputTokens,
        estTotalTokens: estInputTokens + estOutputTokens,
      };
    });

  // Collect all seats that participated (configured + fallbacks + arbiter + recorded)
  const seatMeta = new Map<string, Seat>();
  for (const s of run.seats) seatMeta.set(s.id, s);
  for (const f of run.fallbacks ?? []) {
    if (steps.some((st) => st.seatId === f.id)) seatMeta.set(f.id, f);
  }
  if (run.arbiter && steps.some((st) => st.seatId === run.arbiter!.id)) {
    seatMeta.set(run.arbiter.id, run.arbiter);
  }
  for (const st of steps) {
    if (!seatMeta.has(st.seatId)) {
      seatMeta.set(st.seatId, {
        id: st.seatId,
        name: st.seatName,
        instance: st.providerInstance,
        model: st.model,
        options: {},
      });
    }
  }

  const replacedOriginals = new Set((result?.replaced ?? []).map((r) => r.originalSeat));

  const seats: SeatTelemetrySummary[] = [...seatMeta.values()].map((seat) => {
    const mySteps = steps.filter((s) => s.seatId === seat.id);
    const totalComputeMs = mySteps.reduce((a, s) => a + s.durationMs, 0);
    const estInputTokens = mySteps.reduce((a, s) => a + s.estInputTokens, 0);
    const estOutputTokens = mySteps.reduce((a, s) => a + s.estOutputTokens, 0);
    const rigor = result?.rigor?.perSeat?.[seat.id];

    const roleObj = isTribunalResult(result) ? result.roles[seat.id] : run.roles?.[seat.id];
    const roleKey =
      isTribunalResult(result) && result.arbiter.id === seat.id
        ? "arbiter"
        : (roleObj?.key ?? roleObj?.title ?? (mode === "solo" || mode === "judge" ? mode : "generalist"));

    let round2Score: number | null = null;
    let round4Score: number | null = null;
    let scoreDelta: number | null = null;
    let pickedByCount: number | null = null;
    let isWinner: boolean | null = null;

    if (isClassicResult(result)) {
      const st = result.standings.find((x) => x.seat === seat.id);
      if (st) {
        round2Score = round2(st.first);
        round4Score = round2(st.final);
        scoreDelta = round2(st.final - st.first);
        pickedByCount = st.pickedBy.length;
        isWinner = result.winner === seat.id && !result.tied;
      }
    }

    let issuesRaised: number | null = null;
    let issuesAdopted: number | null = null;
    let adoptionRatePct: number | null = null;
    let quotesVerified: number | null = null;
    let quoteVerifiedPct: number | null = null;
    let rubricIndependence: number | null = null;
    let rubricFalsification: number | null = null;
    let rubricGrounding: number | null = null;
    let rubricCoherence: number | null = null;
    let rubricAvg: number | null = null;

    if (isTribunalResult(result) && result.arbiter.id !== seat.id) {
      const authored = result.issues.filter((iss) => iss.authorSeat === seat.id);
      const adopted = authored.filter(
        (iss) => iss.adjudication?.ruling === "adopted" || iss.adjudication?.ruling === "adopted_as_modified",
      );
      const withQuotes = authored.filter((iss) => iss.quote.trim() !== "");
      const verifiedQuotes = withQuotes.filter((iss) => iss.quoteVerified);
      issuesRaised = authored.length;
      issuesAdopted = adopted.length;
      adoptionRatePct = authored.length > 0 ? round2((adopted.length / authored.length) * 100) : null;
      quotesVerified = verifiedQuotes.length;
      quoteVerifiedPct = withQuotes.length > 0 ? round2((verifiedQuotes.length / withQuotes.length) * 100) : null;

      const rub = result.rubricScores.find((r) => r.seat === seat.id);
      if (rub) {
        rubricIndependence = rub.score.epistemicIndependence;
        rubricFalsification = rub.score.falsificationRigor;
        rubricGrounding = rub.score.evidenceGrounding;
        rubricCoherence = rub.score.logicalCoherence;
        rubricAvg = round2(rub.average);
      }
    }

    return {
      seatId: seat.id,
      seatName: seat.name,
      providerInstance: seat.instance,
      model: seat.model,
      modelFamily: inferModelFamily(seat),
      roleKey,
      turnsRun: mySteps.length,
      turnsSucceeded: mySteps.filter((s) => s.status !== "failed").length,
      turnsFailed: mySteps.filter((s) => s.status === "failed").length,
      validationRetries: mySteps.reduce((a, s) => a + s.validationRetries, 0),
      wasReplaced: replacedOriginals.has(seat.id),
      totalComputeMs,
      meanTurnMs: mySteps.length > 0 ? Math.round(totalComputeMs / mySteps.length) : 0,
      maxTurnMs: mySteps.length > 0 ? Math.max(...mySteps.map((s) => s.durationMs)) : 0,
      promptChars: mySteps.reduce((a, s) => a + s.promptChars, 0),
      promptBytes: sumKnown(mySteps, "promptBytes"),
      referencedFilesChars: mySteps.reduce((a, s) => a + s.referencedFilesChars, 0),
      outputChars: mySteps.reduce((a, s) => a + s.outputChars, 0),
      outputBytes: sumKnown(mySteps, "outputBytes"),
      estInputTokens,
      estOutputTokens,
      estTotalTokens: estInputTokens + estOutputTokens,
      threadItemsTotal: sumKnown(mySteps, "threadItemsDelta"),
      verifyExecutions: mySteps.reduce((a, s) => a + s.verifyExecutions, 0),
      challengesIssued: rigor?.challengesIssued ?? 0,
      strengthensIssued: rigor?.strengthensIssued ?? 0,
      verificationsIssued: rigor?.verificationsIssued ?? 0,
      criticismsAccepted: rigor?.acceptedCriticisms ?? 0,
      criticismsRejected: rigor?.rejectedCriticisms ?? 0,
      rigorAlerts: rigor?.alerts ?? 0,
      round2Score,
      round4Score,
      scoreDelta,
      pickedByCount,
      isWinner,
      issuesRaised,
      issuesAdopted,
      adoptionRatePct,
      quotesVerified,
      quoteVerifiedPct,
      rubricIndependence,
      rubricFalsification,
      rubricGrounding,
      rubricCoherence,
      rubricAvg,
    };
  });

  const calendarSpanMs = Math.max(0, finalMs - originMs);
  const wallClockMs =
    orderedRaw.length > 0
      ? computeMergedActiveMs(orderedRaw.map((s) => ({ startMs: s.startedAtMs, endMs: s.endedAtMs })))
      : 0;
  const cumulativeComputeMs = steps.reduce((a, s) => a + s.durationMs, 0);
  const estInputTokens = steps.reduce((a, s) => a + s.estInputTokens, 0);
  const estOutputTokens = steps.reduce((a, s) => a + s.estOutputTokens, 0);
  const deliverableText = result?.answer ?? "";
  const words = deliverableText.trim() === "" ? 0 : deliverableText.trim().split(/\s+/).length;

  return {
    routing: run.routing,
    runId: run.id,
    caseName,
    mode,
    preset,
    startedAtIso: new Date(originMs).toISOString(),
    endedAtIso: new Date(finalMs).toISOString(),
    tokenMethod: "utf8_char_div_4_heuristic",
    dispatches: raw.dispatches ?? [],
    summary: {
      wallClockMs,
      wallClockSec: wallClockMs / 1000,
      calendarSpanMs,
      calendarSpanSec: calendarSpanMs / 1000,
      cumulativeComputeMs,
      cumulativeComputeSec: round2(cumulativeComputeMs / 1000),
      t3Turns: raw.dispatchCoveragePartial ? null : raw.dispatches?.length ?? null,
      providerRequests: null, billedTokens: null, cost: null,
      computeOverlap: wallClockMs > 0 ? round2(cumulativeComputeMs / wallClockMs) : null,
      totalCalls: steps.length,
      succeededCalls: steps.filter((s) => s.status !== "failed").length,
      failedCalls: steps.filter((s) => s.status === "failed").length,
      totalValidationRetries: steps.reduce((a, s) => a + s.validationRetries, 0),
      failoverCount: result?.replaced?.length ?? 0,
      dossierFiles: dossierStats.files,
      dossierChars: dossierStats.chars,
      estDossierTokens: Math.ceil(dossierStats.chars / 4),
      totalPromptChars: steps.reduce((a, s) => a + s.promptChars, 0),
      totalPromptBytes: sumKnown(steps, "promptBytes"),
      totalReferencedFilesChars: steps.reduce((a, s) => a + s.referencedFilesChars, 0),
      totalOutputChars: steps.reduce((a, s) => a + s.outputChars, 0),
      totalOutputBytes: sumKnown(steps, "outputBytes"),
      estInputTokens,
      estOutputTokens,
      estTotalTokens: estInputTokens + estOutputTokens,
      totalThreadItems: sumKnown(steps, "threadItemsDelta"),
      finalDeliverableChars: deliverableText.length,
      finalDeliverableWords: words,
    },
    steps,
    phases,
    seats,
  };
};

export const toCsv = (headers: string[], rows: (string | number | boolean | null | undefined)[][]): string => {
  const esc = (v: string | number | boolean | null | undefined): string => {
    if (v === null || v === undefined) return "";
    // CSV has no cell types. Keep formulas inert in spreadsheet viewers. JSON is lossless.
    const s = typeof v === "string" && /^(?:[\t\r\n]|[\s\u0000-\u001f]*[=+\-@＝＋－＠])/.test(v) ? "'" + v : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [headers.map(esc).join(","), ...rows.map((row) => row.map(esc).join(","))].join("\n") + "\n";
};

export const DISPATCH_HEADERS = ["run_id", "dispatch_id", "invocation", "step", "seat", "provider", "requested_model",
  "operation", "reason", "started_at_ms", "ended_at_ms", "outcome", "prompt_chars", "prompt_bytes",
  "provider_requests", "billed_tokens", "cost"];
export const dispatchRows = (t: Pick<RunTelemetry, "runId" | "dispatches">) => t.dispatches.map(d => [
  t.runId, d.id, d.invocation, d.step, d.seatId, d.providerInstance, d.requestedModel, d.operation,
  d.reason, d.startedAtMs, d.endedAtMs, d.outcome, d.promptChars, d.promptBytes, d.providerRequests, d.billedTokens, d.cost,
]);

export const STEP_CSV_HEADERS = [
  "run_id",
  "case_name",
  "mode",
  "preset",
  "step_order",
  "phase_index",
  "phase_name",
  "step_id",
  "seat_id",
  "seat_name",
  "provider_instance",
  "model",
  "model_family",
  "started_at_iso",
  "ended_at_iso",
  "start_offset_sec",
  "end_offset_sec",
  "duration_ms",
  "duration_sec",
  "validation_attempts",
  "validation_retries",
  "status",
  "prompt_chars",
  "prompt_bytes",
  "referenced_files_chars",
  "output_chars",
  "output_bytes",
  "est_input_tokens",
  "est_output_tokens",
  "est_total_tokens",
  "output_chars_per_sec",
  "thread_items_delta",
  "limit_kind", "routing_source", "matched_dossiers",
  "routing_policy", "difficulty", "risk", "responsibility", "model_tier", "requested_effort",
  "verify_executions", "verify_failures", "evidence_kind",
];

export const stepToRow = (s: StepTelemetry): (string | number | boolean | null)[] => [
  s.runId,
  s.caseName,
  s.mode,
  s.preset,
  s.stepOrder,
  s.phaseIndex,
  s.phaseName,
  s.step,
  s.seatId,
  s.seatName,
  s.providerInstance,
  s.model,
  s.modelFamily,
  s.startedAtIso,
  s.endedAtIso,
  s.startOffsetMs / 1000,
  s.endOffsetMs / 1000,
  s.durationMs,
  s.durationMs / 1000,
  s.attempts,
  s.validationRetries,
  s.status,
  s.promptChars,
  s.promptBytes,
  s.referencedFilesChars,
  s.outputChars,
  s.outputBytes,
  s.estInputTokens,
  s.estOutputTokens,
  s.estTotalTokens,
  s.outputCharsPerSec,
  s.threadItemsDelta ?? null,
  s.error ? limitKind(s.error) ?? null : null, s.routing?.source ?? null, s.routing?.cases ?? null,
  s.routing?.policy ?? null, s.routing?.difficulty ?? null, s.routing?.risk ?? null,
  s.routing?.responsibility ?? null, s.routing?.tier ?? null, s.routing?.effort ?? null,
  s.verifyExecutions, s.verifyFailures, s.evidenceKind,
];

export const PHASE_CSV_HEADERS = [
  "run_id",
  "case_name",
  "mode",
  "preset",
  "phase_index",
  "phase_name",
  "steps_count",
  "succeeded_count",
  "failed_count",
  "validation_retries",
  "wall_clock_sec",
  "cumulative_compute_sec",
  "parallelism_factor",
  "mean_step_sec",
  "min_step_sec",
  "max_step_sec",
  "straggler_seat",
  "est_input_tokens",
  "est_output_tokens",
  "est_total_tokens",
];

export const phaseToRow = (t: RunTelemetry, p: PhaseTelemetry): (string | number | boolean | null)[] => [
  t.runId,
  t.caseName,
  t.mode,
  t.preset,
  p.phaseIndex,
  p.phaseName,
  p.callsCount,
  p.succeededCount,
  p.failedCount,
  p.validationRetries,
  round2(p.wallClockMs / 1000),
  round2(p.cumulativeComputeMs / 1000),
  p.parallelismFactor,
  round2(p.meanStepMs / 1000),
  round2(p.minStepMs / 1000),
  round2(p.maxStepMs / 1000),
  p.stragglerSeat,
  p.estInputTokens,
  p.estOutputTokens,
  p.estTotalTokens,
];

export const SEAT_CSV_HEADERS = [
  "run_id",
  "case_name",
  "mode",
  "preset",
  "seat_id",
  "seat_name",
  "provider_instance",
  "model",
  "model_family",
  "role_key",
  "turns_run",
  "turns_succeeded",
  "turns_failed",
  "validation_retries",
  "was_replaced",
  "total_compute_sec",
  "mean_turn_sec",
  "max_turn_sec",
  "prompt_chars",
  "prompt_bytes",
  "referenced_files_chars",
  "output_chars",
  "output_bytes",
  "est_input_tokens",
  "est_output_tokens",
  "est_total_tokens",
  "thread_items_total",
  "challenges_issued",
  "strengthens_issued",
  "verifications_issued",
  "criticisms_accepted",
  "criticisms_rejected",
  "rigor_alerts",
  "round2_score",
  "round4_score",
  "score_delta",
  "picked_by_count",
  "is_winner",
  "issues_raised",
  "issues_adopted",
  "adoption_rate_pct",
  "quotes_verified",
  "quote_verified_pct",
  "rubric_independence",
  "rubric_falsification",
  "rubric_grounding",
  "rubric_coherence",
  "rubric_avg",
  "verify_executions",
];

export const seatToRow = (t: RunTelemetry, s: SeatTelemetrySummary): (string | number | boolean | null)[] => [
  t.runId,
  t.caseName,
  t.mode,
  t.preset,
  s.seatId,
  s.seatName,
  s.providerInstance,
  s.model,
  s.modelFamily,
  s.roleKey,
  s.turnsRun,
  s.turnsSucceeded,
  s.turnsFailed,
  s.validationRetries,
  s.wasReplaced,
  round2(s.totalComputeMs / 1000),
  round2(s.meanTurnMs / 1000),
  round2(s.maxTurnMs / 1000),
  s.promptChars,
  s.promptBytes,
  s.referencedFilesChars,
  s.outputChars,
  s.outputBytes,
  s.estInputTokens,
  s.estOutputTokens,
  s.estTotalTokens,
  s.threadItemsTotal,
  s.challengesIssued,
  s.strengthensIssued,
  s.verificationsIssued,
  s.criticismsAccepted,
  s.criticismsRejected,
  s.rigorAlerts,
  s.round2Score,
  s.round4Score,
  s.scoreDelta,
  s.pickedByCount,
  s.isWinner,
  s.issuesRaised,
  s.issuesAdopted,
  s.adoptionRatePct,
  s.quotesVerified,
  s.quoteVerifiedPct,
  s.rubricIndependence,
  s.rubricFalsification,
  s.rubricGrounding,
  s.rubricCoherence,
  s.rubricAvg,
  s.verifyExecutions,
];

/** Write `telemetry.json` plus `deliverables/telemetry-*.csv` and `deliverables/telemetry.xlsx`. */
export const exportRunTelemetryFiles = (
  dir: string,
  telemetry: RunTelemetry,
  artifacts?: ExportedArtifacts,
): ExportedArtifacts => {
  const outDir = join(dir, "deliverables");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(dir, "telemetry.json"), JSON.stringify(telemetry, null, 2));

  const stepsRows = telemetry.steps.map(stepToRow);
  const phasesRows = telemetry.phases.map((p) => phaseToRow(telemetry, p));
  const seatsRows = telemetry.seats.map((s) => seatToRow(telemetry, s));

  writeFileSync(join(outDir, "telemetry-steps.csv"), toCsv(STEP_CSV_HEADERS, stepsRows));
  writeFileSync(join(outDir, "telemetry-phases.csv"), toCsv(PHASE_CSV_HEADERS, phasesRows));
  writeFileSync(join(outDir, "telemetry-seats.csv"), toCsv(SEAT_CSV_HEADERS, seatsRows));

  const wb = XLSX.utils.book_new();
  const summaryRows: (string | number | null)[][] = [
    ["Metric", "Value"],
    ["Run ID", telemetry.runId],
    ["Case", telemetry.caseName],
    ["Mode", telemetry.mode],
    ["Preset", telemetry.preset],
    ["Started At", telemetry.startedAtIso],
    ["Ended At", telemetry.endedAtIso],
    ["Token Accounting Method", telemetry.tokenMethod],
    ["Active Wall-Clock Seconds (excl. resume idle gaps)", telemetry.summary.wallClockSec],
    ["Calendar Span Seconds", telemetry.summary.calendarSpanSec],
    ["Cumulative Compute Seconds", telemetry.summary.cumulativeComputeSec],
    ["Compute overlap (x)", telemetry.summary.computeOverlap],
    ["T3 dispatches", telemetry.summary.t3Turns ?? "unavailable"],
    ["Provider requests, tokens and charges", "unknown"],
    ["Logical steps", telemetry.summary.totalCalls],
    ["Succeeded steps", telemetry.summary.succeededCalls],
    ["Failed steps", telemetry.summary.failedCalls],
    ["Validation Retries", telemetry.summary.totalValidationRetries],
    ["Failovers", telemetry.summary.failoverCount],
    ["Dossier Files", telemetry.summary.dossierFiles],
    ["Dossier Chars", telemetry.summary.dossierChars],
    ["Total Prompt Bytes (exact UTF-8)", telemetry.summary.totalPromptBytes],
    ["Total Output Bytes (exact UTF-8)", telemetry.summary.totalOutputBytes],
    ["Est. Dossier Tokens (char/4)", telemetry.summary.estDossierTokens],
    ["Est. Total Input Tokens", telemetry.summary.estInputTokens],
    ["Est. Total Output Tokens", telemetry.summary.estOutputTokens],
    ["Est. Total Tokens", telemetry.summary.estTotalTokens],
    ["Observed thread item deltas", telemetry.summary.totalThreadItems],
    ["Observable Verification Script Executions", telemetry.steps.reduce((a, s) => a + s.verifyExecutions, 0)],
    ["Final Deliverable Words", telemetry.summary.finalDeliverableWords],
    ["Final Deliverable Chars", telemetry.summary.finalDeliverableChars],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), "Summary");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([PHASE_CSV_HEADERS, ...phasesRows]), "Phases");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([SEAT_CSV_HEADERS, ...seatsRows]), "Seats");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([STEP_CSV_HEADERS, ...stepsRows]), "Steps");
  const dispatches = dispatchRows(telemetry);
  writeFileSync(join(outDir, "telemetry-dispatches.csv"), toCsv(DISPATCH_HEADERS, dispatches));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([DISPATCH_HEADERS, ...dispatches]), "Dispatches");
  const xlsxBuf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  writeFileSync(join(outDir, "telemetry.xlsx"), xlsxBuf);

  const base: ExportedArtifacts = artifacts ?? { files: [], checks: [] };
  const addedFiles: ExportedArtifacts["files"] = [
    { path: "deliverables/telemetry-dispatches.csv", kind: "csv" },
    { path: "deliverables/telemetry.xlsx", kind: "xlsx" },
    { path: "deliverables/telemetry-phases.csv", kind: "csv" },
    { path: "deliverables/telemetry-seats.csv", kind: "csv" },
    { path: "deliverables/telemetry-steps.csv", kind: "csv" },
  ];
  for (const af of addedFiles) {
    if (!base.files.some((f) => f.path === af.path)) base.files.push(af);
  }
  base.checks.push({
    kind: "telemetry_export",
    target: "deliverables/telemetry.xlsx",
    passed: true,
    detail: `Exported ${telemetry.steps.length} step(s), ${telemetry.phases.length} phase(s), and ${telemetry.seats.length} seat(s) (${telemetry.summary.wallClockSec}s wall-clock, ${telemetry.summary.computeOverlap ?? "unknown"}x overlap, ~${telemetry.summary.estTotalTokens.toLocaleString()} est. tokens).`,
  });
  return base;
};
