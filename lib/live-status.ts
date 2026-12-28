import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { BenchmarkResult } from "./benchmark.ts";
import type { usage } from "./control.ts";
import type { clientSettings } from "./gateway-client.ts";
import type { Ledger } from "./gateway-ledger.ts";
import { envelope } from "./gateway-providers.ts";
import { hashJson, verifySeal } from "./gateway-protocol.ts";
import type { AnyResult, Dispatch, Run, RunnerState, Seat } from "./types.ts";
import type { Decision } from "./routing.ts";
import { requireAll } from "./runner.ts";
import type { QueuedTurn, RawStepRecord } from "./telemetry.ts";

export type Report = ReturnType<typeof usage>;
export type Broker = {
  status: ReturnType<Ledger["status"]> & { chatGptReady?: boolean };
  terms: ReturnType<typeof clientSettings>["terms"];
  at: number;
};
export type Pause = {
  nextAt?: number;
  kind?: string;
  used?: number;
  state?: string;
  seat?: string;
};
export type Coverage = {
  completed: number;
  planned: number;
  required: number;
  missing: string[];
  replacements: { originalSeat: string; replacementSeat: string }[];
};
export type BenchCoverage = {
  armsDone: number;
  armsPlanned: number;
  judgesDone: number;
  judgesPlanned: number;
  outsideDone?: number;
  outsidePlanned?: number;
};
export type Review = { text: string; warning: boolean };
export type SeatDetail = {
  seat: Seat;
  tier?: string;
  role?: string;
  arm?: string;
};

export const readJson = <T>(path: string): T | undefined => {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
};

export function setDashboardStage(dir: string, phase: string) {
  // Display-only state. An unreadable marker cannot affect the trial or archive.
  try {
    writeFileSync(join(dir, "dashboard-stage.json"), JSON.stringify({ phase }), { mode: 0o600 });
  } catch {
    /* Best effort. */
  }
}

export function reservations(report: Report | undefined, activity: Dispatch[], running: boolean) {
  const live = new Set(running ? activity.filter((row) => row.endedAtMs === null).map((row) => row.id) : []);
  const pending = { count: 0, tokens: 0, cost: 0 };
  const unresolved = { count: 0, tokens: 0, cost: 0 };
  let spent = 0,
    tokens = 0;
  for (const r of report?.rows ?? []) {
    if (r.receipt) {
      spent += r.receipt.costMicroUsd;
      tokens += r.receipt.inputTokens + r.receipt.outputTokens;
    } else if (report?.policy.gateway && r.status === "unresolved") {
      const bucket = live.has(r.id) ? pending : unresolved;
      bucket.count++;
      bucket.tokens += r.tokenCap ?? 0;
      bucket.cost += r.costCap ?? 0;
    }
  }
  return { spent, tokens, pending, unresolved };
}
export type Reserves = ReturnType<typeof reservations>;

export function runHeadroom(report: Report, reserve: Reserves) {
  const p = report.policy;
  return {
    turns: p.maxTurns - report.turns,
    tokens:
      p.maxTokens === null ? null : p.maxTokens - reserve.tokens - reserve.pending.tokens - reserve.unresolved.tokens,
    cost:
      p.maxCostMicroUsd === null
        ? null
        : p.maxCostMicroUsd - reserve.spent - reserve.pending.cost - reserve.unresolved.cost,
  };
}

export function profileFor(broker: Broker | undefined, seat: Seat) {
  return broker?.terms.profiles.find(
    (p) => p.instance === seat.instance && p.model === seat.model && isDeepStrictEqual(p.options, seat.options),
  );
}

