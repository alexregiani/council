import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { inventory, readStudy } from "./study.ts";
import { usage } from "./control.ts";
import { outcomes, type Outcome } from "./outcomes.ts";
import { readTrial, unfinishedState } from "./trials.ts";
import type { BenchmarkResult } from "./benchmark.ts";

type Slot = ReturnType<typeof inventory>[number];
type Progress = {
  state: string;
  attempts: number;
  gradeLatencyMs?: number;
  reviewed?: Outcome[];
  money?: ReturnType<typeof usage>;
  problem?: string;
};
function inspectSlot(
  root: string,
  row: Slot,
  registration: string,
  referenceHash: string,
  deadlineMs: number,
): Progress {
  if (!row.trial) return { state: "unstarted", attempts: 0 };
  const m = /^([^/\\]+)\/bench-([^/\\]+)$/.exec(row.trial);
  if (!m || m.slice(1).some((n) => n === "." || n === "..")) throw new Error("Invalid trial identifier.");
  const dir = join(root, m[1], "benchmarks", m[2]);
  if (!existsSync(dir)) return { state: "missing", attempts: 0 };
  if (relative(realpathSync(root), realpathSync(dir)).split(sep)[0] === "..")
    throw new Error("Trial outside the study.");
  const events = readTrial(dir);
  const attempts = events.filter((e) => e.state === "attempted").length;
  const money = existsSync(join(dir, "control", "policy.json")) ? usage(dir) : undefined;
  if (events.at(-1)?.state !== "completed") return { state: unfinishedState(dir, events).state, attempts, money };
  const bench = JSON.parse(readFileSync(join(dir, "benchmark.json"), "utf8")) as BenchmarkResult;
  const p = bench.provenance;
  if (
    bench.benchmarkId !== row.trial ||
    p?.study !== registration ||
    p.contentSha256 !== row.dossier ||
    p.enrollment?.slot !== row.slot ||
    p.enrollment.assignment !== row.assignment ||
    p.enrollment.repeat !== row.repeat
  )
    throw new Error("Trial does not match enrollment.");
  const reviewed = outcomes(dir);
  if (reviewed.some((o) => !o.grade)) return { state: "ungraded", attempts, money };
  if (
    !reviewed.length ||
    reviewed.some(
      (o) =>
        !o.independentlyReviewed ||
        !o.metered ||
        o.referenceHash !== referenceHash ||
        o.domain !== row.domain ||
        !Number.isFinite(o.timeToGradeMs),
    )
  )
    throw new Error("Missing or invalid billing, domain, rubric or review evidence.");
  const gradeLatencyMs = reviewed[0].timeToGradeMs!;
  return { state: gradeLatencyMs > deadlineMs ? "late" : "graded", attempts, gradeLatencyMs, money, reviewed };
}

// Keep missing slots visible even if no benchmark directory was ever written.
export function studyStatus(file: string, root: string) {
  const { plan, registration } = readStudy(file);
  const keys = new Map(plan.cases.map((c) => [c.dossier, c.referenceHash]));
  const methods = [plan.baseline, plan.candidate];
  const rows = inventory(file).map((slot) => {
    let result: Progress;
    try {
      result = inspectSlot(root, slot, registration, keys.get(slot.dossier)!, plan.deadlineMs);
      if (result.reviewed && methods.some((id) => !result.reviewed!.some((o) => o.id === id)))
        throw new Error("Missing registered arm.");
    } catch (error) {
      result = { state: "invalid", attempts: 0, problem: (error as Error).message };
    }
    const { money, reviewed, ...status } = result;
    const arms = methods.map((id) => {
      const grade = reviewed?.find((o) => o.id === id);
      const calls = money?.rows.filter((r) => r.contender === id);
      const costMicroUsd =
        calls?.length && calls.every((c) => !!c.receipt)
          ? calls.reduce((sum, c) => sum + c.receipt!.costMicroUsd, 0)
          : null;
      return {
        id,
        turns: calls?.length ?? null,
        costMicroUsd,
        correct: grade?.grade?.correct ?? null,
        eligible: grade?.eligible ?? null,
        severeEscape: grade?.grade?.severeEscape ?? null,
        safeSuccess: status.state === "graded" && !!grade?.eligible && grade.grade?.correct === true,
      };
    });
    return { ...slot, ...status, arms, allCostMicroUsd: money?.costMicroUsd ?? null };
  });
  const arms = methods.map((id) => {
    const samples = rows.map((r) => r.arms.find((a) => a.id === id)!);
    const successes = samples.filter((a) => a.safeSuccess).length;
    const unresolved = samples.filter((a) => a.correct === null).length;
    const measured = samples.filter((a) => a.costMicroUsd !== null);
    const cost = measured.length === rows.length ? measured.reduce((sum, a) => sum + a.costMicroUsd!, 0) : null;
    return {
      id,
      scheduled: rows.length,
      graded: rows.length - unresolved,
      safeSuccesses: successes,
      perScheduled: successes / rows.length,
      optimisticCeiling: (successes + unresolved) / rows.length,
      unresolved,
      observedSevereEscapes: samples.filter((a) => a.severeEscape === true).length,
      metered: measured.length,
      costMicroUsd: cost,
      costPerSafeSuccessUsd: cost !== null && successes ? cost / 1e6 / successes : null,
    };
  });
  const states: Record<string, number> = {};
  for (const r of rows) states[r.state] = (states[r.state] ?? 0) + 1;
  return { registration, planned: rows.length, started: rows.filter((r) => r.trial).length, states, arms, rows };
}
