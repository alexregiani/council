// Consolidated session runner shared by Classic Council and Adversarial Tribunal modes.
// Guarantees:
//  - Roster validation (2-5 seats, non-empty pairwise-unique IDs across seats/fallbacks/arbiter)
//  - Validate-before-save checkpointing (invalid filings never brick `resume`)
//  - Atomic `steps/state.json` persistence for deterministic slot-ordered multi-hop failover
//  - `scheduledSeats` vs `activeSeats` separation for selective rounds
//  - Isolated Phase 4 Arbiter execution with validation retry and failover
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {limitKind, resetTime} from "./availability.ts";
import * as briefs from "./briefs.ts";
import { brokerMode, clientSettings } from "./gateway-client.ts";
import {
  assertHarnessWalls,
  cleanupStageHarness,
  initStageHarness,
  materializeVerificationProbe,
  probePathFor,
  resolveSandboxDir,
  withVerificationProbeBrief,
  writeReadOnlyStagedPaper,
} from "./harness.ts";
import {schemaViolation} from "./schema.ts";
import { sha256 } from "./intake.ts";
import { ask as askT3, type Schema, type Submission } from "./t3.ts";
import { inferModelFamily, TelemetryRecorder } from "./telemetry.ts";
import type { RoleSpec, Run, RunnerState, Seat, SeatReplacement } from "./types.ts";

export type Tools = {
  /** Direct seat call (used by unit tests and inside `askValidated`). */
  ask: <A>(step: string, seat: Seat, brief: string, schema: Schema, thread?: string) => Promise<Submission<A>>;
  /** Validate-before-save seat call: runs `flaw` and one retry in memory before writing canonical `steps/<step>.json`. */
  askValidated?: <A>(
    step: string,
    seat: Seat,
    brief: string,
    schema: Schema,
    flaw?: (value: A) => string | null,
    thread?: string,
  ) => Promise<Submission<A>>;
  /** Marks a seat as dropped from a completed round so it never re-enters on resume. */
  drop: (step: string, reason: string) => void;
  /** Writes an intermediate paper for panelists to read and returns its path. */
  paper: (name: string, text: string) => string;
  /** Optional persisted controller state (from `steps/state.json`). */
  state?: RunnerState;
  saveState?: (state: RunnerState) => void;
  /** Optional crash-safe hard telemetry recorder (`steps/telemetry-raw.json`). */
  telemetry?: TelemetryRecorder;
};

let tmpSeq = 0;

export const writeAtomic = (filePath: string, content: string): void => {
  const tmp = `${filePath}.tmp-${process.pid}-${++tmpSeq}`;
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
};

export const validateRoster = (config: {
  seats: Seat[];
  arbiter?: Seat;
  fallbacks?: Seat[];
  benchmarkJudges?: Seat[];
}): { warnings: string[] } => {
  const { seats, arbiter, fallbacks = [] } = config;
  if (!Array.isArray(seats) || seats.length < 2 || seats.length > 5) {
    throw new Error("seats.json needs two to five AIs.");
  }

  const seen = new Set<string>();
  const checkSeat = (seat: Seat, label: string) => {
    const id = typeof seat?.id === "string" ? seat.id.trim() : "";
    if (id === "") throw new Error(`Every ${label} must have a non-empty id.`);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(seat.id)) throw new Error("Unsafe seat ID.");
    if (seen.has(id)) throw new Error(`Duplicate seat id "${id}" across seats, fallbacks, and arbiter.`);
    seen.add(id);
  };

  for (const s of seats) checkSeat(s, "seat");
  for (const f of fallbacks) checkSeat(f, "fallback");
  if (arbiter) checkSeat(arbiter, "arbiter");
  if (config.benchmarkJudges !== undefined) {
    if (!Array.isArray(config.benchmarkJudges) || !config.benchmarkJudges.length)
      throw new Error("benchmarkJudges must contain at least one fixed judge.");
    for (const judge of config.benchmarkJudges) {
      checkSeat(judge, "benchmark judge");
      if (![judge.name, judge.model, judge.instance].every(v => typeof v === "string" && v.trim()) ||
          !judge.options || typeof judge.options !== "object" || Array.isArray(judge.options) ||
          Object.values(judge.options).some(v => typeof v !== "string") || "tiers" in judge)
        throw new Error("Each benchmark judge needs a fixed name, instance, model and options.");
    }
  }

  const warnings: string[] = [];
  if (arbiter) {
    const panelAndBackups = [...seats, ...fallbacks];
    const sharedModel = panelAndBackups.filter((s) => s.model === arbiter.model);
    const sharedInstance = panelAndBackups.filter((s) => s.instance === arbiter.instance);
    if (sharedModel.length > 0) {
      warnings.push(
        `Arbiter "${arbiter.name}" shares model "${arbiter.model}" with ${sharedModel.map((s) => s.name).join(", ")}.`,
      );
    } else if (sharedInstance.length > 0) {
      warnings.push(
        `Arbiter "${arbiter.name}" shares provider instance "${arbiter.instance}" with ${sharedInstance.map((s) => s.name).join(", ")}.`,
      );
    }
  }
  return { warnings };
};

