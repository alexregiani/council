// Local integrity manifest. An independent ledger must retain its digest if a
// privileged controller or administrator is in the threat model.
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./intake.ts";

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
export function verifyArchive(dir: string) {
  const { digest, ...stored } = JSON.parse(readFileSync(join(dir, "evidence.json"), "utf8"));
  if (digest !== sha256(JSON.stringify(stored)) || digest !== sha256(JSON.stringify(evidence(dir))))
    throw new Error(
      "Changed archive. Check for an edited answer, missing telemetry, changed dossier or incomplete receipts.",
    );
  return digest as string;
}
