// Local integrity manifest. An independent ledger must retain its digest if a
// privileged controller or administrator is in the threat model.
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./intake.ts";
import { usage } from "./control.ts";
import { brokerSeal, brokerMode, clientSettings } from "./gateway-client.ts";
import { hashJson, verifySeal } from "./gateway-protocol.ts";

// Exclude only lifecycle and offline review files at the root. A changed worker
// transcript, private receipt or archived artifact must invalidate the trial.
const roots = [
  "run.json",
  "experiment.json",
  "observation.json",
  "routing.json",
  "coverage.json",
  "dossier",
  "control",
  "steps",
  "papers",
  "contenders",
  "assertions.json",
  "result.json",
  "answer.md",
  "telemetry.json",
  "benchmark.json",
  "deliverables",
];

function evidence(dir: string) {
  const files: Record<string, string> = {};
  function walk(name: string) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const child of readdirSync(path).sort()) walk(name + "/" + child);
    } else if (stat.isFile()) files[name] = sha256(readFileSync(path));
    else throw new Error("Invalid archived evidence type.");
  }
  for (const name of roots) if (existsSync(join(dir, name))) walk(name);
  return { version: 1, files };
}
export function freezeArchive(dir: string) {
  const snapshot = evidence(dir);
  const digest = sha256(JSON.stringify(snapshot));
  writeFileSync(join(dir, "evidence.json"), JSON.stringify({ ...snapshot, digest }, null, 2), {
    mode: 0o400,
    flag: "wx",
    flush: true,
  });
  return digest;
}
function summary(dir: string, archiveHash: string) {
  const path = join(dir, "control", "policy.json");
  if (!existsSync(path) || !JSON.parse(readFileSync(path, "utf8")).broker) return undefined;
  const m = usage(dir);
  if (!m.policy.broker || !m.turns || m.measured !== m.turns) throw new Error("Cannot seal unresolved usage.");
  return {
    trust: m.policy.broker,
    seal: { runId: m.policy.runId, archiveHash, receipts: m.rows.map((r) => hashJson(r.proof)).sort() },
  };
}

// Only repeat the external acknowledgement if the reply was lost. Never redispatch model work.
export async function attestArchive(dir: string) {
  const hash = verifyContents(dir);
  const info = summary(dir, hash);
  if (!info) {
    if (brokerMode()) throw new Error("Cannot attest an archive without gateway evidence.");
    return;
  }
  const gateway = process.env.COUNCIL_GATEWAY;
  if (!gateway || !brokerMode(gateway)) throw new Error("Restore the approved broker to attest the archive.");
  const client = clientSettings(gateway);
  if (hashJson(client.trust) !== hashJson(info.trust)) throw new Error("Archive belongs to a different broker.");
  const path = join(dir, "gateway-seal.json");
  const proof = await brokerSeal(client, info.seal);
  if (!existsSync(path)) writeFileSync(path, JSON.stringify(proof), { flag: "wx", mode: 0o600, flush: true });
  verifyArchive(dir);
}
export async function completeArchive(dir: string) {
  freezeArchive(dir);
  await attestArchive(dir);
}
export function verifyArchive(dir: string) {
  const hash = verifyContents(dir);
  const info = summary(dir, hash);
  const path = join(dir, "gateway-seal.json");
  if (info) {
    if (!existsSync(path)) throw new Error("Missing independent gateway archive seal.");
    if (brokerMode() && hashJson(clientSettings(process.env.COUNCIL_GATEWAY!).trust) !== hashJson(info.trust))
      throw new Error("Archive signature does not belong to the configured broker.");
    verifySeal(info.trust, info.seal, JSON.parse(readFileSync(path, "utf8")));
  } else if (brokerMode() || existsSync(path)) throw new Error("Missing gateway records for signed archive.");
  return hash;
}
function verifyContents(dir: string) {
  const { digest, ...stored } = JSON.parse(readFileSync(join(dir, "evidence.json"), "utf8"));
  if (digest !== sha256(JSON.stringify(stored)) || digest !== sha256(JSON.stringify(evidence(dir))))
    throw new Error(
      "Changed archive. Check for an edited answer, missing telemetry, changed dossier or incomplete receipts.",
    );
  return digest as string;
}
