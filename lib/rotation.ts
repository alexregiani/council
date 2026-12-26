// Choose roles before routing effort. Rotation counters count allocated trials, including failures.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./intake.ts";
import { inferModelFamily as family } from "./telemetry.ts";
import { shuffle } from "./text.ts";
import type { ConfigSeat, Roster } from "./routing.ts";
import type { Seat } from "./types.ts";

const policies = ["fixed", "balanced", "strict", "random", "adaptive"] as const;
export type Policy = (typeof policies)[number];
export type ScheduleOptions = {
  rotation?: string;
  rotationIndex?: string;
  reviewers?: string;
  holdout?: boolean;
  judgeOrder?: string;
  arbiterPinned?: boolean;
};
export type Allocation = {
  policy: Policy;
  group: string;
  index: number;
  cycleLength: number | null;
  manualIndex: boolean;
  reviewers: string[];
  arbiter?: string;
  heldOut?: string;
  separateArbiter?: boolean;
  judgeOrder?: "single" | "paired";
  warnings: string[];
  shadow?: {
    source: string;
    proposals: { role: string; instance: string; model: string; family: string; cases: number; lower95: number }[];
  };
};
export function distinctKnown(seats: Seat[]) {
  const families = seats.map(family);
  return !families.includes("other") && new Set(families).size === seats.length;
}

