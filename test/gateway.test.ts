import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:https";
import { once } from "node:events";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  cpSync,
  mkdirSync,
  symlinkSync,
  readdirSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { fill } from "./stand-in.ts";
import { unlockWritableTree } from "../lib/harness.ts";
import { activate, provision } from "../lib/gateway-setup.ts";
import { createBroker, openLedger } from "../lib/gateway-server.ts";
import { brokerCall, brokerTurn, clientSettings, health, snapshot } from "../lib/gateway-client.ts";
import { hashJson, digest, verifyResult, type Request } from "../lib/gateway-protocol.ts";
import {
  charge,
  decode,
  transmission,
  type Profile,
  type Transport,
  type Transmission,
} from "../lib/gateway-providers.ts";
import { freezeArchive, verifyArchive } from "../lib/archive.ts";
import { usage } from "../lib/control.ts";
import { object, TEXT } from "../lib/schema.ts";
import type { Seat } from "../lib/types.ts";

const root = join(import.meta.dirname, "..");
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const save = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data));
const roster = json(join(root, "seats.grok.json"));
const seats: Seat[] = [...roster.seats, roster.arbiter];
const providers = ["openai", "anthropic", "google", "xai"] as const;
const profiles: Profile[] = seats.map(({ instance, model, options }, i) => ({
  provider: providers[i],
  instance,
  model,
  options,
  revision: model,
  rateCard: "synthetic",
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
  inputLimit: 12000,
  outputLimit: 4000,
  maxOutputTokens: 4000,
  inputMicroUsdPerMillion: 2000000,
  cachedMicroUsdPerMillion: 1000000,
  outputMicroUsdPerMillion: 3000000,
}));
const sim = "PRIVATE_SYNTHETIC_BROKER_CREDENTIAL";
const canary = "DO_NOT_FORWARD_OTHER_FILES_OR_ACCOUNT_SECRETS";
const risk = {
  authority: "draft",
  recipient: "none",
  reversible: true,
  maxExposureMinor: 0,
  currency: "USD",
  language: "en",
  jurisdiction: "simulated",
  actions: [],
};
function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "gateway-test-"));
  t.after(() => {
    unlockWritableTree(dir);
    rmSync(dir, { force: true, recursive: true });
  });
  return dir;
}
function view(tx: Transmission) {
  const body = tx.body as any;
  return JSON.parse(body.input?.at(-1).content ?? body.messages?.[0].content ?? body.contents[0].parts[0].text);
}
function reply(tx: Transmission, text: string, rid = randomUUID()) {
  const model = tx.body.model ?? tx.url.pathname.split("/").at(-1)!.split(":")[0];
  if (tx.url.hostname === "api.anthropic.com")
    return {
      id: rid,
      model,
      stop_reason: "end_turn",
      content: [{ type: "text", text }],
      usage: { input_tokens: 35, cache_read_input_tokens: 15, output_tokens: 10 },
    };
  if (tx.url.hostname === "generativelanguage.googleapis.com")
    return {
      responseId: rid,
      modelVersion: model,
      candidates: [{ finishReason: "STOP", content: { parts: [{ thought: true, text: "private" }, { text }] } }],
      usageMetadata: {
        promptTokenCount: 50,
        cachedContentTokenCount: 15,
        candidatesTokenCount: 7,
        thoughtsTokenCount: 3,
        totalTokenCount: 60,
      },
    };
  return {
    id: rid,
    model,
    status: "completed",
    output: [{ type: "message", content: [{ type: "output_text", text }] }],
    usage: {
      input_tokens: 50,
      input_tokens_details: { cached_tokens: 15 },
      output_tokens: 10,
      output_tokens_details: { reasoning_tokens: 3 },
      total_tokens: 60,
    },
  };
}
async function harness(t: TestContext, transport: Transport, maxTurns = 40) {
  const dir = workspace(t);
  const { root: folder, policy } = provision(join(dir, "deployment"));
  assert.throws(() => activate(folder), /limits/);
  save(policy, { ...json(policy), maxTurns, maxTokens: 1000000, maxCostMicroUsd: 1000000, maxWallSec: 3600, profiles });
  const { server, client } = activate(folder);
  assert.throws(() => activate(folder), /replace/);
  const original = process.env;
  process.env = { ...original, OPENAI_API_KEY: sim, ANTHROPIC_API_KEY: sim, GEMINI_API_KEY: sim, XAI_API_KEY: sim };
  const service = createBroker(server, transport);
  process.env = original;
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  t.after(async () => {
    if (service.listening) await new Promise<void>((done) => service.close(() => done()));
  });
  const port = (service.address() as { port: number }).port;
  save(client, { ...json(client), url: "https://127.0.0.1:" + port });
  const cfg = clientSettings(client);
  const created = Date.now();
  const request = (): Request => ({
    version: 1,
    policyHash: cfg.trust.policyHash,
    thread: null,
    schema: object({ answer: TEXT }),
    message: "Review only the attached text.",
    web: false,
    options: profiles[0].options,
    files: [
      { name: "dossier/INDEX.md", text: "Context ID: test" },
      { name: "dossier/case.md", text: "public example" },
      { name: "dossier/risk.json", text: JSON.stringify(risk) },
    ],
    reservation: {
      id: randomUUID(),
      runId: randomUUID(),
      contender: "a",
      step: "step1",
      seatId: "gpt",
      instance: profiles[0].instance,
      model: profiles[0].model,
      costCap: 36000,
      tokenCap: 16000,
      started: created,
      binding: hashJson("bound"),
      promptSha256: digest("Review only the attached text."),
      optionsSha256: hashJson(profiles[0].options),
    },
    caps: { created, deadline: created + 300000, maxTokens: 80000, maxTurns: 4, maxCostMicroUsd: 200000 },
  });
  return { dir, server, service, client, cfg, request };
}