export function assessNext(
  next: QueuedTurn,
  now: number,
  report: Report | undefined,
  reserve: Reserves,
  broker?: Broker,
  brokerError?: boolean,
) {
  const p = report?.policy;
  if (p && p.deadline <= now) return "Blocked · run deadline passed";
  if (p && report && report.turns >= p.maxTurns) return "Blocked · turn limit reached";
  if (reserve.unresolved.count) return "Blocked · reconcile outstanding reservations";
  if ((p && !p.gateway) || (!broker && !p?.gateway && !brokerError)) return "Provider capacity unavailable";
  if (!broker || brokerError || now - broker.at > 40000 || (p && p.broker?.policyHash !== broker.status.policyHash))
    return "Gateway capacity unavailable";
  const { terms, status } = broker;
  const profile = profileFor(broker, next.seat);
  if (!profile) return "Blocked · no approved model profile";
  if (status.blocked) return "Blocked · gateway reconciliation hold";
  const account = profile.funding ?? profile.provider;
  if (profile.funding === "chatgpt-plan" && status.chatGptReady === false)
    return "Blocked · ChatGPT sign-in needs attention";
  const pause = status.providerPauses?.[account];
  if (pause && (!pause.retryAt || now < pause.retryAt)) return "Blocked · provider account paused";
  const { tokens, cost } = envelope(profile);
  const available = profile.funding ? status.funding?.[profile.funding] : undefined;
  if (profile.funding && !available) return "Funding allowance unavailable";
  if (p && p.wall > terms.maxWallSec) return "Blocked · run window exceeds gateway policy";
  const stop = Math.min(p?.deadline ?? Infinity, now + terms.timeoutMs);
  if (Date.parse(profile.expiresAt) < stop || (available && Date.parse(available.expiresAt) < stop))
    return "Blocked · profile or allowance expires before turn window";
  if (available && cost > available.remaining) return "Blocked · funding allowance cannot cover reservation";
  if (
    status.totals.turns >= terms.maxTurns ||
    tokens > terms.maxTokens - status.totals.tokens ||
    cost > terms.maxCostMicroUsd - status.totals.cost
  )
    return "Blocked · gateway budget cannot cover reservation";
  if (!p || !report)
    return status.active >= terms.maxActive
      ? "Waiting · gateway concurrency limit"
      : "Run limits pending · gateway budget fits";
  const left = runHeadroom(report, reserve);
  if (tokens > Math.min(left.tokens ?? 0, p.turnTokens ?? 0) || cost > Math.min(left.cost ?? 0, p.turnMicroUsd ?? 0))
    return "Blocked · run or turn cap cannot cover reservation";
  if (status.active >= terms.maxActive) return "Waiting · gateway concurrency limit";
  return "Fits recorded caps · provider admission pending";
}

export function effectiveReviewerId(originalSeat: string, result?: AnyResult, state?: RunnerState): string {
  return (
    state?.slots?.find((slot) => slot.originalSeatId === originalSeat)?.activeSeatId ??
    result?.replaced?.findLast((replacement) => replacement.originalSeat === originalSeat)?.replacementSeat ??
    originalSeat
  );
}

export function reviewerCoverage(run: Run, steps: RawStepRecord[], result?: AnyResult, state?: RunnerState): Coverage {
  const phase = run.mode === "tribunal" ? "1-discover-" : "1-answer-";
  const admitted = new Set(steps.filter((s) => s.step.startsWith(phase) && s.status !== "failed").map((s) => s.seatId));
  const absent = new Set(result?.absent?.map((a) => a.seat));
  const missing: string[] = [];
  const replacements: Coverage["replacements"] = [];
  for (const seat of run.seats) {
    const active = effectiveReviewerId(seat.id, result, state);
    if (!admitted.has(active) || absent.has(active)) {
      missing.push(run.roles?.[seat.id]?.title ?? seat.id);
    } else if (active !== seat.id) {
      replacements.push({ originalSeat: seat.id, replacementSeat: active });
    }
  }
  return {
    completed: run.seats.length - missing.length,
    planned: run.seats.length,
    required: requireAll(run) ? run.seats.length : Math.min(2, run.seats.length),
    missing,
    replacements,
  };
}

