import { randomInt } from "node:crypto";
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { errorText, limitKind, MAX_RETRIES, recoveryHint, retryTime, WINDOW_MS } from "./availability.ts";
import { recordTrial } from "./trials.ts";
import { writeAtomic } from "./runner.ts";
import { holdPower, runProbe } from "./worker.ts";
import { desktopNotice } from "./scheduler.ts";

const MAX_OFFLINE_CHECKS = 36;
const folders = ["runs", "benchmarks", "calibrations"] as const;
type Folder = typeof folders[number];
const runtime = () => {
  const home = process.env.T3CODE_HOME || join(homedir(), ".t3");
  const cli = process.env.T3CODE_CLI_PATH || join(homedir(), ".t3", "bin", "t3");
  return { home, cli };
};
type Pause = {
  runtime?: ReturnType<typeof runtime>;
  at: string; firstPause: number; kind: string; reason: string; command: string; hint: string;
  offlineChecks?: number; used: number; nextAt?: number; state: "scheduled" | "retrying" | "manual" | "cancelled" | "exhausted";
};
const file = (dir: string) => join(dir, "pause.json");
const read = (dir: string): Pause | undefined => existsSync(file(dir)) ? JSON.parse(readFileSync(file(dir), "utf8")) : undefined;
const save = (dir: string, value: Pause) => {
  writeAtomic(file(dir), JSON.stringify(value, null, 2));
  if (value.state !== "retrying")
    recordTrial(dir, value.state === "cancelled" ? "cancelled" : value.state === "exhausted" ? "expired" :
      value.state === "manual" ? "failed" : "paused", value.kind);
};
function retryDeadline(dir: string, firstPause: number) {
  const path = join(dir, "control", "policy.json");
  const windowEnd = firstPause + WINDOW_MS;
  if (!existsSync(path)) return windowEnd;
  try {
    const { deadline } = JSON.parse(readFileSync(path, "utf8"));
    return Number.isSafeInteger(deadline) && deadline > 0 ? Math.min(windowEnd, deadline) : 0;
  } catch { return 0; }
}

const finished = (dir: string) => existsSync(join(dir, basename(dirname(dir)) === "runs" ? "result.html" : "benchmark.json"));
const autoState = (p: Pick<Pause, "state">) => p.state === "scheduled" || p.state === "retrying";

function identify(dir: string) {
  const folder = basename(dirname(dir)) as Folder;
  const name = basename(dirname(dirname(dir)));
  const stamp = basename(dir);
  if (!folders.includes(folder) || !/^\d{4}-\d\d-\d\d-\d{6}(-\d{3})?$/.test(stamp)) throw new Error("Invalid checkpoint path.");
  const command = folder === "runs" ? "resume" : folder === "benchmarks" ? "benchmark" : "calibrate";
  const args = [command, name, ...(folder === "runs" ? [] : ["--resume"]), "--run", stamp];
  if (name.startsWith("-")) throw new Error("Case names cannot start with a dash.");
  const display = [command, /^[\w.-]+$/.test(name) ? name : "'" + name.replaceAll("'", "'\\''") + "'", ...args.slice(2)].join(" ");
  return { name, folder, stamp, args, command: "node bin/council.ts " + display };
}

// Publish the PID atomically. A manual resume and the background worker must never
// dispatch the same checkpoint concurrently, even after an unclean exit.
function claim(dir: string): () => void {
  const lock = join(dir, ".resume.lock");
  const mine = lock + "." + process.pid;
  writeFileSync(mine, String(process.pid));
  try {
    try {
      linkSync(mine, lock);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const owner = Number(readFileSync(lock, "utf8"));
      try {
        process.kill(owner, 0);
        throw new Error("This checkpoint is already running.");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
      }
      // Serialize competing attempts to reclaim a dead PID.
      const stale = lock + ".stale-" + owner;
      linkSync(mine, stale);
      try {
        if (Number(readFileSync(lock, "utf8")) !== owner) throw new Error("Checkpoint was reclaimed.");
        rmSync(lock);
        linkSync(mine, lock);
      } finally {
        rmSync(stale, { force: true });
      }
    }
  } finally {
    rmSync(mine, { force: true });
  }
  return () => rmSync(lock, { force: true });
}

function notify(dir: string, message: string) {
  // Never put a client's name, provider error, or document content on the lock screen.
  const text = basename(dir) + " · " + message;
  console.error(text);
  try {
    const desktop = desktopNotice(text);
    appendFileSync(join(dir, "notifications.jsonl"), JSON.stringify({ at: new Date().toISOString(), message, desktop }) + "\n", { mode: 0o600 });
  } catch (err) {
    console.warn("Notification failed:", errorText(err));
  }
}