test("all four native request formats disable tools, use pinned hosts and reconcile cached and reasoning usage", async (t) => {
  const { request } = await harness(t, async () => {
    throw Error("No network");
  });
  const hosts = ["api.openai.com", "api.anthropic.com", "generativelanguage.googleapis.com", "api.x.ai"];
  for (const [i, p] of profiles.entries()) {
    const q = request();
    q.options = p.options;
    const tx = transmission(p, q, [], sim);
    assert.equal(tx.url.hostname, hosts[i]);
    assert.equal(tx.url.protocol, "https:");
    assert.equal(tx.body.tools, undefined);
    assert.ok(!JSON.stringify(tx.body).includes(sim));
    assert.equal(
      tx.body.max_tokens ?? tx.body.max_output_tokens ?? (tx.body.generationConfig as any).maxOutputTokens,
      4000,
    );
    const data = reply(tx, '{"answer":"ok"}');
    const { turn, receipt: m } = decode(p, q, data);
    assert.equal(turn.status, "completed");
    assert.deepEqual(turn.output, { answer: "ok" });
    assert.deepEqual(
      [m.inputTokens, m.outputTokens, m.cachedInputTokens, m.reasoningTokens, m.costMicroUsd],
      [50, 10, 15, i === 1 ? null : 3, 115],
    );
    assert.throws(
      () => decode(p, q, { ...data, model: "silent-substitution", modelVersion: "silent-substitution" }),
      /revision/,
    );
    assert.throws(() => decode(p, q, { ...data, usage: {}, usageMetadata: {} }));
    assert.equal(decode(p, q, reply(tx, '{"wrong":true}')).turn.status, "failed");
  }
  assert.equal(
    charge(
      { ...profiles[0], inputMicroUsdPerMillion: 1 },
      { inputTokens: 1, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: null },
    ),
    1,
  );
});

