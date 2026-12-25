import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { errorText, limitKind, MAX_RETRIES, recoveryHint, retryTime, WINDOW_MS } from "./availability.ts";
import { writeAtomic } from "./runner.ts";
import { desktopNotice } from "./scheduler.ts";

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
  used: number; nextAt?: number; state: "scheduled" | "retrying" | "manual" | "cancelled" | "exhausted";
};
const file = (dir: string) => join(dir, "pause.json");
const read = (dir: string): Pause | undefined => existsSync(file(dir)) ? JSON.parse(readFileSync(file(dir), "utf8")) : undefined;
const save = (dir: string, value: Pause) => writeAtomic(file(dir), JSON.stringify(value, null, 2));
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
    appendFileSync(join(dir, "notifications.jsonl"), JSON.stringify({ at: new Date().toISOString(), message }) + "\n");
    desktopNotice(text);
  } catch (err) {
    console.warn("Notification failed:", errorText(err));
  }
}

export async function withRecovery<T>(dir: string, automatic: boolean, disabled: boolean, work: () => Promise<T>): Promise<T> {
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
          firstPause > now || now > firstPause + WINDOW_MS) {
        save(dir, { ...previous, state: "exhausted", nextAt: undefined });
        notify(dir, "Automatic retry budget expired. Manual review needed.");
        throw new Error("Retry budget expired.");
      }
      // Reserve before dispatch. A crash cannot reset the retry budget.
      used++;
      save(dir, { ...previous, used, state: "retrying", nextAt: now + 10 * 60_000 });
      notify(dir, `Retry ${used}/${MAX_RETRIES} started.`);
    }
    try {
      const value = await work();
      rmSync(file(dir), { force: true });
      if (previous) notify(dir, "Resumed work finished. Report ready.");
      return value;
    } catch (error) {
      if (!existsSync(join(dir, "run.json")) && !existsSync(join(dir, "routing.json"))) throw error;
      const reason = errorText(error);
      const at = Date.now();
      const since = previous?.firstPause ?? at;
      const kind = limitKind(reason) ?? "failure";
      const nextAt = disabled ? undefined : retryTime(reason, at, since, used);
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

export function retryList(root: string) {
  const results = [];
  for (const caseDir of directories(join(root, "cases"))) {
    for (const folder of folders) {
      for (const dir of directories(join(caseDir, folder))) {
        if (!existsSync(file(dir)) || finished(dir)) continue;
        try {
          const p = read(dir)!;
          const { name, stamp, args, command } = identify(dir);
          results.push({ dir, name, stamp, args, command, kind: p.kind, state: p.state ?? "manual",
            used: p.used ?? 0, nextAt: p.nextAt ? new Date(p.nextAt).toISOString() : null });
        } catch (err) {
          console.warn("Invalid pause file", dir, errorText(err));
        }
      }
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
  const due = retryList(root).filter(r => autoState(r) && r.nextAt && Date.parse(r.nextAt) <= Date.now());
  writeAtomic(join(metrics, "scheduler.json"), JSON.stringify({ at: new Date().toISOString(), due: due.length, pid: process.pid }));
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
}
