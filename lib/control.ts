// The controller enforces turn admission. Only a separate, operator-controlled
// worker can enforce isolation and stop real provider charges during a turn.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { denialMessage, type AdmissionDenial } from "./gateway-admission.ts";
import type { Funding } from "./gateway-funding.ts";
import type { Seat } from "./types.ts";
import { envelope, route } from "./gateway-providers.ts";
import { brokerMode, brokerTurn, clientSettings, health, snapshot } from "./gateway-client.ts";
import { hashJson, verifyResult, type Proof, type Trust } from "./gateway-protocol.ts";

type Policy = {
  runId: string;
  created: number;
  wall: number;
  deadline: number;
  maxTurns: number;
  gateway: string | null;
  broker?: Trust;
  maxCostMicroUsd: number | null;
  turnMicroUsd: number | null;
  maxTokens: number | null;
  turnTokens: number | null;
};
export type Reservation = {
  seatId: string;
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
  reasoningTokens: number | null;
  provider?: string;
  costBasis?: "rate_card" | "no_generation";
  admissionDenied?: AdmissionDenial;
  funding?: Funding;
  profileSha256?: string;
  costMicroUsd: number;
};
type Close = {
  proof?: Proof;
  id: string;
  ended: number;
  status: string;
  receipt: Meter | null;
  responseSha256: string | null;
};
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
  const broker = gateway && brokerMode(gateway) ? clientSettings(gateway) : undefined;
  return {
    ...(broker ? { broker: broker.trust } : {}),
    gateway: broker?.identity ?? (gateway ? hash(gateway + ":" + hash(readFileSync(gateway))) : null),
    maxCostMicroUsd,
    turnMicroUsd,
    maxTokens,
    turnTokens,
    maxTurns,
    wall,
  };
}
// launchd and systemd do not inherit an interactive shell's environment.
// Persist only a pinned client path and explicit limits, scoped to this checkout.
const settingsPath = (root: string) => join(homedir(), ".council", "profiles", hash(realpathSync(root)) + ".json");
const budgetFields = ["MAX_COST_MICRO_USD", "TURN_MICRO_USD", "MAX_TOKENS", "TURN_TOKENS", "MAX_TURNS", "MAX_WALL_SEC"];
export async function connectBroker(root: string) {
  const file = process.env.COUNCIL_GATEWAY;
  if (!file || !brokerMode(file)) throw new Error("Set COUNCIL_GATEWAY to the absolute client.json path.");
  const cfg = clientSettings(file);
  const values = Object.fromEntries(budgetFields.map((k) => [k, limit(k)]));
  if (!Object.values(values).every(Boolean)) throw new Error("Set all six explicit gateway limits before connecting.");
  const settings = limits(true);
  if (settings.wall > cfg.terms.maxWallSec) throw new Error("Wall limit exceeds broker policy.");
  const status = await health(file);
  if (
    !status.profiles.some(
      (p) =>
        p.maximum.cost <= Math.min(settings.turnMicroUsd!, settings.maxCostMicroUsd!) &&
        p.maximum.tokens <= Math.min(settings.turnTokens!, settings.maxTokens!),
    )
  )
    throw new Error("No approved profile fits your limits.");
  const path = settingsPath(root);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  save(path, { version: 1, file, identity: cfg.identity, values });
  return { path, limits: values, policyHash: status.policyHash };
}

export function loadConnection(root: string) {
  const path = settingsPath(root);
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isFile() || st.nlink !== 1 || st.mode & 0o077 || st.uid !== process.getuid?.())
    throw new Error("Unsafe controller settings.");
  const stored = load<{ version: number; file: string; identity: string; values: Record<string, number> }>(path);
  if (
    stored.version !== 1 ||
    !brokerMode(stored.file) ||
    clientSettings(stored.file).identity !== stored.identity ||
    (process.env.COUNCIL_GATEWAY !== undefined && process.env.COUNCIL_GATEWAY !== stored.file)
  )
    throw new Error("Gateway changed. Check the enrolled controller profile at " + path);
  for (const key of budgetFields) {
    const n = stored.values[key];
    const supplied = limit(key);
    if (!valid(n) || !n || (supplied !== null && supplied !== n))
      throw new Error("Execution limit conflicts with the enrolled controller profile at " + path);
    process.env["COUNCIL_" + key] = String(n);
  }
  process.env.COUNCIL_GATEWAY = stored.file;
}