test("TLS pins, policy, single-use reservations, private history, signed outputs and usage survive restart", async (t) => {
  const calls: Transmission[] = [];
  const { request, client, cfg, server, service } = await harness(t, async (tx) => {
    calls.push(tx);
    return reply(tx, '{"answer":"prior-sensitive-answer"}');
  });
  assert.equal((await health(client)).sequence, 1);
  const q = request();
  const other = provision(join(workspace(t), "different"));
  const otherDir = join(other.root, "controller");
  const foreign = {
    ...cfg,
    key: readFileSync(join(otherDir, "client.key")),
    cert: readFileSync(join(otherDir, "client.pem")),
  };
  await assert.rejects(brokerTurn(foreign, q), /authenticated/);
  const wrongServer = {
    ...cfg,
    server: new (await import("node:crypto")).X509Certificate(readFileSync(join(otherDir, "server.pem"))),
  };
  await assert.rejects(brokerTurn(wrongServer, q), /authenticated/);
  for (const invalid of [
    { web: true },
    { policyHash: "0".repeat(64) },
    { options: { effort: "low" } },
    { files: [...q.files, { name: "papers/../answer.json", text: "private" }] },
    { message: "altered" },
    { caps: { ...q.caps, deadline: Date.now() - 10 } },
    { reservation: { ...q.reservation, tokenCap: 15999 } },
    { reservation: { ...q.reservation, costCap: 35999 } },
    { reservation: { ...q.reservation, model: "gpt-other" } },
    { files: q.files.map((f) => (f.name.endsWith("case.md") ? { ...f, text: "x".repeat(12000) } : f)) },
    {
      files: q.files.map((f) =>
        f.name.endsWith("risk.json") ? { ...f, text: JSON.stringify({ ...risk, recipient: "unknown" }) } : f,
      ),
    },
  ]) {
    await assert.rejects(brokerTurn(cfg, { ...q, ...invalid } as Request));
  }
  assert.equal(calls.length, 0);
  const result = await brokerTurn(cfg, q);
  assert.throws(
    () =>
      verifyResult(
        cfg.trust,
        q.reservation,
        { ...result.receipt, costMicroUsd: 0 },
        hashJson(result.turn),
        result.proof,
      ),
    /match/,
  );
  assert.throws(() => verifyResult(cfg.trust, q.reservation, result.receipt, hashJson({}), result.proof), /match/);
  await assert.rejects(brokerTurn(cfg, q), /Duplicate/);
  const next = {
    ...q,
    thread: result.turn.threadId,
    reservation: { ...q.reservation, id: randomUUID(), step: "second" },
  };
  for (const patch of [{ seatId: "other" }, { runId: "other" }, { contender: "other" }])
    await assert.rejects(brokerTurn(cfg, { ...next, reservation: { ...next.reservation, ...patch } }), /foreign/);
  await brokerTurn(cfg, next);
  assert.equal(calls.length, 2);
  assert.equal(view(calls[1]).earlierWork[0].submission.answer, "prior-sensitive-answer");
  await assert.rejects(brokerTurn(cfg, { ...next, reservation: { ...next.reservation, id: randomUUID() } }), /used/);
  await new Promise<void>((done) => service.close(() => done()));
  const ledger = openLedger(server, "audit");
  assert.deepEqual(ledger.status().totals, { cost: 230, tokens: 120, turns: 2 });
  assert.equal(ledger.status().sequence, 5);
  ledger.close();
  const bytes = readFileSync(join(server, "ledger.sqlite"));
  for (const secret of ["prior-sensitive-answer", sim, "Review only the attached text."])
    assert.ok(!bytes.includes(secret));
  const db = new DatabaseSync(join(server, "ledger.sqlite"));
  assert.throws(() => db.exec("DELETE FROM records"), /append only/);
  db.exec("DROP TRIGGER immutable_update; UPDATE records SET history='tamper' WHERE seq=3");
  db.close();
  assert.throws(() => openLedger(server, "audit"), /changed/i);
});

test("concurrent admissions across runs never spend the same reserved funds; known malformed answers stay billed", async (t) => {
  let count = 0;
  const { cfg, request, client } = await harness(
    t,
    async (tx) => {
      count++;
      return reply(tx, "not JSON");
    },
    1,
  );
  const outcomes = await Promise.allSettled([brokerTurn(cfg, request()), brokerTurn(cfg, request())]);
  assert.equal(count, 1);
  const results = outcomes.filter((x) => x.status === "fulfilled");
  assert.equal(results.length, 1);
  assert.equal(results[0].value.turn.status, "failed");
  assert.deepEqual((await health(client)).totals, { cost: 115, tokens: 60, turns: 1 });
});

