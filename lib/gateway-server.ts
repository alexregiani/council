import { denialMessage, UpstreamDenial, type AdmissionDenial } from "./gateway-admission.ts";
import { createServer } from "node:https";
import { createPrivateKey, randomUUID, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseExposure } from "./exposure.ts";
import { credential } from "./gateway-client.ts";
import {
  chatGptFiles,
  creditIdentity,
  creditKey,
  isFunding,
  parsePlanSession,
  planIdentity,
  type Funding,
} from "./gateway-funding.ts";
import { Ledger, validateTerms, type Terms } from "./gateway-ledger.ts";
import {
  BODY_LIMIT,
  bounded,
  digest,
  hashJson,
  hex,
  id,
  positive,
  Refusal,
  requireThat,
  type Request,
  type Seal,
} from "./gateway-protocol.ts";
import { decode, keyNames, route, send, transmission, type Profile, type Transport } from "./gateway-providers.ts";

export function validateRequest(q: Request) {
  const b = q?.reservation;
  requireThat(
    q?.version === 1 &&
      q.web === false &&
      b &&
      [b.runId, b.id, b.contender, b.step, b.seatId, b.model, b.instance].every(id) &&
      [b.costCap, b.tokenCap, b.started].every(positive) &&
      hex(b.binding) &&
      typeof q.message === "string" &&
      !!q.message.trim() &&
      digest(q.message) === b.promptSha256 &&
      q.options &&
      hashJson(q.options) === b.optionsSha256 &&
      q.schema?.type === "object" &&
      q.schema.properties &&
      (q.thread === null || id(q.thread)) &&
      q.caps &&
      Array.isArray(q.files) &&
      q.files.length <= 4096,
    "Invalid turn, options, prompt, schema or web access requested.",
  );
  const names = new Set<string>();
  for (const f of q.files) {
    requireThat(
      typeof f.name === "string" &&
        typeof f.text === "string" &&
        !names.has(f.name) &&
        /^(?:dossier\/(?:case\.md|INDEX\.md|risk\.json|files\/.+)|papers\/[^/]+\.md)$/.test(f.name) &&
        !f.name.split("/").some((p) => !p || p.startsWith(".") || /[\\\x00-\x1f]/.test(p)),
      "Unapproved file in participant view.",
    );
    names.add(f.name);
  }
  requireThat(
    names.has("dossier/case.md") && names.has("dossier/INDEX.md") && names.has("dossier/risk.json"),
    "Gateway requires the complete staged brief, index and risk declaration.",
  );
  let risk;
  try {
    risk = parseExposure(q.files.find((f) => f.name === "dossier/risk.json")!.text);
  } catch {
    throw new Refusal("Invalid exposure declaration.");
  }
  requireThat(
    risk.maxExposureMinor !== null && risk.recipient !== "unknown" && risk.authority !== "unknown",
    "Unresolved exposure declaration.",
  );
}

export function readTerms(dir: string): Terms {
  return JSON.parse(readFileSync(join(dir, "policy.json"), "utf8"));
}

export function openLedger(dir: string, mode: "init" | "serve" | "audit") {
  const terms = readTerms(dir);
  const publicKey = new X509Certificate(readFileSync(join(dir, "server.pem"))).publicKey;
  const file = join(dir, "ledger.sqlite");
  if (mode === "audit") return new Ledger(file, terms, publicKey);
  validateTerms(terms);
  const key = credential(dir, "storage.key");
  const signer = createPrivateKey(credential(dir, "server.key"));
  requireThat(key.length === 32, "Invalid private history key.");
  return new Ledger(file, terms, publicKey, { signer, key, init: mode === "init" });
}

function brokerCredential(dir: string, terms: Terms, provider: keyof typeof keyNames, source?: Funding) {
  if (source === "chatgpt-plan") {
    const session = parsePlanSession(credential(dir, chatGptFiles.session).toString("utf8"));
    requireThat(
      planIdentity(session) === terms.funding?.[source]?.credentialSha256 && session.expiresAt > Date.now() + 5000,
      "ChatGPT plan session expired or does not match the approved account.",
    );
    return session.accessToken;
  }
  if (isFunding(source)) {
    const key = creditKey(source);
    requireThat(
      creditIdentity(terms.ledgerId, source, key) === terms.funding?.[source]?.credentialSha256,
      "Credit API key does not match the approved account.",
    );
    return key;
  }
  const key = process.env[keyNames[provider]];
  requireThat(key && !/\s/.test(key), "Missing broker credential " + keyNames[provider] + ".");
  return key;
}

function rejected(p: Profile, q: Request, denial: AdmissionDenial, requestId?: string) {
  return {
    turn: { threadId: randomUUID(), status: "failed" as const, error: denialMessage(denial) },
    receipt: {
      id: q.reservation.id,
      auditId: randomUUID(),
      requestIds: requestId ? [requestId] : [],
      isolated: true as const,
      enforced: true as const,
      actualModel: "not-executed",
      revision: "not-executed",
      billingBasis: p.funding === "chatgpt-plan" ? ("subscription" as const) : ("metered" as const),
      rateCard: p.rateCard,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: null,
      provider: p.provider,
      costBasis: "no_generation" as const,
      costMicroUsd: 0,
      ...(p.funding ? { funding: p.funding } : {}),
      profileSha256: hashJson(p),
      admissionDenied: denial,
    },
  };
}