export const statePathOf = (dir: string): string => join(dir, "steps", "state.json");

export const loadOrCreateState = (
  dir: string,
  seats: Seat[],
  seeds?: { aliasSeed?: string; roleSeed?: string },
): RunnerState => {
  mkdirSync(join(dir, "steps"), { recursive: true });
  const file = statePathOf(dir);
  if (existsSync(file)) {
    const {digest,...saved}=JSON.parse(readFileSync(file,"utf8"));
    if(digest!==sha256(JSON.stringify(saved))) throw new Error("Missing or changed contributor history. Start a new run.");
    return saved as RunnerState;
  }
  const created: RunnerState = {
    aliasSeed: seeds?.aliasSeed ?? randomUUID(),
    roleSeed: seeds?.roleSeed ?? randomUUID(),
    slots: seats.map((s) => ({ originalSeatId: s.id, activeSeatId: s.id })),
    triedBackups: [],
  };
  saveStateAtomic(dir,created);
  return created;
};

export const saveStateAtomic = (dir: string, state: RunnerState): void => {
  mkdirSync(join(dir, "steps"), { recursive: true });
  const digest=sha256(JSON.stringify(state));
  writeAtomic(statePathOf(dir), JSON.stringify({...state,digest}, null, 2));
};

/**
 * Stage a clean isolated temp directory containing ONLY the OS-locked read-only `dossier/`,
 * read-only `papers/` and private `scratch/`. OS isolation requires a restricted worker.
 */
export const prepareIsolatedStage = (runDir: string): string => {
  const stageDir = mkdtempSync(join(tmpdir(), "council-stage-"));
  cpSync(join(runDir, "dossier"), join(stageDir, "dossier"), { recursive: true });
  initStageHarness(stageDir);
  return stageDir;
};

export const cleanupIsolatedStage = (stageDir?: string): void => {
  cleanupStageHarness(stageDir);
};

/**
 * Create CLI-grade Tools backed by `steps/<step>.json` with validate-before-save,
 * atomic writes, opaque paper filenames, isolated staging, hard telemetry, and SHA-256 dossier tamper verification.
 */