export async function withRecovery<T>(dir: string, automatic: boolean, disabled: boolean, work: () => Promise<T>, checkConnection?: () => Promise<void>): Promise<T> {
  const release = claim(dir);
  try {
    if (finished(dir)) throw new Error("This checkpoint has already finished.");
    const previous = read(dir);
    const now = Date.now();
    const firstPause = previous?.firstPause ?? now;
    let used = previous?.used ?? 0;
    const { command } = identify(dir);
    if (automatic) {
      if (!previous || !autoState(previous) || !previous.nextAt || previous.nextAt > now) throw new Error("No retry due.");
      if (!previous.runtime || previous.runtime.cli !== runtime().cli || previous.runtime.home !== runtime().home) {
        save(dir, { ...previous, state: "manual", nextAt: undefined });
        notify(dir, "T3 configuration changed. Manual review needed.");
        throw new Error("Worker and initiating T3 configurations differ.");
      }
      if (!Number.isSafeInteger(used) || used < 0 || used >= MAX_RETRIES || !Number.isFinite(firstPause) ||
          firstPause > now || now >= retryDeadline(dir, firstPause)) {
        save(dir, { ...previous, state: "exhausted", nextAt: undefined });
        notify(dir, "Automatic retry budget expired. Manual review needed.");
        throw new Error("Retry budget expired.");
      }
      // An offline desktop cannot start a provider call. Keep connection probes
      // separate from paid attempts, under the same 24-hour deadline.
      if (checkConnection) {
        try {
          await checkConnection();
        } catch {
          const count = (previous.offlineChecks ?? 0) + 1;
          const at = Date.now();
          const deadline = retryDeadline(dir, firstPause);
          const nextAt = count < MAX_OFFLINE_CHECKS && at < deadline
            ? Math.min(at + 600_000 * 2 ** Math.min(count - 1, 2), deadline) : undefined;
          save(dir, { ...previous, at: new Date(at).toISOString(), offlineChecks: count, nextAt,
            state: nextAt ? "scheduled" : "exhausted", hint: "Open T3 Code and check the project connection." });
          if (!nextAt) notify(dir, "T3 remained offline. Manual review needed.");
          else if (count === 1) notify(dir, "Waiting for T3 Code. Provider retries preserved.");
          throw new Error("T3 unavailable. No provider attempt made.");
        }
      }
      if (Date.now() >= retryDeadline(dir, firstPause)) {
        save(dir, { ...previous, state: "exhausted", nextAt: undefined });
        notify(dir, "Automatic retry budget expired. Manual review needed.");
        throw new Error("Retry budget expired.");
      }
      // Reserve before dispatch. A crash cannot reset the retry budget.
      used++;
      save(dir, { ...previous, used, offlineChecks: 0, state: "retrying", nextAt: now + 10 * 60_000 });
      notify(dir, `Retry ${used}/${MAX_RETRIES} started.`);
    }
    try {
      recordTrial(dir, "attempted", automatic ? "automatic" : previous ? "manual resume" : "initial");
      const value = await work();
      recordTrial(dir, "completed");
      rmSync(file(dir), { force: true });
      if (previous) notify(dir, "Resumed work finished. Report ready.");
      return value;
    } catch (error) {
      if (!existsSync(join(dir, "run.json")) && !existsSync(join(dir, "routing.json"))) {
        recordTrial(dir, "excluded", "pre-dispatch validation failed");
        throw error;
      }
      const reason = errorText(error);
      const at = Date.now();
      const since = previous?.firstPause ?? at;
      const kind = limitKind(reason) ?? "failure";
      const base = disabled ? undefined : retryTime(reason, at, since, used);
      // Add delay after the provider's lower bound. The queue persists this
      // choice so workers do not redraw it or skip the original deadline.
      const jittered = base === undefined ? undefined : base + randomInt(0, 30001);
      const nextAt = jittered !== undefined && jittered < retryDeadline(dir, since) ? jittered : undefined;
      const state = nextAt ? "scheduled" : !disabled && ["quota", "rate", "offline"].includes(kind) ? "exhausted" : "manual";
      const hint = recoveryHint(reason);
      save(dir, { runtime: runtime(), at: new Date(at).toISOString(), firstPause: since, kind, reason, command, hint, used, nextAt, state });
      const status = nextAt ? `Retry ${used + 1}/${MAX_RETRIES} due ${new Date(nextAt).toLocaleString()}.`
        : state === "exhausted" ? "Retry budget exhausted. Manual review needed." : "Manual action needed.";
      notify(dir, `Paused (${kind}). ${status}`);
      throw new Error(`${reason} ${hint} ${status} Manual resume command: ${command}`);
    }
  } finally {
    release();
  }
}

