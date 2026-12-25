// Puts a question to an AI through T3 Code's own thread commands. Each AI keeps one thread for the
// whole council, which anyone can open in T3 Code and read along.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { limitKind } from "./availability.ts";
import { nobody, resume } from "./briefs.ts";
import type { Seat } from "./types.ts";

export type Schema = Record<string, unknown>;
export type Submission<A> = {
  thread: string;
  value: A;
  threadMeta?: { link?: string; itemCount?: number; runCount?: number };
};

type Turn = { threadId: string; status: string; error: string | null; output?: unknown };

/** How long one turn may take, in minutes awake: timers stand still while the computer sleeps. */
const LIMIT = 60;

const t3 = (args: string[], input = ""): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.env.T3CODE_CLI_PATH ?? join(homedir(), ".t3", "bin", "t3"), args);
    let out = "";
    let err = "";
    let minutes = 0;
    const clock = setInterval(() => {
      minutes += 1;
      if (minutes >= LIMIT) child.kill();
    }, 60_000);
    child.stdout.on("data", (data) => (out += data));
    child.stderr.on("data", (data) => (err += data));
    child.on("error", reject);
    child.on("close", () => {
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
const data = async <A>(args: string[], input?: string): Promise<A> => {
  const out = await t3([...args, "--json"], input);
  try {
    return JSON.parse(out) as A;
  } catch {
    throw new Error(out.split(/^ERROR\s*$/m).at(-1)!.trim());
  }
};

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

/** Asks in the AI's thread, or in a new one, and waits for a result that fits `schema`. */
export const ask = async <A>(
  root: string,
  title: string,
  seat: Seat,
  brief: string,
  schema: Schema,
  thread?: string,
): Promise<Submission<A>> => {
  const file = join(tmpdir(), `council-${randomUUID()}.json`);
  writeFileSync(file, JSON.stringify(schema));
  const waiting = ["--output-schema", file, "--wait"];
  const send = (to: string, message: string) => data<Turn>(["thread", "send", to, "-", ...waiting], message);
  const options = Object.entries(seat.options).flatMap(([id, value]) => ["--option", `${id}=${value}`]);
  const start = () =>
    data<Turn>(
      ["thread", "start", root, "-", "--title", title, "--provider", seat.instance, "--model", seat.model, ...options, ...waiting],
      brief,
    );
  try {
    let turn = thread === undefined ? await start() : await send(thread, brief);
    for (let more = 0; turn.status !== "completed" || turn.output === undefined; more++) {
      // Never spend two more turns asking an exhausted account to continue.
      if (turn.error && limitKind(turn.error)) throw new Error(turn.error);
      if (turn.status === "interrupted" || turn.status === "cancelled") throw new Error("someone stopped it.");
      if (more === 2) throw new Error(turn.error ?? "it ended its turn twice without a result.");
      turn = await send(turn.threadId, turn.status === "waiting" ? nobody : resume);
    }
    const threadMeta = await inspectThreadMeta(turn.threadId);
    return { thread: turn.threadId, value: turn.output as A, ...(threadMeta ? { threadMeta } : {}) };
  } finally {
    rmSync(file, { force: true });
  }
};

/** Fails with T3 Code's own words when it is not running or does not know the project. */
export const checkT3 = async (root: string): Promise<void> => {
  await data(["thread", "list", "--project", root]);
};
