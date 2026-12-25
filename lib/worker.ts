// A worker health check goes through the installed scheduler and the real T3
// project connection. It never starts a thread or submits material to a model.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { writeAtomic } from "./runner.ts";
import { checkT3 } from "./t3.ts";
import { desktopNotice } from "./scheduler.ts";

const metrics = (root: string) => join(root, "cases", "_metrics");

export function requestProbe(root: string) {
  const dir = metrics(root);
  mkdirSync(dir, { recursive: true });
  const requestedAt = new Date().toISOString();
  writeAtomic(join(dir, "probe.pending"), requestedAt);
  return { requestedAt, status: "queued", next: "Check council scheduler status after the next worker tick." };
}

export function workerStatus(root: string) {
  const dir = metrics(root);
  const read = (name: string) => existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), "utf8")) : null;
  const lastCheck = read("scheduler.json");
  return {
    lastCheck,
    heartbeat: !lastCheck ? "unknown" : Date.now() - Date.parse(lastCheck.at) > 180_000 ? "stale or busy" : "recent",
    testPending: existsSync(join(dir, "probe.pending")),
    lastTest: read("probe.json"),
    power: process.platform !== "darwin" ? "external" : powerEnabled(root) ? "AC only while queued or retrying" : "allow sleep",
  };
}

export async function runProbe(root: string) {
  const dir = metrics(root);
  const pending = join(dir, "probe.pending");
  const claim = join(dir, "probe." + process.pid);
  try {
    renameSync(pending, claim);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const requestedAt = readFileSync(claim, "utf8");
    const reachable = await checkT3(root).then(() => true, () => false);
    const desktop = desktopNotice(reachable ? "Scheduler test passed. T3 is reachable." : "Scheduler test failed. T3 is unreachable.");
    writeAtomic(join(dir, "probe.json"), JSON.stringify({ requestedAt, at: new Date().toISOString(), pid: process.pid, reachable, desktop }));
  } finally {
    rmSync(claim, { force: true });
  }
}

const powerEnabled = (root: string) => existsSync(join(metrics(root), "stay-awake"));

export function setPower(root: string, enabled: boolean) {
  if (process.platform !== "darwin") throw new Error("AC power assertions are only supported on macOS.");
  mkdirSync(metrics(root), { recursive: true });
  const file = join(metrics(root), "stay-awake");
  if (enabled) writeAtomic(file, "AC only");
  else rmSync(file, { force: true });
  return workerStatus(root);
}

// Short renewable assertions disappear automatically if the worker stops.
// -s applies only on AC power. Never prevent display sleep or change pmset.
export function holdPower(root: string, active: boolean) {
  if (process.platform !== "darwin" || process.env.NODE_TEST_CONTEXT || !powerEnabled(root)) return;
  const args = active ? ["-s", "-w", String(process.pid), "-t", "86400"] : ["-s", "-t", "90"];
  const child = spawn("/usr/bin/caffeinate", args, { detached: true, stdio: "ignore" });
  child.on("error", () => console.warn("Could not request AC power assertion."));
  child.unref();
}
