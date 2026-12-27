// The controller enforces turn admission. Only a separate, operator-controlled
// worker can enforce isolation and stop real provider charges during a turn.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { Seat } from "./types.ts";

type Policy = {
  runId: string;
  created: number;
  wall: number;
  deadline: number;
  maxTurns: number;
  gateway: string | null;
  maxCostMicroUsd: number | null;
  turnMicroUsd: number | null;
  maxTokens: number | null;
  turnTokens: number | null;
};
type Reservation = {
  id: string;
  runId: string;
  contender: string;
  step: string;
  instance: string;
  model: string;
  promptSha256: string;
  optionsSha256: string;
  binding?: string;
  started: number;
  costCap: number | null;
  tokenCap: number | null;
};
export type Meter = {
  id: string;
  auditId: string;
  requestIds: string[];
  isolated: true;
  enforced: true;
  actualModel: string;
  revision: string;
  billingBasis: "metered" | "subscription";
  rateCard: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costMicroUsd: number;
};
type Close = { id: string; ended: number; status: string; receipt: Meter | null; responseSha256: string | null };
export type TurnContext = {
  dir: string;
  step: string;
  protected: boolean;
  binding?: string;
  stage?: string;
  web: boolean;
};
const active = new Set<string>();
const hash = (v: string | Buffer) => createHash("sha256").update(v).digest("hex");
const load = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8"));
const save = (file: string, value: unknown) =>
  writeFileSync(file, JSON.stringify(value), { mode: 0o600, flag: "wx", flush: true });