function nextIndex(root: string, group: string, reserve: boolean, trial: string) {
  const dir = join(root, "cases", "_metrics", "rotation", group);
  if (reserve) mkdirSync(dir, { recursive: true });
  let next = 1;
  if (existsSync(dir))
    for (const file of readdirSync(dir)) {
      if (/^\d+\.json$/.test(file)) next = Math.max(next, Number(file.slice(0, -5)) + 1);
    }
  if (!reserve) return next;
  // Exclusive creation handles two T3 launches racing for the same row. Never recycle a failed trial.
  for (; Number.isSafeInteger(next); next++) {
    try {
      writeFileSync(join(dir, next + ".json"), JSON.stringify({ trial, group, index: next }), { flag: "wx" });
      return next;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("Invalid rotation counter.");
}
export function allocate(
  roster: Roster,
  o: ScheduleOptions,
  ctx: {
    root: string;
    trial: string;
    preview?: boolean;
    tribunal: boolean;
    protectedTask: boolean;
    experiment?: boolean;
    calibration?: boolean;
    domain: string;
    pinned: boolean;
    stratum?: unknown;
  },
) {
  const { tribunal, experiment, calibration } = ctx;
  const pinned = ctx.pinned || o.arbiterPinned || roster.seats.some((s) => s.role !== undefined);
  const requested =
    o.rotation ?? (calibration ? "fixed" : !experiment && ctx.protectedTask ? "strict" : pinned ? "fixed" : "balanced");
  const policy = policies.find((p) => p === requested);
  if (!policy) throw new Error("--rotation must be " + policies.join(", "));
  const fixed = policy === "fixed" || (policy === "strict" && pinned);
  if (pinned && !fixed)
    throw new Error("Pinned roles or arbiter conflict with rotation. Use --rotation fixed or strict.");
  if (o.judgeOrder !== undefined && !["paired", "single"].includes(o.judgeOrder))
    throw new Error("--judge-order must be paired or single.");
  if ((!experiment || calibration) && (o.holdout || o.judgeOrder))
    throw new Error("--holdout and --judge-order apply only to new benchmarks.");
  if (calibration && (policy !== "fixed" || o.reviewers)) throw new Error("Calibration requires a fixed roster.");
  if (fixed && (o.holdout || o.rotationIndex || o.reviewers))
    throw new Error("Fixed assignments cannot rotate, hold out or resize seats.");
  if (
    o.rotationIndex !== undefined &&
    (!/^[1-9]\d*$/.test(o.rotationIndex) || !Number.isSafeInteger(Number(o.rotationIndex)))
  )
    throw new Error("--rotation-index must be a positive integer.");
  const count = o.reviewers === undefined ? roster.seats.length : Number(o.reviewers);
  if (!Number.isInteger(count) || count < 2 || count > 5) throw new Error("--reviewers must be 2 to 5.");
  const strict = policy === "strict";
  const warnings: string[] = [];
  const extra =
    roster.arbiter && !roster.seats.some((s) => family(s) === family(roster.arbiter!)) ? roster.arbiter : undefined;
  const pool = [...roster.seats, ...(extra && (tribunal || o.holdout) && !fixed ? [extra] : [])];
  const available = pool.length - Number(!!o.holdout);
  if (count > available)
    throw new Error("Too few seats. Add a provider or explicitly reduce --reviewers to reserve a holdout.");
  if ((strict || o.holdout) && !distinctKnown(pool))
    throw new Error("Strict and holdout schedules require distinct, recognized model families.");
  if (
    strict &&
    tribunal &&
    (fixed ? !roster.arbiter || !distinctKnown([...roster.seats, roster.arbiter]) : count >= available)
  )
    throw new Error(
      "Strict tribunal requires a separate arbiter family. Add a distinct arbiter in seats.json or use --reviewers 2 with three families and no pinned roles.",
    );
  if (count < roster.seats.length)
    warnings.push("Reduced reviewer panel. Only the first " + count + " specialist mandates are assigned.");
  const group = sha256(
    JSON.stringify([
      1,
      policy,
      ctx.domain,
      ctx.stratum,
      !!experiment,
      !!calibration,
      tribunal,
      !!o.holdout,
      count,
      pool,
      roster.arbiter,
      roster.benchmarkJudges,
    ]),
  );
  const index = fixed ? 1 : Number(o.rotationIndex ?? nextIndex(ctx.root, group, !ctx.preview, ctx.trial));
  const number = index - 1;
  const offset = number % pool.length;
  const row =
    policy === "random" ? shuffle(pool, group + "/" + index) : [...pool.slice(offset), ...pool.slice(0, offset)];
  const heldOut = o.holdout ? row.at(-1) : undefined;
  const seats = row.slice(0, count);
  let arbiter: ConfigSeat | undefined;
  let cycleLength = fixed || policy === "random" ? null : pool.length;
  if (tribunal) {
    if (fixed) arbiter = roster.arbiter;
    else if (count < available) {
      const selected = row[count];
      arbiter = roster.arbiter && family(roster.arbiter) === family(selected) ? roster.arbiter : selected;
    } else {
      // If a family must do both jobs, move the overlap through every role across successive cycles.
      const position = (count - 1 + Math.floor(number / pool.length)) % count;
      const selected = seats[position];
      const base = roster.arbiter && family(roster.arbiter) === family(selected) ? roster.arbiter : selected;
      let id = "arbiter-" + selected.id;
      while ([...pool, ...(roster.fallbacks ?? []), ...(roster.benchmarkJudges ?? [])].some((s) => s.id === id))
        id += "-judge";
      arbiter = base === selected ? { ...base, id, name: base.name + " (Arbiter)" } : base;
      if (cycleLength) cycleLength *= count;
    }
  }
  const separateArbiter = tribunal ? !!arbiter && distinctKnown([...seats, arbiter]) : undefined;
  if (tribunal && !separateArbiter)
    warnings.push("Arbiter family overlaps the panel or is unknown. Treat synthesis as a contributor's draft.");
  const allocation: Allocation = {
    policy,
    group,
    index,
    cycleLength,
    manualIndex: !!o.rotationIndex,
    reviewers: seats.map((s) => s.id),
    arbiter: arbiter?.id,
    heldOut: heldOut?.id,
    separateArbiter,
    warnings,
    judgeOrder: experiment ? (calibration || o.judgeOrder === "single" ? "single" : "paired") : undefined,
  };
  const judges = [...(roster.benchmarkJudges ?? (heldOut ? [] : roster.seats))];
  if (heldOut) {
    const { tiers: _tiers, ...judge } = heldOut;
    judges.push(judge);
  } else if (!roster.benchmarkJudges && roster.arbiter && !judges.some((j) => family(j) === family(roster.arbiter!))) {
    judges.push(roster.arbiter);
  }
  return { allocation, seats, arbiter, judges };
}

// Check actual routed tiers too. A model alias or lower-tier profile may change the family.
export function enforceSeparation(a: Allocation, seats: Seat[], arbiter?: Seat, judges?: Seat[]) {
  if (a.policy !== "strict" && !a.heldOut) return;
  const contributors = [...seats, ...(arbiter ? [arbiter] : [])];
  if (!distinctKnown(seats) || (a.policy === "strict" && !distinctKnown(contributors)))
    throw new Error("Routed models violate provider separation.");
  if (
    judges &&
    (!judges.length || !distinctKnown(judges) || judges.some((j) => contributors.some((c) => family(c) === family(j))))
  )
    throw new Error(
      "Independent judging needs separate recognized families. Configure benchmarkJudges or reserve --holdout.",
    );
}