test("lost provider replies put the ledger on hold across restarts and retain worst-case exposure", async (t) => {
  const { cfg, request, server } = await harness(t, async () => {
    throw Error("unconfirmed");
  });
  await assert.rejects(brokerTurn(cfg, request()), /Reconcile/);
  await assert.rejects(brokerTurn(cfg, request()), /blocked/);
  const ledger = openLedger(server, "audit");
  assert.equal(ledger.status().blocked, true);
  assert.equal(ledger.status().unresolved.length, 1);
  assert.deepEqual(ledger.status().totals, { cost: 36000, tokens: 16000, turns: 1 });
  ledger.close();
});

test("restricted text views exclude binaries, secrets, scripts and links", (t) => {
  const dir = workspace(t);
  for (const d of ["dossier", "papers", "scratch", "dossier/originals"]) mkdirSync(join(dir, d));
  for (const f of ["scratch/notes", "verify-script.mjs", "dossier/originals/raw.pdf"])
    writeFileSync(join(dir, f), canary);
  writeFileSync(join(dir, "dossier/case.md"), "public", { mode: 0o444 });
  for (const d of ["dossier", "papers"]) chmodSync(join(dir, d), 0o555);
  assert.deepEqual(snapshot(dir), [{ name: "dossier/case.md", text: "public" }]);
  chmodSync(join(dir, "papers"), 0o755);
  symlinkSync(join(dir, "scratch/notes"), join(dir, "papers/hidden.md"));
  chmodSync(join(dir, "papers"), 0o555);
  assert.throws(() => snapshot(dir));
});

test("real Council CLI through the HTTPS broker exercises four families, independent selector, reversed judge and external archive seal", async (t) => {
  const calls: Transmission[] = [];
  const { dir, cfg, client } = await harness(t, async (tx) => {
    calls.push(tx);
    const data = view(tx);
    const context = data.files
      .find((f: { name: string }) => f.name === "dossier/INDEX.md")
      .text.match(/Context ID:\s*(\S+)/)[1];
    const output = fill(data.outputSchema, (k) =>
      k === "contextId" ? context : k === "ranking" ? data.outputSchema.properties.ranking.items.enum : undefined,
    );
    return reply(tx, JSON.stringify(output));
  });
  const project = join(dir, "project");
  mkdirSync(project);
  for (const f of ["bin", "lib", "package.json", "seats.grok.json"])
    cpSync(join(root, f), join(project, f), { recursive: true });
  symlinkSync(join(root, "node_modules"), join(project, "node_modules"));
  const work = join(project, "cases/sample");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "case.md"), "# Trial\n\n## Task\nCompare two hypothetical layouts.\n");
  save(join(work, "risk.json"), risk);
  save(join(work, "private-reference.json"), { value: canary });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: dir,
    COUNCIL_MAX_TURNS: "40",
    COUNCIL_GATEWAY: client,
    COUNCIL_SANDBOX_DIR: join(dir, "neutral"),
    COUNCIL_MAX_COST_MICRO_USD: "500000",
    COUNCIL_TURN_MICRO_USD: "40000",
    COUNCIL_MAX_TOKENS: "400000",
    COUNCIL_TURN_TOKENS: "20000",
    COUNCIL_MAX_WALL_SEC: "600",
    COUNCIL_NOTIFICATIONS: "off",
    T3CODE_CLI_PATH: "/no/provider/CLI",
  };
  const cli = (...args: string[]) =>
    promisify(execFile)(process.execPath, [join(project, "bin/council.ts"), ...args], { env, cwd: project });
  await assert.rejects(cli("gateway-connect", "--dry-run"), /preview/);
  const connection = JSON.parse((await cli("gateway-connect")).stdout);
  assert.ok(!readFileSync(connection.path, "utf8").includes(sim));
  for (const name of Object.keys(env))
    if (name.startsWith("COUNCIL_") && name !== "COUNCIL_SANDBOX_DIR") delete env[name];
  assert.equal(JSON.parse((await cli("gateway-check")).stdout).sequence, 1);
  env.COUNCIL_MAX_TURNS = "41";
  await assert.rejects(cli("gateway-check"), /conflicts/);
  delete env.COUNCIL_MAX_TURNS;
  await cli(
    "benchmark",
    "sample",
    "--methods",
    "solo,independent",
    "--solo",
    "gpt",
    "--rotation",
    "strict",
    "--reviewers",
    "2",
    "--holdout",
    "--rotation-index",
    "1",
    "--seats-file",
    "seats.grok.json",
    "--no-auto-resume",
  );
  const bench = join(work, "benchmarks", readdirSync(join(work, "benchmarks"))[0]);
  assert.equal(calls.length, 6);
  assert.equal(new Set(calls.map((c) => c.url.hostname)).size, 4);
  assert.deepEqual(
    calls.map((tx) => view(tx).files.filter((f: { name: string }) => f.name.startsWith("papers/")).length).sort(),
    [0, 0, 0, 1, 1, 1],
  );
  for (const c of calls)
    for (const secret of [sim, canary, dir, "verify-", "council-stage-"])
      assert.ok(!JSON.stringify(c.body).includes(secret), secret);
  const bill = usage(bench);
  assert.deepEqual([bill.providerRequests, bill.tokens, bill.costMicroUsd], [6, 360, 690]);
  assert.equal((await health(client)).sealed, 1);
  assert.equal(JSON.parse((await cli("verify-archive", bench)).stdout).digest, verifyArchive(bench));
  await cli("attest-archive", bench);
  await assert.rejects(
    brokerCall(
      cfg,
      "seal",
      { runId: bill.policy.runId, archiveHash: hashJson("other"), receipts: [hashJson("other")] },
      Date.now() + 5000,
    ),
    /different archive/,
  );
  // A late judge mismatch must cost nothing, even if every author is eligible.
  save(join(project, "unapproved.json"), { ...roster, arbiter: { ...roster.arbiter, model: "grok-unapproved" } });
  await assert.rejects(
    cli(
      "benchmark",
      "sample",
      "--methods",
      "solo,independent",
      "--solo",
      "gpt",
      "--rotation",
      "strict",
      "--reviewers",
      "2",
      "--holdout",
      "--rotation-index",
      "1",
      "--seats-file",
      "unapproved.json",
      "--no-auto-resume",
    ),
    /cannot admit seat grok/,
  );
  assert.equal(calls.length, 6);
  const seal = join(bench, "gateway-seal.json");
  const saved = json(seal);
  saved.event.data.archiveHash = "0".repeat(64);
  save(seal, saved);
  assert.throws(() => verifyArchive(bench), /signature/);
  // A fresh local manifest must never replace pinned broker evidence.
  const stripped = join(dir, "stripped");
  mkdirSync(stripped);
  save(join(stripped, "result.json"), { fake: true });
  freezeArchive(stripped);
  await assert.rejects(cli("verify-archive", stripped), /Missing gateway records/);
  await assert.rejects(cli("attest-archive", stripped), /without gateway evidence/);
});

