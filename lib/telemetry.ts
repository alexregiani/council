// Hard quantitative telemetry recorder, statistical rollup, and CSV / multi-sheet Excel (.xlsx) exporter.
// Every metric is measured deterministically (wall-clock timestamps, Gantt offsets, parallelism speedup,
// retry/failover counts, prompt/dossier/paper/output byte & token metrics, native T3 thread item deltas,
// and per-seat quality/precision joins) — persisted crash-safely in `steps/telemetry-raw.json`.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { limitKind } from "./availability.ts";
import { dossierDirOf } from "./briefs.ts";
import type {
  AnyResult,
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
  const s = `${seat.instance} ${seat.model}`.toLowerCase();
  if (/\b(grok|xai)\b/.test(s)) return "xai";
  if (s.includes("claude") || s.includes("anthropic")) return "anthropic";
  if (s.includes("gpt") || s.includes("codex") || s.includes("openai") || /\bo[134]\b/.test(s)) return "openai";
  if (s.includes("gemini") || s.includes("antigravity") || s.includes("google")) return "google";
  return "other";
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
  return Math.max(1, total);
};

export type PersistedRawTelemetry = {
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
      try {
        this.data = JSON.parse(readFileSync(this.filePath, "utf8")) as PersistedRawTelemetry;
      } catch {
        this.data = {
          runStartedAtMs: Date.now(),
          steps: [],
          threadLastItems: {},
          threadAccumulatedChars: {},
        };
      }
    } else {
      this.data = {
        runStartedAtMs: Date.now(),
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
  }): void {
    const initialPromptChars = entry.brief.length;
    const retryPromptChars = entry.retryBrief ? entry.retryBrief.length : 0;
    const promptChars = initialPromptChars + retryPromptChars;
    const promptBytes =
      Buffer.byteLength(entry.brief, "utf8") + (entry.retryBrief ? Buffer.byteLength(entry.retryBrief, "utf8") : 0);
    const paperChars = measureCitedPapersChars(entry.brief);
    const referencedFilesChars = (entry.isNewThread ? this.dossierChars : 0) + paperChars;
    const priorChars = entry.threadId && !entry.isNewThread ? (this.data.threadAccumulatedChars[entry.threadId] ?? 0) : 0;

    // Attempt 1 processes (priorChars + initialPromptChars + referencedFilesChars).
    // If Attempt 2 runs (`retryBrief`), the provider processes a second full turn in the same thread:
    // (attempt1Input + firstAttemptOutputChars + retryPromptChars).
    const attempt1Input = priorChars + initialPromptChars + referencedFilesChars;
    const firstOutChars = entry.firstAttemptOutputChars ?? 0;
    const attempt2Input =
      entry.attempts > 1 ? attempt1Input + firstOutChars + retryPromptChars : 0;
    const effectiveInputChars = attempt1Input + attempt2Input;

    const totalOutputChars = firstOutChars + entry.outputChars;
    const totalOutputBytes =
      (entry.firstAttemptOutputBytes ?? firstOutChars) + (entry.outputBytes ?? entry.outputChars);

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
    };

    // Replace existing record for same step if retried after crash, otherwise append
    const existingIdx = this.data.steps.findIndex((s) => s.step === entry.step && s.status !== "failed");
    if (existingIdx >= 0) {
      this.data.steps[existingIdx] = rec;
    } else {
      this.data.steps.push(rec);
    }
    this.flush();
  }

  snapshot(): PersistedRawTelemetry {
    return this.data;
  }
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

const isTribunalResult = (r?: AnyResult): r is TribunalResult => r !== undefined && r.mode === "tribunal";
const isClassicResult = (r?: AnyResult): r is Result => r !== undefined && r.mode !== "tribunal";