export const createCliTools = ({
  root,
  run,
  state,
  note,
  recorder,
}: {
  root: string;
  run: Run;
  state: RunnerState;
  note: (line: string) => void;
  recorder?: TelemetryRecorder;
}): Tools => {
  const { dir, title } = run;
  resolveSandboxDir(root);
  for (const folder of ["steps", "papers"]) mkdirSync(join(dir, folder), { recursive: true });
  if (run.stageDir) initStageHarness(run.stageDir);
  const kept = (step: string) => join(dir, "steps", `${step}.json`);
  const telemetry = recorder ?? new TelemetryRecorder(dir, join(dir, "dossier"), writeAtomic);

  const checkWalls = (stageDir=run.stageDir) =>
    assertHarnessWalls({
      root,
      runDir: dir,
      stageDir,
      contextId: run.contextId,
      expectedIdentity: run.dossierIdentity,
    });

  // Paths change between invocations. The actual brief, schema, assignment and cited
  // paper contents must not. Pin the response too, so an edited cached filing is rejected.
  const protocol = sha256(JSON.stringify([join(import.meta.dirname,"../bin/council.ts"), ...readdirSync(import.meta.dirname)
    .filter(n => n.endsWith(".ts")).sort().map(n => join(import.meta.dirname,n))].map(p=>sha256(readFileSync(p)))));
  const stepBinding = (seat: Seat, brief: string, schema: Schema, thread?: string) => {

    const normalized = run.stageDir ? brief.replaceAll(run.stageDir, "<stage>") : brief;
    const papers = readdirSync(join(dir, "papers")).sort().filter(p => normalized.includes("/papers/" + p))
      .map(p => [p, sha256(readFileSync(join(dir, "papers", p)))]);
    return sha256(JSON.stringify([protocol, run.experimentDigest, run.id, run.dossierIdentity, state.aliasSeed, state.roleSeed, seat, normalized, schema, thread, papers]));
  };
  const saveAnswer = (step: string, response: Submission<unknown>, binding?: string) => {
    const data = binding ? { ...response, binding, responseDigest: sha256(JSON.stringify(response)) } : response;
    writeAtomic(kept(step), JSON.stringify(data, null, 2));
  };
  const restore = <A>(step: string, binding?: string): Submission<A> => {
    const { binding: saved, responseDigest, ...response } = JSON.parse(readFileSync(kept(step), "utf8"));
    if ("failed" in response) throw new Error(response.failed);
    if (binding && (saved !== binding || responseDigest !== sha256(JSON.stringify(response))))
      throw new Error(`Checkpoint mismatch for ${step}. Start a new experiment.`);
    return response as Submission<A>;
  };

  // Stage a fresh view per logical step. Opaque names alone do not hide another
  // seat's ratings if the worker can enumerate the other papers.
  const privateView = (step:string, brief:string, thread?:string) => {
    if (!run.stageDir) return { brief, probe:undefined, stage:undefined, close:checkWalls };
    const stage = prepareIsolatedStage(dir);
    try {
      for (const paper of readdirSync(join(run.stageDir,"papers"))) {
        const file=join(run.stageDir,"papers",paper);
        if (brief.includes(file)) writeReadOnlyStagedPaper(stage,paper,readFileSync(file,"utf8"),writeAtomic);
      }
      const probe=materializeVerificationProbe(stage,state.aliasSeed,step);
      checkWalls(stage);
      const close=()=>{
        try {
          const receipts=join(dir,"steps","receipts");
          mkdirSync(receipts,{recursive:true});
          probe.readReceipts(join(receipts,step+"-"+randomUUID()+".jsonl"));
          checkWalls(stage);
          checkWalls();
        } finally {cleanupIsolatedStage(stage);}
      };
      brief=brief.replaceAll(run.stageDir,stage);
      if(thread) brief+="\n\nThe same locked dossier is now at `"+join(stage,"dossier")+"`. Use only current paths.";
      return {brief,probe,stage,close};
    } catch(error) {cleanupIsolatedStage(stage);throw error;}
  };

  const turnContext=(step:string,binding:string,stage?:string)=>({
    dir,stage,step,binding,web:run.web,protected:highStakes(run)||!!run.claimPolicy||!!run.experimentDigest||run.preset==="self-improve"
  });

  const askDirect = async <A>(
    step: string,
    seat: Seat,
    brief: string,
    schema: Schema,
    thread?: string,
  ): Promise<Submission<A>> => {
    if (run.stageDir && !brokerMode()) {
      brief = withVerificationProbeBrief(brief, run.stageDir, probePathFor(run.stageDir, state.aliasSeed, step));
    }
    const binding = stepBinding(seat, brief, schema, thread);
    checkWalls();
    if (existsSync(kept(step))) {
      const answer=restore<A>(step,binding);
      if(schemaViolation(schema,answer.value)) throw new Error("Invalid saved filing for "+step);
      return answer;
    }
    const view=privateView(step,brief,thread);
    const {probe}=view;
    brief=view.brief;
    note(`${step} starts`);
    const began = Date.now();
    try {
      const submission = await askT3<A>(root, `${seat.name} · ${title}`, seat, brief, schema, thread, telemetry.dispatch(step, seat), turnContext(step,binding,view.stage));
      checkWalls(view.stage);
      const receipts = probe?.readReceipts() ?? { executions: 0, failures: 0 };
      const ended = Date.now();
      const invalid=schemaViolation(schema,submission.value);
      if(invalid) throw new Error(invalid);
      const serialized = JSON.stringify(submission.value ?? "");
      telemetry.record({
        step,
        seat,
        isNewThread: thread === undefined,
        startedAtMs: began,
        endedAtMs: ended,
        attempts: 1,
        validationRetries: 0,
        status: "ok",
        brief,
        outputChars: serialized.length,
        outputBytes: Buffer.byteLength(serialized, "utf8"),
        threadId: submission.thread,
        threadMeta: submission.threadMeta,
        verifyExecutions: receipts.executions,
        verifyFailures: receipts.failures,
      });
      saveAnswer(step, submission, binding);
      note(`${step} done after ${Math.round((ended - began) / 1000)} s`);
      return submission;
    } catch (error) {
      const receipts = probe?.readReceipts() ?? { executions: 0, failures: 0 };
      const ended = Date.now();
      telemetry.record({
        step,
        seat,
        isNewThread: thread === undefined,
        startedAtMs: began,
        endedAtMs: ended,
        attempts: 1,
        validationRetries: 0,
        status: "failed",
        error: (error as Error).message,
        brief,
        outputChars: 0,
        threadId: thread,
        verifyExecutions: receipts.executions,
        verifyFailures: receipts.failures,
      });
      note(`${step} failed: ${(error as Error).message}`);
      throw error;
    } finally { view.close(); }
  };

  /** Validate-before-save: rejected attempts are logged only; canonical `steps/<step>.json` is written only when valid. */
  const askValidated = async <A>(
    step: string,
    seat: Seat,
    brief: string,
    schema: Schema,
    flaw: (value: A) => string | null = () => null,
    thread?: string,
  ): Promise<Submission<A>> => {
    if (run.stageDir && !brokerMode()) {
      brief = withVerificationProbeBrief(brief, run.stageDir, probePathFor(run.stageDir, state.aliasSeed, step));
    }
    const binding = stepBinding(seat, brief, schema, thread);
    checkWalls();
    if (existsSync(kept(step))) {
      const cached = restore<A>(step, binding);
      if (schemaViolation(schema,cached.value) || flaw(cached.value)) throw new Error("Invalid saved filing for " + step + ". Start a new run.");
      return cached;
    }
    const view=privateView(step,brief,thread);
    const {probe}=view;
    brief=view.brief;
    note(`${step} starts`);
    const began = Date.now();
    let attempts = 1;
    let lastThreadId = thread;
    let retryBriefUsed: string | undefined;
    let firstOutChars = 0;
    let firstOutBytes = 0;
    let secondOutChars = 0;
    let secondOutBytes = 0;
    try {
      const first = await askT3<A>(root, `${seat.name} · ${title}`, seat, brief, schema, thread, telemetry.dispatch(step, seat), turnContext(step,binding,view.stage));
      checkWalls(view.stage);
      lastThreadId = first.thread;
      const firstSerialized = JSON.stringify(first.value ?? "");
      firstOutChars = firstSerialized.length;
      firstOutBytes = Buffer.byteLength(firstSerialized, "utf8");
      const problem = schemaViolation(schema,first.value) ?? flaw(first.value);
      if (problem === null) {
        const receipts = probe?.readReceipts() ?? { executions: 0, failures: 0 };
        const ended = Date.now();
        telemetry.record({
          step,
          seat,
          isNewThread: thread === undefined,
          startedAtMs: began,
          endedAtMs: ended,
          attempts: 1,
          validationRetries: 0,
          status: "ok",
          brief,
          outputChars: firstOutChars,
          outputBytes: firstOutBytes,
          threadId: first.thread,
          threadMeta: first.threadMeta,
          verifyExecutions: receipts.executions,
          verifyFailures: receipts.failures,
        });
        saveAnswer(step, first, binding);
        note(`${step} done after ${Math.round((ended - began) / 1000)} s`);
        return first;
      }
      note(`${step} rejected (${problem}); retrying once`);
      const discarded=probe?.readReceipts() ?? {executions:0, failures:0};
      attempts = 2;
      retryBriefUsed = briefs.again(problem);
      const second = await askT3<A>(
        root,
        `${seat.name} · ${title}`,
        seat,
        retryBriefUsed,
        schema,
        first.thread,
        telemetry.dispatch(step, seat, true), turnContext(step,binding,view.stage),
      );
      checkWalls(view.stage);
      lastThreadId = second.thread;
      const secondSerialized = JSON.stringify(second.value ?? "");
      secondOutChars = secondSerialized.length;
      secondOutBytes = Buffer.byteLength(secondSerialized, "utf8");
      const still = schemaViolation(schema,second.value) ?? flaw(second.value);
      if (still !== null) {
        note(`${step} rejected twice (${still})`);
        throw new Error(still);
      }
      const receipts = probe?.readReceipts() ?? { executions: 0, failures: 0 };
      receipts.executions=Math.max(0,receipts.executions-discarded.executions);
      receipts.failures=Math.max(0,receipts.failures-discarded.failures);
      const ended = Date.now();
      telemetry.record({
        step,
        seat,
        isNewThread: thread === undefined,
        startedAtMs: began,
        endedAtMs: ended,
        attempts: 2,
        validationRetries: 1,
        status: "retried_ok",
        brief,
        retryBrief: retryBriefUsed,
        firstAttemptOutputChars: firstOutChars,
        firstAttemptOutputBytes: firstOutBytes,
        outputChars: secondOutChars,
        outputBytes: secondOutBytes,
        threadId: second.thread,
        threadMeta: second.threadMeta,
        verifyExecutions: receipts.executions,
        verifyFailures: receipts.failures,
      });
      saveAnswer(step, second, binding);
      note(`${step} done on retry after ${Math.round((ended - began) / 1000)} s`);
      return second;
    } catch (error) {
      const receipts = probe?.readReceipts() ?? { executions: 0, failures: 0 };
      const ended = Date.now();
      telemetry.record({
        step,
        seat,
        isNewThread: thread === undefined,
        startedAtMs: began,
        endedAtMs: ended,
        attempts,
        validationRetries: attempts > 1 ? 1 : 0,
        status: "failed",
        error: (error as Error).message,
        brief,
        ...(retryBriefUsed ? { retryBrief: retryBriefUsed } : {}),
        ...(attempts > 1 ? { firstAttemptOutputChars: firstOutChars, firstAttemptOutputBytes: firstOutBytes } : {}),
        outputChars: attempts > 1 ? secondOutChars : firstOutChars,
        outputBytes: attempts > 1 ? secondOutBytes : firstOutBytes,
        threadId: lastThreadId,
        verifyExecutions: receipts.executions,
        verifyFailures: receipts.failures,
      });
      note(`${step} failed: ${(error as Error).message}`);
      throw error;
    } finally { view.close(); }
  };

  const drop = (step: string, reason: string) => writeAtomic(kept(step), JSON.stringify({ failed: reason }));

  // Map any `-for-<seatId>` suffix to opaque `-slot-<n>` filenames on disk so seat IDs never leak via paths.
  const opaqueFileName = (name: string): string => {
    const m = /^(.+)-for-([^/]+)$/.exec(name);
    if (!m) return name;
    const [, prefix, seatId] = m;
    const slotIdx = state.slots.findIndex((s) => s.activeSeatId === seatId || s.originalSeatId === seatId);
    return slotIdx >= 0 ? `${prefix}-slot-${slotIdx + 1}` : name;
  };

  const paper = (name: string, words: string): string => {
    checkWalls();
    const baseName = `${opaqueFileName(name)}.md`;
    const archivedFile = join(dir, "papers", baseName);
    writeAtomic(archivedFile, words);
    if (run.stageDir) {
      return writeReadOnlyStagedPaper(run.stageDir, baseName, words, writeAtomic);
    }
    return archivedFile;
  };

  return {
    ask: askDirect,
    askValidated,
    drop,
    paper,
    state,
    saveState: (next) => saveStateAtomic(dir, next),
    telemetry,
  };
};