test("release launcher authenticates over TLS and exposes a verifiable ledger without provider traffic", async (t) => {
  const { root: folder, policy } = provision(join(workspace(t), "private"));
  save(policy, { ...json(policy), maxTurns: 1, maxCostMicroUsd: 36000, maxTokens: 16000, profiles: [profiles[0]] });
  const { server, client } = activate(folder);
  const env = { PATH: process.env.PATH, OPENAI_API_KEY: sim };
  const child = spawn(join(root, "bin/serve-gateway"), [server, "127.0.0.1", "0"], { env, timeout: 20000 });
  const done = once(child, "close");
  try {
    let msg = "";
    for await (const chunk of child.stdout) {
      msg += chunk;
      if (msg.endsWith("}\n")) break;
    }
    const endpoint = JSON.parse(msg).listening;
    assert.equal(endpoint.address, "127.0.0.1");
    save(client, { ...json(client), url: "https://127.0.0.1:" + endpoint.port });
    const run = (op: string, file: string) =>
      promisify(execFile)(process.execPath, [join(root, "bin/council-gateway.ts"), op, file], { env });
    const status = JSON.parse((await run("check", client)).stdout);
    assert.equal(status.totals.turns, 0);
    assert.equal(status.head, JSON.parse((await run("audit", server)).stdout).head);
    const entry = JSON.parse((await run("export", server)).stdout);
    assert.equal(entry.event.kind, "init");
    assert.equal(hashJson(entry), status.head);
  } finally {
    child.kill();
    await done;
  }
});

