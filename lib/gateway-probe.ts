// Deliberately separate from both startup and health checks. A successful
// commissioning probe spends quota exactly once on a synthetic filing.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { clientSettings, health } from "./gateway-client.ts";
import { positive, requireThat, hashJson, type Turn } from "./gateway-protocol.ts";
import { buildDossier } from "./intake.ts";
import { admit, usage } from "./control.ts";
import { completeArchive, verifyArchive } from "./archive.ts";
import { object, TEXT } from "./schema.ts";
import { prepareIsolatedStage, cleanupIsolatedStage } from "./runner.ts";

export async function commission(file: string, index: number, maxCost: number) {
  const c = clientSettings(file);
  const status = await health(file);
  const item = status.profiles[index];
  requireThat(
    Number.isInteger(index) && item && positive(maxCost) && item.maximum.cost <= maxCost,
    "Select a profile and approve its maximum cost in micro-USD.",
  );
  const wall = Math.min(300, c.terms.maxWallSec);
  const vars = {
    COUNCIL_GATEWAY: file,
    COUNCIL_MAX_TURNS: "1",
    COUNCIL_MAX_WALL_SEC: String(wall),
    COUNCIL_MAX_COST_MICRO_USD: String(item.maximum.cost),
    COUNCIL_TURN_MICRO_USD: String(item.maximum.cost),
    COUNCIL_MAX_TOKENS: String(item.maximum.tokens),
    COUNCIL_TURN_TOKENS: String(item.maximum.tokens),
  };
  const original = process.env;
  const base = join(dirname(file), "probes");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(base, "probe-"));
  const word = randomUUID();
  writeFileSync(
    join(dir, "case.md"),
    "# Synthetic commissioning check\nReturn the following identifier exactly as written.\n" + word + "\n",
  );
  writeFileSync(
    join(dir, "risk.json"),
    JSON.stringify({
      authority: "none",
      recipient: "none",
      reversible: true,
      maxExposureMinor: 0,
      currency: "USD",
      actions: [],
      language: "en",
      jurisdiction: "simulated",
    }),
  );
  const dossier = await buildDossier(dir, join(dir, "dossier"));
  const stage = prepareIsolatedStage(dir);
  try {
    process.env = { ...original, ...vars };
    const schema = object({ answer: TEXT });
    const ticket = admit(
      { dir, stage, protected: true, web: false, step: "commission", binding: hashJson([dossier, schema]) },
      { id: "probe", name: "Probe", model: item.model, instance: item.instance, options: item.options },
      "Read dossier/case.md. Submit its exact identifier in answer.",
    );
    let result: Turn | undefined;
    try {
      result = await ticket.invoke<Turn>({ schema, thread: null });
    } finally {
      ticket.close(result?.status ?? "failed");
    }
    writeFileSync(join(dir, "result.json"), JSON.stringify(result), { flag: "wx", mode: 0o600 });
    await completeArchive(dir);
    const bill = usage(dir);
    return {
      directory: dir,
      passed: result.status === "completed" && (result.output as { answer?: string })?.answer === word,
      digest: verifyArchive(dir),
      providerRequests: bill.providerRequests,
      tokens: bill.tokens,
      costMicroUsd: bill.costMicroUsd,
      receipt: bill.rows[0].receipt,
    };
  } finally {
    process.env = original;
    cleanupIsolatedStage(stage);
  }
}