const valid = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const identifier = (s: unknown) => typeof s === "string" && s.trim().length > 0;
const limit = (key: string, fallback: number | null = null) => {
  const value = process.env["COUNCIL_" + key];
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!valid(n) || n === 0) throw new Error("Invalid positive limit COUNCIL_" + key);
  return n;
};
function sandboxFixture() {
  const file = process.env.T3CODE_CLI_PATH;
  // An environment flag alone must never admit a live provider.
  return !!(
    file &&
    process.env.FAKE_T3 &&
    basename(file) === "fake-t3.ts" &&
    hash(readFileSync(file)) === "493d8207fe11654295791c7acb67d3cf65bedce019eeb9b00445247fe0b907d8" &&
    hash(readFileSync(join(dirname(file), "stand-in.ts"))) ===
      "a9d11f03ff452806ac1059d67764989d77322c8a39f872918e59695439fe5bce"
  );
}
function limits(guarded: boolean) {
  const gateway = process.env.COUNCIL_GATEWAY ?? null;
  const maxCostMicroUsd = limit("MAX_COST_MICRO_USD"),
    turnMicroUsd = limit("TURN_MICRO_USD");
  const maxTokens = limit("MAX_TOKENS"),
    turnTokens = limit("TURN_TOKENS");
  const maxTurns = limit("MAX_TURNS", guarded ? 300 : 100)!;
  const wall = limit("MAX_WALL_SEC", 86400)!;
  if (!gateway && ((guarded && !sandboxFixture()) || maxCostMicroUsd || maxTokens || turnMicroUsd || turnTokens))
    throw new Error(
      "Protected or metered execution requires an isolated COUNCIL_GATEWAY. No provider turn authorized.",
    );
  if (gateway !== null && (!isAbsolute(gateway) || !maxCostMicroUsd || !turnMicroUsd || !maxTokens || !turnTokens))
    throw new Error("Configure an absolute gateway and positive run and turn limits for tokens and micro-USD.");
  if (!valid(Date.now() + wall * 1000)) throw new Error("Invalid wall time.");
  return {
    gateway: gateway ? hash(gateway + ":" + hash(readFileSync(gateway))) : null,
    maxCostMicroUsd,
    turnMicroUsd,
    maxTokens,
    turnTokens,
    maxTurns,
    wall,
  };
}
function checkMeter(r: Meter, b: Reservation) {
  if (
    !r ||
    !["metered", "subscription"].includes(r.billingBasis) ||
    !identifier(r.rateCard) ||
    r.id !== b.id ||
    !identifier(r.auditId) ||
    !identifier(r.revision) ||
    !Array.isArray(r.requestIds) ||
    !r.requestIds.length ||
    !r.requestIds.every(identifier) ||
    r.isolated !== true ||
    r.enforced !== true ||
    r.actualModel !== b.model ||
    ![r.inputTokens, r.outputTokens, r.reasoningTokens, r.cachedInputTokens, r.costMicroUsd].every(valid) ||
    r.cachedInputTokens > r.inputTokens ||
    r.reasoningTokens > r.outputTokens ||
    r.costMicroUsd > (b.costCap ?? -1) ||
    r.inputTokens + r.outputTokens > (b.tokenCap ?? -1)
  )
    throw new Error("Invalid isolation, model, budget or provider usage receipt. Reconcile with the gateway.");
}
const home = (dir: string) => (basename(dirname(dir)) === "contenders" ? dirname(dirname(dir)) : dir);
function readLedger(root: string) {
  const folder = join(root, "control");
  const policy = load<Policy>(join(folder, "policy.json"));
  const requests = new Set<string>(),
    audits = new Set<string>(),
    ids = new Set<string>();
  const files = new Set(readdirSync(folder));
  if (
    !identifier(policy.runId) ||
    !valid(policy.created) ||
    !valid(policy.wall) ||
    !policy.wall ||
    !valid(policy.deadline) ||
    policy.deadline !== policy.created + policy.wall * 1000 ||
    !valid(policy.maxTurns) ||
    !policy.maxTurns ||
    ![policy.maxCostMicroUsd, policy.maxTokens, policy.turnMicroUsd, policy.turnTokens].every((n) =>
      policy.gateway ? valid(n) && n > 0 : n === null,
    )
  )
    throw new Error("Invalid execution policy.");
  for (const file of files)
    if (file.endsWith(".closed") && !files.has(file.slice(0, -7)))
      throw new Error("Execution receipt has no matching reservation.");
  const rows = [...files]
    .filter((p) => p.endsWith(".open"))
    .sort()
    .map((p, i) => {
      const b = load<Reservation>(join(folder, p));
      if (
        p !== String(i + 1).padStart(10, "0") + ".open" ||
        b.runId !== policy.runId ||
        !identifier(b.id) ||
        ids.has(b.id) ||
        i >= policy.maxTurns ||
        !valid(b.started) ||
        b.started < policy.created ||
        b.started >= policy.deadline ||
        (policy.gateway
          ? !valid(b.costCap) ||
            !b.costCap ||
            b.costCap > policy.turnMicroUsd! ||
            !valid(b.tokenCap) ||
            !b.tokenCap ||
            b.tokenCap > policy.turnTokens!
          : b.costCap !== null || b.tokenCap !== null)
      )
        throw new Error("Broken dispatch sequence. Reconcile execution records.");
      ids.add(b.id);
      const file = join(folder, p + ".closed");
      const c = existsSync(file) ? load<Close>(file) : null;
      if (c && (c.id !== b.id || !valid(c.ended) || c.ended < b.started || !!c.receipt !== !!policy.gateway))
        throw new Error("Inconsistent execution receipt.");
      if (c?.receipt) {
        checkMeter(c.receipt, b);
        if (audits.has(c.receipt.auditId)) throw new Error("Duplicate audit ID.");
        audits.add(c.receipt.auditId);
        for (const id of c.receipt.requestIds) {
          const key = JSON.stringify([b.instance, id]);
          if (requests.has(key)) throw new Error("Duplicate provider request ID.");
          requests.add(key);
        }
      }
      return { ...b, ...c, receipt: c?.receipt ?? null, status: c?.status ?? "unresolved" };
    });
  if (
    policy.gateway &&
    (rows.reduce((n, r) => n + (r.receipt?.costMicroUsd ?? r.costCap!), 0) > policy.maxCostMicroUsd! ||
      rows.reduce((n, r) => n + (r.receipt ? r.receipt.inputTokens + r.receipt.outputTokens : r.tokenCap!), 0) >
        policy.maxTokens!)
  )
    throw new Error("Execution records exceed reserved limits.");
  return { policy, rows };
}
export function usage(dir: string) {
  const { policy, rows } = readLedger(home(dir));
  const measured = rows.filter((r) => r.receipt);
  const complete = !!rows.length && measured.length === rows.length;
  return {
    policy,
    turns: rows.length,
    measured: measured.length,
    providerRequests: complete ? measured.reduce((n, r) => n + r.receipt!.requestIds.length, 0) : null,
    tokens: complete ? measured.reduce((n, r) => n + r.receipt!.inputTokens + r.receipt!.outputTokens, 0) : null,
    costMicroUsd: complete ? measured.reduce((n, r) => n + r.receipt!.costMicroUsd, 0) : null,
    rows,
  };
}
export function admit(ctx: TurnContext, seat: Seat, message: string) {
  const root = home(ctx.dir),
    folder = join(root, "control");
  const path = join(folder, "policy.json");
  if (ctx.protected && !sandboxFixture() && !existsSync(join(root, "dossier", "risk.json")))
    throw new Error("Protected work needs a trusted risk.json declaration before dispatch.");
  const settings = limits(ctx.protected);
  if (!existsSync(path)) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const created = Date.now();
    save(path, { ...settings, runId: randomUUID(), created, deadline: created + settings.wall * 1000 });
  }
  const { policy: p, rows } = readLedger(root);
  if (Object.entries(settings).some(([k, v]) => p[k as keyof Policy] !== v))
    throw new Error("Execution policy changed. Restore the original gateway and limits.");
  if (rows.some((r) => r.status === "unresolved" && !active.has(r.id)))
    throw new Error("Unresolved previous turn. Reconcile outside Council before a fresh run.");
  if (Date.now() >= p.deadline || rows.length >= p.maxTurns)
    throw new Error("Execution deadline or turn budget reached.");
  if (rows.some((r) => r.ended && r.ended > p.deadline)) throw new Error("Past deadline.");
  const money = rows.reduce((n, r) => n + (r.receipt?.costMicroUsd ?? r.costCap ?? 0), 0);
  const tokens = rows.reduce(
    (n, r) => n + (r.receipt ? r.receipt.inputTokens + r.receipt.outputTokens : (r.tokenCap ?? 0)),
    0,
  );
  const costCap = p.maxCostMicroUsd === null ? null : Math.min(p.turnMicroUsd!, p.maxCostMicroUsd - money);
  const tokenCap = p.maxTokens === null ? null : Math.min(p.turnTokens!, p.maxTokens - tokens);
  if ((costCap !== null && costCap <= 0) || (tokenCap !== null && tokenCap <= 0))
    throw new Error("Execution spending limit reached.");
  const b: Reservation = {
    id: randomUUID(),
    runId: p.runId,
    step: ctx.step,
    contender: root === ctx.dir ? "controller" : basename(ctx.dir),
    instance: seat.instance,
    model: seat.model,
    binding: ctx.binding,
    optionsSha256: hash(JSON.stringify(seat.options)),
    promptSha256: hash(message),
    started: Date.now(),
    costCap,
    tokenCap,
  };
  const file = join(folder, String(rows.length + 1).padStart(10, "0") + ".open");
  save(file, b);
  active.add(b.id);
  let invoked = false;
  let receipt: Meter | null = null;
  let responseSha256: string | null = null;
  return {
    id: b.id,
    deadline: p.deadline,
    invoke: async <T>(request: { schema: unknown; thread: string | null }): Promise<T> => {
      if (invoked || !p.gateway || !active.has(b.id) || Date.now() >= p.deadline)
        throw new Error("Turn is unavailable.");
      invoked = true;
      const input = {
        version: 1,
        reservation: b,
        deadline: p.deadline,
        stage: ctx.stage,
        web: ctx.web,
        options: seat.options,
        message,
        schema: request.schema,
        thread: request.thread,
      };
      const response = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          process.env.COUNCIL_GATEWAY!,
          [],
          {
            timeout: Math.max(1, Math.min(p.deadline - Date.now(), 3600000)),
            maxBuffer: 8 * 1024 * 1024,
          },
          (err, out) =>
            err
              ? reject(new Error("Gateway did not return a confirmed result. Reconcile its external record."))
              : resolve(out),
        );
        child.stdin!.on("error", reject);
        child.stdin!.end(JSON.stringify(input));
      });
      const { turn, receipt: observed } = JSON.parse(response);
      checkMeter(observed, b);
      if (!turn || !identifier(turn.status) || !identifier(turn.threadId)) throw new Error("Invalid gateway response.");
      receipt = observed;
      responseSha256 = hash(JSON.stringify(turn));
      return turn;
    },
    close: (status: string) => {
      if (!active.delete(b.id)) throw new Error("Turn has already closed.");
      if (p.gateway && !receipt)
        throw new Error("Missing valid gateway receipt. Dispatch unresolved, further work blocked.");
      const ended = Date.now();
      save(file + ".closed", { id: b.id, ended, status, receipt, responseSha256 });
      if (receipt) readLedger(root);
      if (ended > p.deadline) throw new Error("Result arrived after the execution deadline.");
    },
  };
}