export type SessionRunner = {
  state: RunnerState;
  activeSeats: () => Seat[];
  allSeatsById: Map<string, Seat>;
  roles?: Record<string, RoleSpec>;
  absent: { seat: string; reason: string }[];
  replaced: SeatReplacement[];
  threads: Record<string, string>;
  get: <A>(
    step: string,
    seat: Seat,
    brief: string,
    schema: Schema,
    flaw?: (value: A) => string | null,
    overrideThread?: string | null,
  ) => Promise<A>;
  runRound: <A>(opts: {
    name: string;
    scheduledSeats?: Seat[];
    question: (seat: Seat) => { brief: string; schema: Schema };
    flaw: (value: A, seat: Seat) => string | null;
    allowFailover?: boolean;
    minQuorumReason?: string;
    onBackupAssigned?: (backup: Seat, originalSeatId: string) => void;
  }) => Promise<Record<string, A>>;
  runArbiter: <A>(opts: {
    primaryArbiter: Seat;
    brief: string;
    schema: Schema;
    flaw: (value: A) => string | null;
  }) => Promise<{ seat: Seat; value: A }>;
};

export const highStakes = (run: Pick<Run, "routing" | "preset">): boolean =>
  run.routing?.risk === "high" || run.routing?.responsibility === "high" ||
  ["lawyers", "accountants", "cross-border", "proposal", "devops", "rescue"].includes(run.preset ?? "");

