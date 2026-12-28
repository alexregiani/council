import { envelope, validateProfile } from "./gateway-providers.ts";
import type { Terms, Ledger } from "./gateway-ledger.ts";
import { request } from "node:https";
import { checkServerIdentity } from "node:tls";
import { X509Certificate } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import {
  BODY_LIMIT,
  bounded,
  hashJson,
  hex,
  REPLY_LIMIT,
  requireThat,
  verifyResult,
  verifySeal,
  type FileView,
  type Proof,
  type Request,
  type Result,
  type Seal,
  type Trust,
} from "./gateway-protocol.ts";

export const brokerMode = (gateway = process.env.COUNCIL_GATEWAY) => !!gateway?.endsWith(".json");
export function credential(root: string, name: string) {
  const path = join(root, name);
  const st = lstatSync(path);
  requireThat(st.isFile() && st.nlink === 1 && !(st.mode & 0o077), "Gateway secret must be a private ordinary file.");
  return readFileSync(path);
}
export function clientSettings(file: string) {
  requireThat(isAbsolute(file) && lstatSync(file).isFile(), "Use an absolute gateway client settings file.");
  const root = dirname(file);
  const { version, url, policyHash, terms } = JSON.parse(readFileSync(file, "utf8")) as {
    version: number;
    url: string;
    policyHash: string;
    terms: Terms;
  };
  const target = new URL(url);
  requireThat(
    version === 1 &&
      terms &&
      hashJson(terms) === policyHash &&
      hex(policyHash) &&
      target.protocol === "https:" &&
      target.href === target.origin + "/",
    "Invalid gateway address or policy pin.",
  );
  const server = new X509Certificate(readFileSync(join(root, "server.pem")));
  const trust: Trust = { policyHash, publicKey: server.publicKey.export({ type: "spki", format: "pem" }).toString() };
  const cert = readFileSync(join(root, "client.pem"));
  const ca = readFileSync(join(root, "ca.pem"));
  const key = credential(root, "client.key");
  return {
    target,
    ca,
    cert,
    key,
    server,
    trust,
    terms,
    identity: hashJson([target.origin, trust, new X509Certificate(cert).fingerprint256]),
  };
}
type Settings = ReturnType<typeof clientSettings>;

// Only controller-created regular read-only files. Never send original binaries,
// hidden files, verification programs, scratch files or sibling stages.
export function snapshot(stage: string): FileView[] {
  requireThat(isAbsolute(stage) && lstatSync(stage).isDirectory(), "Missing staged inputs.");
  const files: FileView[] = [];
  let size = 0;
  const visit = (path: string, rel: string) => {
    const st = lstatSync(path);
    requireThat(!(st.mode & 0o222), "Writable gateway input.");
    if (st.isDirectory()) {
      for (const name of readdirSync(path).sort()) {
        if (rel === "dossier" && name === "originals") continue;
        requireThat(!name.startsWith(".") && !/[\\\x00-\x1f]/.test(name), "Invalid staged entry.");
        visit(join(path, name), rel + "/" + name);
      }
      return;
    }
    requireThat(
      st.isFile() && st.nlink === 1 && files.length < 4096 && (size += st.size) <= BODY_LIMIT,
      "Invalid stage file or oversized text input.",
    );
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const current = fstatSync(fd);
      requireThat(
        current.dev === st.dev && current.ino === st.ino && current.size === st.size && current.nlink === 1,
        "Stage changed.",
      );
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(fd));
      requireThat(!text.includes("\0"), "Binary input needs a reviewed text transcription.");
      files.push({ name: rel, text });
    } finally {
      closeSync(fd);
    }
  };
  for (const name of ["dossier", "papers"]) visit(join(stage, name), name);
  return files;
}

export async function brokerCall<T>(
  settings: Settings,
  path: "check" | "turn" | "seal",
  body: unknown,
  deadline: number,
): Promise<T> {
  const { target, ca, cert, key, server } = settings;
  const data = Buffer.from(JSON.stringify(body));
  const remaining = deadline - Date.now();
  requireThat(remaining > 0 && data.length <= BODY_LIMIT, "Expired or oversized gateway request.");
  return new Promise<T>((resolve, reject) => {
    const req = request(
      new URL("/v1/" + path, target),
      {
        agent: false,
        method: "POST",
        cert,
        key,
        ca,
        minVersion: "TLSv1.3",
        rejectUnauthorized: true,
        checkServerIdentity: (host, peer) =>
          checkServerIdentity(host, peer) ??
          (peer.fingerprint256 === server.fingerprint256 ? undefined : new Error("Unexpected gateway certificate.")),
        signal: AbortSignal.timeout(Math.min(remaining, 3600000)),
        headers: { "Content-Type": "application/json", "Content-Length": data.length },
      },
      (res) => {
        bounded(res, REPLY_LIMIT * 2)
          .then((text) => {
            const obj = JSON.parse(text);
            requireThat(
              res.statusCode === 200,
              typeof obj.error === "string" ? obj.error : "Gateway refused the request.",
            );
            resolve(obj as T);
          })
          .catch(reject);
      },
    );
    req.on("error", () => reject(new Error("No authenticated gateway reply. Check the broker's independent audit.")));
    req.end(data);
  });
}
export async function brokerTurn(c: Settings, q: Request) {
  const result = await brokerCall<Result>(c, "turn", q, q.caps.deadline);
  verifyResult(c.trust, q.reservation, result.receipt, hashJson(result.turn), result.proof);
  requireThat(result.proof.event.data.request === hashJson(q), "Broker responded to different inputs.");
  return result;
}
export async function brokerSeal(c: Settings, s: Seal) {
  const result = await brokerCall<Proof>(c, "seal", s, Date.now() + 15000);
  verifySeal(c.trust, s, result);
  return result;
}
export async function health(file: string) {
  const c = clientSettings(file);
  const info = await brokerCall<ReturnType<Ledger["status"]> & { chatGptReady?: boolean }>(
    c,
    "check",
    {},
    Date.now() + 8000,
  );
  requireThat(
    info.policyHash === c.trust.policyHash && info.blocked === false,
    "Gateway policy mismatch or unreconciled spending.",
  );
  const profiles = c.terms.profiles.map((p, index) => {
    validateProfile(p);
    return {
      index,
      instance: p.instance,
      model: p.model,
      options: p.options,
      revision: p.revision,
      provider: p.provider,
      rateCard: p.rateCard,
      funding: p.funding ?? "api",
      ready: p.funding !== "chatgpt-plan" || info.chatGptReady === true,
      expiresAt: p.expiresAt,
      maximum: envelope(p),
    };
  });
  return { ...info, profiles };
}