test("commissioning exercises the real HTTPS transport against a loopback provider without real credentials", async (t) => {
  // The production executable cannot change provider origins. Only this test process
  // replaces the destination after checking which provider the adapter selected.
  const run = promisify(execFile);
  const loop = provision(join(workspace(t), "loopback"));
  const tls = join(loop.root, "broker");
  let seen = 0;
  const upstream = createServer(
    { cert: readFileSync(join(tls, "server.pem")), key: readFileSync(join(tls, "server.key")) },
    async (req, res) => {
      seen++;
      const chunks: Buffer[] = [];
      for await (const part of req) chunks.push(part);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const files = JSON.parse(body.input[1].content).files;
      const answer = files
        .find((f: { name: string }) => f.name === "dossier/case.md")
        .text.trim()
        .split("\n")
        .at(-1);
      assert.equal(req.headers.authorization, "Bearer " + sim);
      assert.equal(req.url, "/v1/responses");
      assert.equal(body.store, false);
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify(
          reply({ body, url: new URL("https://api.openai.com"), headers: {} }, JSON.stringify({ answer })),
        ),
      );
    },
  );
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => {
    upstream.close();
  });
  const addr = "https://127.0.0.1:" + (upstream.address() as { port: number }).port;
  const { client } = await harness(t, async (tx) => {
    assert.equal(tx.url.origin, "https://api.openai.com");
    const child = `import {send} from "./lib/gateway-providers.ts";
      const payload=JSON.parse(process.argv[1]);
      payload.url=new URL(payload.url);
      console.log(JSON.stringify(await send(payload,AbortSignal.timeout(5000))));`;
    const r = await run(
      process.execPath,
      ["--input-type=module", "-e", child, JSON.stringify({ ...tx, url: addr + tx.url.pathname })],
      { cwd: root, env: { NODE_EXTRA_CA_CERTS: join(tls, "ca.pem") } },
    );
    return JSON.parse(r.stdout);
  });
  const probe = (cap: string) =>
    run(process.execPath, [join(root, "bin/council-gateway.ts"), "probe", client, "0", cap]);
  await assert.rejects(probe("1"));
  assert.equal(seen, 0);
  const result = JSON.parse((await probe("36000")).stdout);
  assert.equal(seen, 1);
  assert.equal(result.passed, true);
  assert.equal(result.costMicroUsd, 115);
  assert.equal(result.providerRequests, 1);
  assert.equal(result.digest, verifyArchive(result.directory));
});

test("overlapping requests cannot overbook a run and provider request IDs cannot be reused", async (t) => {
  let unblock!: () => void, entered!: () => void;
  const pending = new Promise<void>((r) => {
    unblock = r;
  });
  const started = new Promise<void>((r) => {
    entered = r;
  });
  const id = randomUUID();
  let calls = 0;
  const { cfg, request, client } = await harness(t, async (tx) => {
    calls++;
    entered();
    await pending;
    return reply(tx, '{"answer":"ok"}', id);
  });
  const q = request();
  q.caps.maxCostMicroUsd = 36000;
  const one = brokerTurn(cfg, q);
  await started;
  const duplicate = { ...q, reservation: { ...q.reservation, id: randomUUID() } };
  try {
    await assert.rejects(brokerTurn(cfg, duplicate), /ceiling/);
    assert.equal(calls, 1);
  } finally {
    unblock();
  }
  await one;
  await assert.rejects(brokerTurn(cfg, request()), /Reconcile/);
  await assert.rejects(health(client), /unreconciled/);
});

test("a crash with a pending reservation blocks a restarted writer and a missing ledger never resets a budget", async (t) => {
  const { server, service, request } = await harness(t, async () => {
    throw Error("unreachable");
  });
  await new Promise<void>((done) => service.close(() => done()));
  const writer = openLedger(server, "serve");
  writer.reserve(request(), profiles[0], hashJson("synthetic"));
  writer.close();
  const resumed = openLedger(server, "serve");
  assert.equal(resumed.status().blocked, true);
  assert.throws(() => resumed.reserve(request(), profiles[0], hashJson("synthetic")), /blocked/);
  resumed.close();
  rmSync(join(server, "ledger.sqlite"));
  assert.throws(() => openLedger(server, "serve"), /ENOENT/);
});