export const requireAll = (run: Pick<Run, "routing" | "preset" | "requireAll">): boolean => highStakes(run) || run.routing?.allocation?.policy === "strict" || run.requireAll === true;

// On high-stakes work only another explicitly configured account with identical settings can fill a slot.
const preserveFamily = (run: Run) => highStakes(run) || run.routing?.allocation?.policy === "strict" || !!run.routing?.allocation?.heldOut;
const equivalentBackup = (original: Seat, candidate: Seat): boolean =>
  original.instance !== candidate.instance && original.model === candidate.model && inferModelFamily(original) === inferModelFamily(candidate) &&
  isDeepStrictEqual(original.options, candidate.options);

export const createSessionRunner = (
  run: Run,
  tools: Tools,
  initialRoles?: Record<string, RoleSpec>,
): SessionRunner => {
  const state: RunnerState = tools.state ?? {
    aliasSeed: run.aliasSeed ?? run.id,
    roleSeed: run.roleSeed ?? run.id,
    slots: run.seats.map((s) => ({ originalSeatId: s.id, activeSeatId: s.id })),
    triedBackups: [],
  };

  const persistState = () => tools.saveState?.(state);

  const allSeatsById = new Map<string, Seat>();
  for (const s of run.seats) allSeatsById.set(s.id, s);
  for (const f of run.fallbacks ?? []) allSeatsById.set(f.id, f);
  if (run.arbiter) allSeatsById.set(run.arbiter.id, run.arbiter);

  const roles: Record<string, RoleSpec> | undefined = initialRoles ? { ...initialRoles } : undefined;
  const absent: { seat: string; reason: string }[] = [];
  const replaced: SeatReplacement[] = [];
  const threads: Record<string, string> = {};
  const contributors = new Set([...(state.contributors??[]),...state.slots.map(s=>s.originalSeatId)]);
  const attempted = new Set<string>();

  const profiles = brokerMode() && run.fallbacks?.length
    ? clientSettings(process.env.COUNCIL_GATEWAY!).terms.profiles
    : undefined;
  const fundingOf = (seat: Seat) => {
    const profile = profiles?.find(p => p.instance === seat.instance && p.model === seat.model &&
      isDeepStrictEqual(p.options, seat.options));
    return profile ? profile.funding ?? "api" : undefined;
  };
  const sameFunding = (original: Seat, candidate: Seat) => {
    if (!profiles) return true;
    const funding = fundingOf(original);
    return funding !== undefined && fundingOf(candidate) === funding;
  };

  // Reapply any persisted Round-1 slot substitutions on resume so roles and slot order stay identical.
  for (const slot of state.slots) {
    if (slot.activeSeatId !== slot.originalSeatId) {
      const original = allSeatsById.get(slot.originalSeatId);
      const replacement = allSeatsById.get(slot.activeSeatId);
      if (profiles && (!original || !replacement || !sameFunding(original, replacement)))
        throw new Error("Persisted reviewer failover changed billing source.");
      if (roles?.[slot.originalSeatId] && !roles[slot.activeSeatId]) {
        roles[slot.activeSeatId] = roles[slot.originalSeatId];
      }
      if (slot.replacedReason) {
        replaced.push({
          originalSeat: slot.originalSeatId,
          reason: slot.replacedReason,
          replacementSeat: slot.activeSeatId,
        });
      }
    }
  }

  let seats: Seat[] = state.slots
    .map((slot) => allSeatsById.get(slot.activeSeatId))
    .filter((s): s is Seat => s !== undefined);

  const get = async <A>(
    step: string,
    seat: Seat,
    brief: string,
    schema: Schema,
    flaw: (value: A) => string | null = () => null,
    overrideThread?: string | null,
  ): Promise<A> => {
    const threadToUse = overrideThread === null ? undefined : (overrideThread ?? threads[seat.id]);
    if (tools.askValidated) {
      const sub = await tools.askValidated<A>(step, seat, brief, schema, flaw, threadToUse);
      if (overrideThread !== null) threads[seat.id] = sub.thread;
      return sub.value;
    }
    const first = await tools.ask<A>(step, seat, brief, schema, threadToUse);
    if (overrideThread !== null) threads[seat.id] = first.thread;
    const problem = flaw(first.value);
    if (problem === null) return first.value;
    const second = await tools.ask<A>(`${step}-again`, seat, briefs.again(problem), schema, first.thread);
    if (overrideThread !== null) threads[seat.id] = second.thread;
    const still = flaw(second.value);
    if (still !== null) throw new Error(still);
    return second.value;
  };

  /** Synchronously claim the next unused fallback for `slotIdx` and flush `steps/state.json` before any `await`. */
  const claimNextBackup = (slotIdx: number, reason: string): Seat | undefined => {
    const occupied = new Set(state.slots.map((s) => s.activeSeatId));
    for (const candidate of run.fallbacks ?? []) {
      if (attempted.has(candidate.id)) continue;
      const retryAt = state.retryableBackups?.[candidate.id];
      if (state.triedBackups.includes(candidate.id) && (!retryAt || retryAt > Date.now())) continue;
      if (occupied.has(candidate.id)) continue;
      const original = allSeatsById.get(state.slots[slotIdx].originalSeatId)!;
      if (!sameFunding(original, candidate) || (preserveFamily(run) && !equivalentBackup(original, candidate))) continue;
      attempted.add(candidate.id);
      if (state.retryableBackups) delete state.retryableBackups[candidate.id];
      if (!state.triedBackups.includes(candidate.id)) state.triedBackups.push(candidate.id);
      const slot = state.slots[slotIdx];
      slot.activeSeatId = candidate.id;
      slot.replacedReason = reason;
      allSeatsById.set(candidate.id, candidate);
      if (roles?.[slot.originalSeatId]) roles[candidate.id] = roles[slot.originalSeatId];
      persistState();
      return candidate;
    }
    return undefined;
  };

  const runRound = async <A>({
    name,
    scheduledSeats,
    question,
    flaw,
    allowFailover = false,
    minQuorumReason = "rate each other",
    onBackupAssigned,
  }: {
    name: string;
    scheduledSeats?: Seat[];
    question: (seat: Seat) => { brief: string; schema: Schema };
    flaw: (value: A, seat: Seat) => string | null;
    allowFailover?: boolean;
    minQuorumReason?: string;
    onBackupAssigned?: (backup: Seat, originalSeatId: string) => void;
  }): Promise<Record<string, A>> => {
    const targets = scheduledSeats ?? [...seats];
    const scheduledIds = new Set(targets.map((s) => s.id));
    const given: Record<string, A> = {};
    const gone: { seat: string; reason: string }[] = [];
    const unfilled: string[] = [];

    const clearQueue = tools.telemetry?.queue(targets.map(seat => ({ step: `${name}-${seat.id}`, seat })));
    await Promise.all(
      targets.map(async (seat) => {
        const slotIdx = state.slots.findIndex((s) => s.activeSeatId === seat.id);
        try {
          const { brief, schema } = question(seat);
          given[seat.id] = await get(`${name}-${seat.id}`, seat, brief, schema, (v) => flaw(v, seat));
        } catch (error) {
          const primaryReason = (error as Error).message;
          gone.push({ seat: seat.id, reason: primaryReason });
          let resolved = false;

          if (allowFailover && run.failover && slotIdx >= 0) {
            const priorSlot = { ...state.slots[slotIdx] };
            while (!resolved) {
              const backup = claimNextBackup(slotIdx, primaryReason);
              if (!backup) break;
              onBackupAssigned?.(backup, state.slots[slotIdx].originalSeatId);
              try {
                const { brief, schema } = question(backup);
                given[backup.id] = await get(`${name}-${backup.id}`, backup, brief, schema, (v) => flaw(v, backup));
                replaced.push({
                  originalSeat: state.slots[slotIdx].originalSeatId,
                  reason: primaryReason,
                  replacementSeat: backup.id,
                });
                resolved = true;
              } catch (backupErr) {
                const reason = (backupErr as Error).message;
                if (["quota","rate"].includes(limitKind(reason) ?? ""))
                  (state.retryableBackups ??= {})[backup.id] = resetTime(reason,Date.now()) ?? Date.now()+3600000;
                gone.push({ seat: backup.id, reason: (backupErr as Error).message });
              }
            }
            // A failed backup must not permanently displace the original seat on resume.
            if (!resolved) {
              state.slots[slotIdx] = priorSlot;
              persistState();
            }
          }
          if (!resolved) unfilled.push(seat.id);
        }
      }),
    ).finally(clearQueue);

    for (const id of Object.keys(given)) contributors.add(id);
    state.contributors = [...contributors].sort();
    persistState();
    // Wait for every sibling to checkpoint first. Never cache a required failure as a permanent drop.
    if (unfilled.length && requireAll(run)) {
      throw new Error(`Required reviewers unavailable in ${name}: ${gone.map(g => g.seat + " — " + g.reason).join(" | ")}`);
    }

    // Rebuild surviving seats strictly in slot order (preserving unscheduled healthy seats!).
    const surviving: Seat[] = [];
    for (const slot of state.slots) {
      const currentSeat = allSeatsById.get(slot.activeSeatId);
      if (!currentSeat) continue;
      if (currentSeat.id in given) {
        surviving.push(currentSeat);
      } else if (!scheduledIds.has(currentSeat.id) && seats.some((s) => s.id === currentSeat.id)) {
        surviving.push(currentSeat);
      }
    }

    absent.push(...gone);
    seats = surviving;

    if (seats.length < 2) {
      const reasons = absent.map(({ seat, reason }) => `${allSeatsById.get(seat)?.name ?? seat}: ${reason}`);
      throw new Error(`It takes two AIs to ${minQuorumReason}, and ${seats.length} is left. ${reasons.join(" ")}`);
    }

    for (const { seat, reason } of gone) tools.drop(`${name}-${seat}`, reason);

    // Return results strictly in deterministic slot order (independent of completion timing).
    const ordered: Record<string, A> = {};
    for (const s of seats) {
      if (s.id in given) ordered[s.id] = given[s.id];
    }
    return ordered;
  };

  const runArbiter = async <A>({
    primaryArbiter,
    brief,
    schema,
    flaw,
  }: {
    primaryArbiter: Seat;
    brief: string;
    schema: Schema;
    flaw: (value: A) => string | null;
  }): Promise<{ seat: Seat; value: A }> => {
    const activeInstances = new Set(seats.map((s) => s.instance));
    const activeModels = new Set(seats.map((s) => s.model));
    const history = [...contributors].map(id=>allSeatsById.get(id)).filter((s):s is Seat=>!!s);
    const eligibleBackup = (candidate:Seat) => !history.some(c=> c.id===candidate.id ||
      c.instance===candidate.instance || c.model===candidate.model ||
      (inferModelFamily(c)!=="other" && inferModelFamily(c)===inferModelFamily(candidate)));

    // If a previous run already failed over to an effective arbiter, start with that exact seat.
    const orderedCandidates: Seat[] = [];
    if (state.effectiveArbiterId && allSeatsById.has(state.effectiveArbiterId)) {
      orderedCandidates.push(allSeatsById.get(state.effectiveArbiterId)!);
    } else {
      orderedCandidates.push(primaryArbiter);
    }

    if (run.failover && run.fallbacks) {
      const backups = run.fallbacks
        .filter((f) => sameFunding(primaryArbiter, f) && (!preserveFamily(run) || equivalentBackup(primaryArbiter, f)))
        .filter((f) => eligibleBackup(f) && !orderedCandidates.some((c) => c.id === f.id))
        .sort((a, b) => {
          const score = (s: Seat) =>
            (activeModels.has(s.model) ? 2 : 0) + (activeInstances.has(s.instance) ? 1 : 0);
          return score(a) - score(b);
        });
      orderedCandidates.push(...backups);
    }

    let lastError: unknown;
    for (const candidate of orderedCandidates) {
      if (candidate.id !== primaryArbiter.id && !sameFunding(primaryArbiter, candidate))
        throw new Error("Persisted arbiter failover changed billing source.");
      if ((candidate.id !== primaryArbiter.id || preserveFamily(run)) && !eligibleBackup(candidate)) continue;
      state.effectiveArbiterId = candidate.id;
      persistState();
      try {
        // Always isolate Arbiter in a fresh thread (overrideThread: null).
        const clearQueue = tools.telemetry?.queue([{ step: "4-arbiter", seat: candidate }]);
        const value = await get<A>("4-arbiter", candidate, brief, schema, flaw, null).finally(clearQueue);
        return { seat: candidate, value };
      } catch (error) {
        lastError = new Error(`Arbiter ${candidate.id} (${candidate.model}): ${(error as Error).message}`);
        if (!run.failover) throw lastError;
      }
    }
    // No judgment was saved. Prefer the original arbiter again after a reset.
    delete state.effectiveArbiterId;
    persistState();
    throw lastError instanceof Error ? lastError : new Error("Arbiter failed.");
  };

  return {
    state,
    activeSeats: () => [...seats],
    allSeatsById,
    roles,
    absent,
    replaced,
    threads,
    get,
    runRound,
    runArbiter,
  };
};
