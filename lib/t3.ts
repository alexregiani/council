// Puts a question to an AI through T3 Code's own thread commands. Each AI keeps one thread for the
// whole council, which anyone can open in T3 Code and read along.
import { brokerMode, health } from "./gateway-client.ts";
import { admit, type TurnContext } from "./control.ts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { limitKind, resetTime } from "./availability.ts";
import { nobody, resume } from "./briefs.ts";
import { resolveSandboxDir } from "./harness.ts";
import type { Seat } from "./types.ts";

export type Schema = Record<string, unknown>;
export type Submission<A> = {
  thread: string;
  value: A;
  threadMeta?: { link?: string; itemCount?: number; runCount?: number };
};

type Turn = { threadId: string; runId?: string; reply?: string; status: string; error: string | null; output?: unknown };

/** How long one turn may take, in minutes awake: timers stand still while the computer sleeps. */
const LIMIT = 60;

const t3 = (args: string[], input = "", timeoutMs?: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.env.T3CODE_CLI_PATH ?? join(homedir(), ".t3", "bin", "t3"), args);
    let out = "";
    let err = "";
    let minutes = 0;
    const clock = setInterval(() => {
      minutes += 1;
      if (minutes >= LIMIT) child.kill();
    }, 60_000);
    const timeout = timeoutMs ? setTimeout(() => child.kill("SIGKILL"), timeoutMs) : undefined;
    child.stdout.on("data", (data) => (out += data));
    child.stderr.on("data", (data) => (err += data));
    child.on("error", reject);
    child.on("close", () => {
      clearTimeout(timeout);
      clearInterval(clock);
      if (minutes >= LIMIT) reject(new Error(`it was not done after ${LIMIT} minutes.`));
      // A turn that failed still prints what happened. Without that, T3 Code itself could not be asked.
      else if (out.trim() === "") reject(new Error(err.trim() || "T3 Code did not answer."));
      else resolve(out);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

/** What a command printed, as data. Anything else it prints is T3 Code saying what is wrong. */
const data = async <A>(args: string[], input?: string, timeoutMs?: number): Promise<A> => {
  const out = await t3([...args, "--json"], input, timeoutMs);
  try {
    return JSON.parse(out) as A;
  } catch {
    throw new Error(out.split(/^ERROR\s*$/m).at(-1)!.trim());
  }
};

// Some T3 drivers put the reset in a separate warning. Only trust timing
// from the failed run, and never copy a model's prose into the error log.
export async function providerFailure(turn: Turn, now = Date.now()): Promise<string | undefined> {
  const error = turn.error ?? "";
  const kind = limitKind(error);
  if (kind && kind !== "quota" && kind !== "rate") return error;
  if (kind && resetTime(error, now)) return error;
  const warning = (s?: string) => typeof s === "string" && s.length <= 1024 &&
    /^(?:⚠️?\s*)?(?:individual quota reached|you(?:'ve| have) (?:hit|reached) (?:your |the )?(?:usage |rate |session |weekly |daily )?limit|rate limit (?:exceeded|reached)|too many requests)\b/i.test(s.trim());
  let reply = turn.reply;
  if (turn.status !== "failed" && !kind && !warning(reply)) return;
  if (!warning(reply) && turn.runId && turn.threadId) {
    try {
      const shown = await data<{ messages: { role: string; runId: string; text: string }[] }>(
        ["thread", "show", turn.threadId, "--messages", "4"], "", 10_000);
      reply = shown.messages.findLast(m => m.role === "assistant" && m.runId === turn.runId && warning(m.text))?.text;
    } catch { /* Preserve the original error when T3 cannot retrieve the warning. */ }
  }
  if (!warning(reply)) return kind ? error : undefined;
  const reset = resetTime(reply!, now);
  const reason = kind ? error : limitKind(reply!) === "rate" ? "Rate limit exceeded." : "Usage limit reached.";
  return reset ? reason + " Resets at " + new Date(reset).toISOString() : reason;
}

/** Best-effort read of T3 thread metadata (`itemCount`, `runCount`, `link`) for hard telemetry. */
export const inspectThreadMeta = async (
  threadId: string,
): Promise<{ link?: string; itemCount?: number; runCount?: number } | undefined> => {
  try {
    const shown = await data<{ thread?: { link?: string; itemCount?: number; runCount?: number } }>([
      "thread",
      "show",
      threadId,
      "--messages",
      "0",
    ]);
    if (!shown?.thread) return undefined;
    return {
      link: shown.thread.link,
      itemCount: shown.thread.itemCount,
      runCount: shown.thread.runCount,
    };
  } catch {
    return undefined;
  }
};

const registrations = new Map<string,Promise<void>>();
const ensureSandboxProject = (path:string) => {
  const existing = registrations.get(path);
  if (existing) return existing;
  const list = () => data(["thread","list","--project",path],"",15_000);
  const ready = (async()=>{
    try { await list(); }
    catch (error) {
      if (!/(unknown project|no .*project|project.*(?:not found|unknown|missing|not registered|does not exist))/i.test(String(error))) throw error;
      try { await t3(["project","add","--title","Council Sandbox",path],"",15_000); }
      catch (e) {
        // Some T3 versions report successful additions as plain text.
        if (!/added project|already exists/i.test(String(e))) throw e;
      }
      await list();
    }
  })();
  registrations.set(path,ready);
  ready.catch(()=>registrations.delete(path));
  return ready;
};

/** Asks in the AI's thread, or in a new one, and waits for a result that fits `schema`. */
export const ask = async <A>(
  root: string,
  title: string,
  seat: Seat,
  brief: string,
  schema: Schema,
  thread?: string,
  begin?: (operation: "start" | "send", continuation: boolean, message: string, dispatchId?:string) => (outcome: string) => void,
  context?:TurnContext,
): Promise<Submission<A>> => {
  const gateway=!!process.env.COUNCIL_GATEWAY;
  const sandboxDir = resolveSandboxDir(root);
  const file = join(tmpdir(), `council-${randomUUID()}.json`);
  writeFileSync(file, JSON.stringify(schema));
  const waiting = ["--output-schema", file, "--wait"];
  const dispatch = async (args: string[], message: string, continuation = false) => {
    if(!context) throw new Error("Dispatch requires a run budget.");
    const admission=admit(context,seat,message);
    const end = begin?.(args[1] === "start" ? "start" : "send", continuation, message,admission.id);
    let outcome = "transport_error";
    let transportFailure: unknown;
    try {
      const turn = gateway
        ? await admission.invoke<Turn>({schema,thread:args[1]==="start"?null:args[2]})
        : await data<Turn>(args, message, Math.max(1,Math.min(3600000,admission.deadline-Date.now())));
      outcome = turn.status === "completed" && turn.output === undefined ? "missing_output" : turn.status;
      return turn;
    } catch (error) {
      transportFailure = error;
      throw error;
    } finally {
      try {admission.close(outcome);}
      catch(error) {
        end?.("control_error");
        if (transportFailure instanceof Error && error instanceof Error && gateway)
          throw new Error(error.message + " " + transportFailure.message);
        throw error;
      }
      end?.(outcome);
    }
  };
  const send = (to: string, message: string, continuation = false) =>
    dispatch(["thread", "send", to, "-", ...waiting], message, continuation);
  const options = Object.entries(seat.options).flatMap(([id, value]) => ["--option", `${id}=${value}`]);
  const start = async () => {
    if(!gateway) await ensureSandboxProject(sandboxDir);
    return dispatch(
      ["thread", "start", sandboxDir, "-", "--title", title, "--provider", seat.instance, "--model", seat.model, ...options, ...waiting],
      brief,
    );
  };
  try {
    let turn = thread === undefined ? await start() : await send(thread, brief);
    for (let more = 0; turn.status !== "completed" || turn.output === undefined; more++) {
      // Never spend two more turns asking an exhausted account to continue.
      if (turn.status === "interrupted" || turn.status === "cancelled") throw new Error("someone stopped it.");
      const failure = gateway ? turn.error : await providerFailure(turn);
      if (failure) throw new Error(failure);
      if (turn.status === "failed") throw new Error(turn.error || "T3 turn failed before a result. Reconcile before retrying.");
      if (more === 2) throw new Error(turn.error ?? "it ended its turn twice without a result.");
      turn = await send(turn.threadId, turn.status === "waiting" ? nobody : resume, true);
    }
    const threadMeta = gateway ? undefined : await inspectThreadMeta(turn.threadId);
    return { thread: turn.threadId, value: turn.output as A, ...(threadMeta ? { threadMeta } : {}) };
  } finally {
    rmSync(file, { force: true });
  }
};

/** Fails with T3 Code's own words when it is not running or does not know the project. */
export const checkT3 = async (root: string): Promise<void> => {
  if (brokerMode()) {
    await health(process.env.COUNCIL_GATEWAY!);
    return;
  }
  if(process.env.COUNCIL_GATEWAY) return;
  await data(["thread", "list", "--project", root], "", 15_000);
};