export function benchmarkCoverage(dir: string, result?: BenchmarkResult): BenchCoverage | undefined {
  const lock = readJson<{
    displayPlan?: { arms: string[]; judges: string[]; outside?: string[] };
    drafts?: Record<string, string>;
  }>(join(dir, "experiment.json"));
  const plan = lock?.displayPlan;
  if (!plan && !result) return undefined;
  const judgments = new Set(result?.judgments?.map((r) => r.judgeId));
  const reversed = new Set(result?.diagnostics?.reversed?.map((r) => r.judgeId));
  return {
    armsDone: result?.contenders.length ?? plan!.arms.filter((id) => !!lock?.drafts?.[id]).length,
    armsPlanned: plan?.arms.length ?? result!.contenders.length,
    judgesDone: plan
      ? plan.judges.filter((step) => /^[\w.-]+$/.test(step) && existsSync(join(dir, "steps", step + ".json"))).length
      : judgments.size + reversed.size,
    judgesPlanned:
      plan?.judges.length ?? (result!.allocation?.judgeOrder === "paired" ? judgments.size * 2 : judgments.size),
    outsideDone:
      result?.outsideJudgeIds?.length ??
      plan?.outside?.filter((step) => /^[\w.-]+$/.test(step) && existsSync(join(dir, "steps", step + ".json"))).length,
    outsidePlanned: plan?.outside?.length,
  };
}

export function reviewStatus(
  result?: AnyResult,
  benchmark?: BenchmarkResult,
  missingRoles?: number,
  routing?: Pick<Decision, "risk" | "responsibility">,
): Review | undefined {
  if (benchmark) {
    const outside = benchmark.outsideJudgeIds?.length ?? 0;
    if (!outside || !benchmark.outsideLeader || benchmark.diagnostics?.hold)
      return {
        text: "Benchmark inconclusive · independent review needed",
        warning: true,
      };
    return {
      text: "Outside preference recorded · independent grading pending",
      warning: false,
    };
  }
  if (!result) return undefined;
  const failed = result.artifacts?.checks?.filter((c) => !c.passed).length ?? 0;
  if (failed)
    return {
      text: `Human review required · ${failed} failed check(s)`,
      warning: true,
    };
  const missing = missingRoles ?? result.absent?.length ?? 0;
  if (missing)
    return {
      text: `Human review required · ${missing} missing reviewer slot(s)`,
      warning: true,
    };
  const humanSignoff = routing?.risk === "high" || routing?.responsibility === "high";
  const readiness = (text: string): Review =>
    humanSignoff
      ? { text: "Human sign-off required · " + text, warning: true }
      : { text: text + " · advisory", warning: false };
  if (result.mode === "tribunal") {
    const verify = result.verification;
    if (!verify || !["panel_approved", "panel_repaired"].includes(verify.status) || result.humanEscalations?.length)
      return {
        text:
          "Human review required · " +
          (result.humanEscalations?.length
            ? result.humanEscalations.length + " escalation(s)"
            : "verification " + (verify?.status ?? "unavailable").replaceAll("_", " ")),
        warning: true,
      };
    return readiness(
      `Panel verified · ${verify.finalReview?.approvals ?? verify.approvals}/${verify.finalReview?.reviewers ?? verify.reviewers} approvals`,
    );
  }
  if (!result.winner || result.disputed?.length)
    return {
      text:
        "Human review required · " +
        (result.disputed?.length ? result.disputed.length + " unresolved dispute(s)" : "no winner"),
      warning: true,
    };
  return readiness("Panel recommendation");
}

export function archiveStatus(dir: string, report?: Report) {
  const path = join(dir, "evidence.json");
  if (!statSync(path, { throwIfNoEntry: false })) return "Evidence manifest pending";
  const manifest = readJson<{ digest: string }>(path);
  if (!manifest || !/^[0-9a-f]{64}$/.test(manifest.digest)) return "Evidence manifest unreadable";
  if (!report?.policy.broker)
    return existsSync(join(dir, "gateway-seal.json"))
      ? "Gateway seal unverified · execution receipts unavailable"
      : "Evidence manifest saved";
  const sealPath = join(dir, "gateway-seal.json");
  const seal = readJson<Parameters<typeof verifySeal>[2]>(sealPath);
  if (!seal) return existsSync(sealPath) ? "Gateway seal unreadable" : "Awaiting gateway seal";
  if (!report.turns || report.measured !== report.turns) return "Seal unverified · missing receipts";
  try {
    verifySeal(
      report.policy.broker,
      {
        runId: report.policy.runId,
        archiveHash: manifest.digest,
        receipts: report.rows.map((r) => hashJson(r.proof)).sort(),
      },
      seal,
    );
    return "Gateway seal verified · manifest digest and receipts";
  } catch {
    return "Gateway seal verification failed";
  }
}
