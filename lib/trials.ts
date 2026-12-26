// One directory = one trial. Resumption appends events to the original trial.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./runner.ts";

export type TrialState = "planned" | "attempted" | "paused" | "completed" | "failed" | "cancelled" | "expired" | "invalid" | "excluded";
type Event = { at: string; state: TrialState; reason: string };
export function readTrial(dir: string): Event[] {
  const path = join(dir, "trial.json");
  if (!existsSync(path)) return [];
  const events: Event[] = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(events) || !events.length || events.some(e =>
    !["planned","attempted","paused","completed","failed","cancelled","expired","invalid","excluded"].includes(e.state) ||
    !Number.isFinite(Date.parse(e.at)) || typeof e.reason !== "string")) throw new Error("Invalid trial ledger");
  return events;
}

export function recordTrial(dir: string, state: TrialState, reason = "") {
  const events = readTrial(dir);
  events.push({ state, at: new Date().toISOString(), reason });
  writeAtomic(join(dir, "trial.json"), JSON.stringify(events, null, 2));
}

export function unfinishedState(dir: string, events: Event[]): { state: TrialState; reason: string } {
  const path = join(dir, "pause.json");
  const last = events.at(-1);
  if (last?.state === "completed") return { state: "invalid", reason: "missing completed output" };
  if (existsSync(path)) {
    const p = JSON.parse(readFileSync(path, "utf8"));
    if (!["scheduled","retrying","cancelled","exhausted","manual"].includes(p.state)) throw new Error("Invalid pause");
    const state = p.state === "cancelled" ? "cancelled" : p.state === "exhausted" ? "expired" :
      p.state === "manual" ? "failed" : "paused";
    return { state, reason: p.kind ?? "unknown" };
  }
  return last ?? { state: "excluded", reason: "legacy directory without a recorded outcome" };
}