// Check every planned role before paying the first participant. Dispatch
// still rechecks the exact request, current limits, expiry and ledger balance.
export async function preflightProfiles(seats: Seat[], web = false, requireMetered = false) {
  if (!brokerMode()) return;
  if (web) throw new Error("The text gateway cannot run a web-enabled assignment.");
  const { terms } = clientSettings(process.env.COUNCIL_GATEWAY!);
  const caps = limits(true);
  if (caps.wall > terms.maxWallSec) throw new Error("Execution window exceeds gateway policy.");
  const costCap = Math.min(caps.turnMicroUsd!, caps.maxCostMicroUsd!);
  const tokenCap = Math.min(caps.turnTokens!, caps.maxTokens!);
  const status = await health(process.env.COUNCIL_GATEWAY!);
  for (const { instance, model, options, id } of seats) {
    try {
      const profile = route(terms.profiles, { reservation: { instance, model, costCap, tokenCap }, options });
      if (requireMetered && profile.funding === "chatgpt-plan")
        throw new Error("This study requires metered API costs. ChatGPT plan usage has no cash cost receipt.");
      if (profile.funding === "chatgpt-plan" && status.chatGptReady !== true)
        throw new Error("Refresh the approved ChatGPT plan session before running this seat.");
      const paused = status.providerPauses?.[profile.funding ?? profile.provider];
      if (paused) throw new Error(denialMessage(paused));
      if (profile.funding && (status.funding?.[profile.funding]?.remaining ?? 0) < envelope(profile).cost)
        throw new Error("Included-usage allowance cannot cover this request. Reconcile the provider balance.");
    } catch (err) {
      throw new Error("Gateway cannot admit seat " + id + ". " + (err as Error).message);
    }
  }
}