async function dispatch(
  terms: Terms,
  ledger: Ledger,
  q: Request,
  transport: Transport,
  keyFor: (p: Profile) => string,
) {
  validateRequest(q);
  const p = route(terms.profiles, q);
  const key = keyFor(p);
  const history = ledger.history(q);
  const tx = transmission(p, q, history, key);
  const wire = JSON.stringify(tx.body);
  const bytes = Buffer.byteLength(wire);
  // Use a conservative text-size admission filter in addition to reserving the
  // entire approved provider envelope. No tokenizer estimate releases budget.
  requireThat(
    bytes <= BODY_LIMIT && bytes + 1024 <= p.inputLimit,
    "Payload exceeds the approved text envelope. Refusing before dispatch.",
  );
  ledger.reserve(q, p, digest(wire));
  try {
    const paused = ledger.pause(p);
    if (paused) return ledger.finish(q, rejected(p, q, paused), history, { locallyPaused: true });
    const stop = Math.min(q.caps.deadline, Date.parse(p.expiresAt), Date.now() + terms.timeoutMs);
    requireThat(stop > Date.now(), "Deadline reached before transport.");
    const signal = AbortSignal.timeout(stop - Date.now());
    const raw = await transport(tx, signal).catch((error) => {
      if (error instanceof UpstreamDenial) return error;
      throw error;
    });
    if (raw instanceof UpstreamDenial)
      return ledger.finish(q, rejected(p, q, raw.reason, raw.requestId), history, { denial: raw.reason });
    const result = decode(p, q, raw);
    if (signal.aborted || Date.now() > stop)
      result.turn = { threadId: result.turn.threadId, status: "failed", error: "Response after deadline." };
    return ledger.finish(q, result, history, raw);
  } catch {
    ledger.unknown(q);
    throw new Error("Unreconciled upstream request.");
  }
}

// Tests supply an in-process provider double at this seam. The executable has
// no fixture flag, URL override, proxy, credential forwarding or offline pass.
export function createBroker(dir: string, transport: Transport = send) {
  const terms = readTerms(dir);
  validateTerms(terms);
  const keys = new Map<string, string>();
  for (const { provider, funding } of terms.profiles) {
    if (funding === "chatgpt-plan") continue;
    const key = brokerCredential(dir, terms, provider, funding);
    const credentialClass = funding ?? provider;
    requireThat(
      ![...keys].some(
        ([source, value]) => value === key && source !== credentialClass && (source.includes("-credits") || funding),
      ),
      "Dedicated credit keys cannot be shared with another billing route.",
    );
    keys.set(credentialClass, key);
  }
  const keyFor = (p: Profile) =>
    p.funding === "chatgpt-plan"
      ? brokerCredential(dir, terms, p.provider, p.funding)
      : keys.get(p.funding ?? p.provider)!;
  const peer = new X509Certificate(readFileSync(join(dir, "client.pem")));
  const cert = readFileSync(join(dir, "server.pem")),
    key = credential(dir, "server.key");
  const ca = readFileSync(join(dir, "ca.pem"));
  const ledger = openLedger(dir, "serve");
  requireThat(ledger.policyHash === hashJson(terms), "Configuration changed at startup.");
  const server = createServer(
    {
      cert,
      key,
      ca,
      requestCert: true,
      rejectUnauthorized: true,
      minVersion: "TLSv1.3",
      maxHeaderSize: 4096,
      headersTimeout: 10000,
      requestTimeout: 20000,
      keepAliveTimeout: 1000,
    },
    async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Connection", "close");
      try {
        const socket = req.socket;
        requireThat(
          "authorized" in socket &&
            socket.authorized &&
            "getPeerCertificate" in socket &&
            (socket as import("node:tls").TLSSocket).getPeerCertificate().fingerprint256 === peer.fingerprint256,
          "Unauthorized controller.",
        );
        requireThat(
          req.method === "POST" &&
            req.headers["content-type"] === "application/json" &&
            Number(req.headers["content-length"]) <= BODY_LIMIT &&
            !req.headers["transfer-encoding"],
          "Invalid broker request.",
        );
        const payload = JSON.parse(await bounded(req, BODY_LIMIT));
        let result: unknown;
        if (req.url === "/v1/check") {
          let chatGptReady = true;
          if (terms.funding?.["chatgpt-plan"]) {
            try {
              brokerCredential(dir, terms, "openai", "chatgpt-plan");
            } catch {
              chatGptReady = false;
            }
          }
          result = { ...ledger.status(), chatGptReady };
        } else if (req.url === "/v1/turn")
          result = await dispatch(terms, ledger, payload as Request, transport, keyFor);
        else if (req.url === "/v1/seal") result = ledger.seal(payload as Seal);
        else throw new Refusal("Unknown operation.");
        res.end(JSON.stringify(result));
      } catch (error) {
        // No prompts, provider response bodies, secrets or local paths in errors.
        res.statusCode = error instanceof Refusal ? 409 : 502;
        res.end(
          JSON.stringify({
            error: error instanceof Refusal ? error.message : "Reconcile the broker ledger before retrying.",
          }),
        );
      }
    },
  );
  server.maxConnections = Math.min(64, terms.maxActive * 2 + 4);
  server.on("close", () => ledger.close());
  return server;
}