function directories(parent: string) {
  return existsSync(parent) ? readdirSync(parent, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => join(parent, d.name)) : [];
}

function* checkpoints(root: string) {
  for (const caseDir of directories(join(root, "cases"))) {
    for (const folder of folders) {
      yield* directories(join(caseDir, folder));
    }
  }
}

export function notifications(root: string) {
  const events = [];
  for (const dir of checkpoints(root)) {
    const log = join(dir, "notifications.jsonl");
    if (!existsSync(log)) continue;
    const report = join(dir, basename(dirname(dir)) === "runs" ? "result.html" : "benchmark.html");
    for (const line of readFileSync(log, "utf8").trim().split("\n")) {
      try {
        const { at, message, desktop } = JSON.parse(line);
        if (typeof at === "string" && typeof message === "string")
          events.push({ at, message, desktop: desktop ?? "unknown", log, report: existsSync(report) ? report : undefined });
      } catch { console.warn("Malformed notification in", log); }
    }
  }
  return events.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
}

export function retryList(root: string) {
  const results = [];
  for (const dir of checkpoints(root)) {
    if (!existsSync(file(dir)) || finished(dir)) continue;
    try {
      const p = read(dir)!;
      const { name, stamp, args, command } = identify(dir);
      results.push({ dir, name, stamp, args, command, kind: p.kind, state: p.state ?? "manual",
        used: p.used ?? 0, offlineChecks: p.offlineChecks ?? 0, nextAt: p.nextAt ? new Date(p.nextAt).toISOString() : null });
    } catch (err) {
      console.warn("Invalid pause file", dir, errorText(err));
    }
  }
  return results.sort((a, b) => (a.nextAt ?? "~").localeCompare(b.nextAt ?? "~"));
}

export function cancelRetry(root: string, name: string, stamp?: string) {
  const matches = retryList(root).filter(r => r.name === name && (!stamp || r.stamp === stamp) && r.nextAt);
  if (matches.length !== 1) throw new Error("Specify one pending retry with cancel-retry <case> --run <stamp>. See council retries.");
  const { dir } = matches[0];
  const release = claim(dir);
  try {
    const p = read(dir);
    if (!p || !autoState(p)) throw new Error("Retry no longer pending.");
    save(dir, { ...p, state: "cancelled", nextAt: undefined });
    notify(dir, "Automatic retry cancelled. Checkpoint preserved.");
  } finally {
    release();
  }
}

export async function retryDue(root: string, run: (args: string[]) => Promise<void>) {
  const metrics = join(root, "cases", "_metrics");
  mkdirSync(metrics, { recursive: true });
  const queue = retryList(root).filter(r => autoState(r) && r.nextAt);
  const due = queue.filter(r => Date.parse(r.nextAt!) <= Date.now());
  if (queue.length) holdPower(root, due.length > 0);
  writeAtomic(join(metrics, "scheduler.json"), JSON.stringify({ at: new Date().toISOString(), due: due.length, pid: process.pid }));
  await runProbe(root).catch(err => console.warn("Scheduler test failed", errorText(err)));
  for (const job of due) {
    try {
      // Reconstruct arguments from the directory. Never execute the command text in pause.json.
      await run(job.args);
    } catch (err) {
      console.error(job.stamp, errorText(err));
      // A missing or malformed run can fail before withRecovery reserves an attempt.
      // Retire only the unchanged queue entry, never another worker's reservation.
      try {
        const release = claim(job.dir);
        try {
          const p = read(job.dir);
          if (!p || finished(job.dir) || !autoState(p) || p.used !== job.used ||
              p.nextAt !== Date.parse(job.nextAt!)) continue;
          save(job.dir, { ...p, state: "manual", nextAt: undefined, kind: "failure",
            at: new Date().toISOString(), reason: errorText(err), hint: "Check the saved run before resuming." });
          notify(job.dir, "Could not open checkpoint. Manual review needed.");
        } finally {
          release();
        }
      } catch (failure) {
        console.error(job.stamp, errorText(failure));
      }
    }
  }
  if (due.length && retryList(root).some(r => autoState(r) && r.nextAt)) holdPower(root, false);
}