function checkMeter(r: Meter, b: Reservation, signed = false) {
  if (
    !r ||
    !["metered", "subscription"].includes(r.billingBasis) ||
    !identifier(r.rateCard) ||
    r.id !== b.id ||
    !identifier(r.auditId) ||
    !identifier(r.revision) ||
    !Array.isArray(r.requestIds) ||
    (!r.requestIds.length && !(signed && r.admissionDenied)) ||
    (r.admissionDenied !== undefined &&
      (!signed ||
        r.costBasis !== "no_generation" ||
        r.actualModel !== "not-executed" ||
        r.requestIds.length > 1 ||
        r.inputTokens !== 0 ||
        r.outputTokens !== 0 ||
        r.costMicroUsd !== 0)) ||
    !r.requestIds.every(identifier) ||
    r.isolated !== true ||
    r.enforced !== true ||
    (signed ? r.actualModel !== r.revision : r.actualModel !== b.model) ||
    ![r.inputTokens, r.outputTokens, r.cachedInputTokens, r.costMicroUsd].every(valid) ||
    r.cachedInputTokens > r.inputTokens ||
    (r.reasoningTokens !== null && (!valid(r.reasoningTokens) || r.reasoningTokens > r.outputTokens)) ||
    r.costMicroUsd > (b.costCap ?? -1) ||
    r.inputTokens + r.outputTokens > (b.tokenCap ?? -1)
  )
    throw new Error("Invalid isolation, model, budget or provider usage receipt. Reconcile with the gateway.");
}
const home = (dir: string) => (basename(dirname(dir)) === "contenders" ? dirname(dirname(dir)) : dir);
function readLedger(root: string) {
  const folder = join(root, "control");
  const policy = load<Policy>(join(folder, "policy.json"));
  if (
    brokerMode() &&
    (!policy.broker || hashJson(policy.broker) !== hashJson(clientSettings(process.env.COUNCIL_GATEWAY!).trust))
  ) {
    throw new Error("Execution records do not match the configured gateway.");
  }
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
        checkMeter(c.receipt, b, !!policy.broker);
        if (policy.broker) {
          if (!c.proof || !c.responseSha256 || c.status !== c.proof.event.data.status)
            throw new Error("Missing gateway proof or changed disposition.");
          verifyResult(policy.broker, b, c.receipt, c.responseSha256, c.proof);
        }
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
    costMicroUsd:
      complete && measured.every((r) => r.receipt!.funding !== "chatgpt-plan")
        ? measured.reduce((n, r) => n + r.receipt!.costMicroUsd, 0)
        : null,
    ...(measured.some((r) => r.receipt!.funding)
      ? {
          rateCardCostMicroUsd: complete ? measured.reduce((n, r) => n + r.receipt!.costMicroUsd, 0) : null,
        }
      : {}),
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
  const gateway = process.env.COUNCIL_GATEWAY;
  const client = gateway && brokerMode(gateway) ? clientSettings(gateway) : undefined;
  let files;
  if (client) {
    if (ctx.web || !ctx.stage || !ctx.binding)
      throw new Error("The text gateway needs a staged and bound request without web access.");
    files = snapshot(ctx.stage);
    if (!files.some((f) => f.name === "dossier/risk.json")) throw new Error("Gateway requires a trusted risk.json.");
    message = message.replaceAll(ctx.stage, "/workspace");
  }
  const view = files;
  if (!existsSync(path)) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const created = Date.now();
    save(path, { ...settings, runId: randomUUID(), created, deadline: created + settings.wall * 1000 });
  }
  const { policy: p, rows } = readLedger(root);
  if (Object.entries(settings).some(([k, v]) => hashJson(p[k as keyof Policy] ?? null) !== hashJson(v)))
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
    seatId: seat.id,
    instance: seat.instance,
    model: seat.model,
    binding: ctx.binding,
    optionsSha256: hash(JSON.stringify(seat.options)),
    promptSha256: hash(message),
    started: Date.now(),
    costCap,
    tokenCap,
  };
  if (client) {
    if (p.wall > client.terms.maxWallSec) throw new Error("Execution window exceeds gateway policy.");
    route(client.terms.profiles, { reservation: b, options: seat.options });
  }
  const file = join(folder, String(rows.length + 1).padStart(10, "0") + ".open");
  save(file, b);
  active.add(b.id);
  let proof: Proof | undefined;
  let invoked = false;
  let receipt: Meter | null = null;
  let responseSha256: string | null = null;
  return {
    id: b.id,
    deadline: p.deadline,
    invoke: async <T>(request: { schema: Record<string, unknown>; thread: string | null }): Promise<T> => {
      if (invoked || !p.gateway || !active.has(b.id) || Date.now() >= p.deadline)
        throw new Error("Turn is unavailable.");
      invoked = true;
      if (client && view) {
        const {
          turn,
          receipt: observed,
          proof: ack,
        } = await brokerTurn(client, {
          version: 1,
          policyHash: client.trust.policyHash,
          reservation: b,
          caps: {
            created: p.created,
            deadline: p.deadline,
            maxTurns: p.maxTurns,
            maxTokens: p.maxTokens!,
            maxCostMicroUsd: p.maxCostMicroUsd!,
          },
          files: view,
          message,
          options: seat.options,
          thread: request.thread,
          schema: request.schema,
          web: false,
        });
        checkMeter(observed, b, true);
        receipt = observed;
        proof = ack;
        responseSha256 = hashJson(turn);
        return turn as T;
      }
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
          gateway!,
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
      save(file + ".closed", { id: b.id, ended, status, receipt, responseSha256, proof });
      if (receipt) readLedger(root);
      if (ended > p.deadline) throw new Error("Result arrived after the execution deadline.");
    },
  };
}