/** Compile structured `RunTelemetry` joining raw turn timings/tokens with council/tribunal quality metrics. */
export const compileRunTelemetry = (
  run: Run,
  raw: PersistedRawTelemetry,
  result?: AnyResult,
  modeOverride?: "council" | "tribunal" | "solo",
): RunTelemetry => {
  const mode: "council" | "tribunal" | "solo" = modeOverride ?? (run.mode === "tribunal" ? "tribunal" : "council");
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
    const durationMs = Math.max(1, r.endedAtMs - r.startedAtMs);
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
      promptBytes: r.promptBytes ?? Buffer.byteLength("x".repeat(0)) + r.promptChars,
      referencedFilesChars: r.referencedFilesChars,
      outputChars: r.outputChars,
      outputBytes: r.outputBytes ?? r.outputChars,
      estInputTokens,
      estOutputTokens,
      estTotalTokens: estInputTokens + estOutputTokens,
      outputCharsPerSec: round2((r.outputChars * 1000) / durationMs),
      ...(r.threadId ? { threadId: r.threadId } : {}),
      ...(r.threadLink ? { threadLink: r.threadLink } : {}),
      ...(r.threadItemsDelta !== undefined ? { threadItemsDelta: r.threadItemsDelta } : {}),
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
        parallelismFactor: round2(cumulativeComputeMs / wallClockMs),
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
        : (roleObj?.key ?? roleObj?.title ?? (mode === "solo" ? "solo" : "generalist"));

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
    let adoptionPrecisionPct: number | null = null;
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
      adoptionPrecisionPct = authored.length > 0 ? round2((adopted.length / authored.length) * 100) : null;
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
      promptBytes: mySteps.reduce((a, s) => a + s.promptBytes, 0),
      referencedFilesChars: mySteps.reduce((a, s) => a + s.referencedFilesChars, 0),
      outputChars: mySteps.reduce((a, s) => a + s.outputChars, 0),
      outputBytes: mySteps.reduce((a, s) => a + s.outputBytes, 0),
      estInputTokens,
      estOutputTokens,
      estTotalTokens: estInputTokens + estOutputTokens,
      threadItemsTotal: mySteps.reduce((a, s) => a + (s.threadItemsDelta ?? 0), 0),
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
      adoptionPrecisionPct,
      quotesVerified,
      quoteVerifiedPct,
      rubricIndependence,
      rubricFalsification,
      rubricGrounding,
      rubricCoherence,
      rubricAvg,
    };
  });

  const calendarSpanMs = Math.max(1, finalMs - originMs);
  const wallClockMs =
    orderedRaw.length > 0
      ? computeMergedActiveMs(orderedRaw.map((s) => ({ startMs: s.startedAtMs, endMs: s.endedAtMs })))
      : calendarSpanMs;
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
    summary: {
      wallClockMs,
      wallClockSec: round2(wallClockMs / 1000),
      calendarSpanMs,
      calendarSpanSec: round2(calendarSpanMs / 1000),
      cumulativeComputeMs,
      cumulativeComputeSec: round2(cumulativeComputeMs / 1000),
      parallelismSpeedup: round2(cumulativeComputeMs / wallClockMs),
      totalCalls: steps.length,
      succeededCalls: steps.filter((s) => s.status !== "failed").length,
      failedCalls: steps.filter((s) => s.status === "failed").length,
      totalValidationRetries: steps.reduce((a, s) => a + s.validationRetries, 0),
      failoverCount: result?.replaced?.length ?? 0,
      dossierFiles: dossierStats.files,
      dossierChars: dossierStats.chars,
      estDossierTokens: Math.ceil(dossierStats.chars / 4),
      totalPromptChars: steps.reduce((a, s) => a + s.promptChars, 0),
      totalPromptBytes: steps.reduce((a, s) => a + s.promptBytes, 0),
      totalReferencedFilesChars: steps.reduce((a, s) => a + s.referencedFilesChars, 0),
      totalOutputChars: steps.reduce((a, s) => a + s.outputChars, 0),
      totalOutputBytes: steps.reduce((a, s) => a + s.outputBytes, 0),
      estInputTokens,
      estOutputTokens,
      estTotalTokens: estInputTokens + estOutputTokens,
      totalThreadItems: steps.reduce((a, s) => a + (s.threadItemsDelta ?? 0), 0),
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
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [headers.map(esc).join(","), ...rows.map((row) => row.map(esc).join(","))].join("\n") + "\n";
};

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
  "attempts",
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
  "thread_id",
  "limit_kind", "routing_source", "matched_dossiers",
  "routing_policy", "difficulty", "risk", "responsibility", "model_tier", "requested_effort",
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
  round2(s.startOffsetMs / 1000),
  round2(s.endOffsetMs / 1000),
  s.durationMs,
  round2(s.durationMs / 1000),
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
  s.threadId ?? null,
  s.error ? limitKind(s.error) ?? null : null, s.routing?.source ?? null, s.routing?.cases ?? null,
  s.routing?.policy ?? null, s.routing?.difficulty ?? null, s.routing?.risk ?? null,
  s.routing?.responsibility ?? null, s.routing?.tier ?? null, s.routing?.effort ?? null,
];

export const PHASE_CSV_HEADERS = [
  "run_id",
  "case_name",
  "mode",
  "preset",
  "phase_index",
  "phase_name",
  "calls_count",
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
  "adoption_precision_pct",
  "quotes_verified",
  "quote_verified_pct",
  "rubric_independence",
  "rubric_falsification",
  "rubric_grounding",
  "rubric_coherence",
  "rubric_avg",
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
  s.adoptionPrecisionPct,
  s.quotesVerified,
  s.quoteVerifiedPct,
  s.rubricIndependence,
  s.rubricFalsification,
  s.rubricGrounding,
  s.rubricCoherence,
  s.rubricAvg,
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
  const summaryRows: (string | number)[][] = [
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
    ["Parallelism Speedup (x)", telemetry.summary.parallelismSpeedup],
    ["Total LLM Calls", telemetry.summary.totalCalls],
    ["Succeeded Calls", telemetry.summary.succeededCalls],
    ["Failed Calls", telemetry.summary.failedCalls],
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
    ["Total Thread Tool/Reasoning Items", telemetry.summary.totalThreadItems],
    ["Final Deliverable Words", telemetry.summary.finalDeliverableWords],
    ["Final Deliverable Chars", telemetry.summary.finalDeliverableChars],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), "Summary");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([PHASE_CSV_HEADERS, ...phasesRows]), "Phases");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([SEAT_CSV_HEADERS, ...seatsRows]), "Seats");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([STEP_CSV_HEADERS, ...stepsRows]), "Steps");
  const xlsxBuf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  writeFileSync(join(outDir, "telemetry.xlsx"), xlsxBuf);

  const base: ExportedArtifacts = artifacts ?? { files: [], checks: [] };
  const addedFiles: ExportedArtifacts["files"] = [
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
    detail: `Exported ${telemetry.steps.length} step(s), ${telemetry.phases.length} phase(s), and ${telemetry.seats.length} seat(s) (${telemetry.summary.wallClockSec}s wall-clock, ${telemetry.summary.parallelismSpeedup}x speedup, ~${telemetry.summary.estTotalTokens.toLocaleString()} est. tokens).`,
  });
  return base;
};
