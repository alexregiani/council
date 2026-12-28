// The controller and the private broker exchange data, never RPCs for file access or tools.
import { createHash, verify, type KeyObject } from "node:crypto";
import type { Meter, Reservation } from "./control.ts";
import type { Schema } from "./t3.ts";

export const BODY_LIMIT = 12 * 1024 * 1024;
export const REPLY_LIMIT = 4 * 1024 * 1024;
export const digest = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export const hashJson = (item: unknown) => digest(JSON.stringify(item));
export const hex = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
export const id = (s: unknown): s is string => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,239}$/.test(s);
export const natural = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
export const positive = (v: unknown): v is number => natural(v) && v > 0;
export function requireThat(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Refusal(reason);
}
export class Refusal extends Error {}

export type Trust = { policyHash: string; publicKey: string };
export type Caps = { created: number; deadline: number; maxTurns: number; maxCostMicroUsd: number; maxTokens: number };
export type FileView = { name: string; text: string };
export type Request = {
  version: 1;
  policyHash: string;
  reservation: Reservation;
  caps: Caps;
  options: Record<string, string>;
  message: string;
  files: FileView[];
  schema: Schema;
  thread: string | null;
  web: false;
};
export type Turn = { threadId: string; status: "completed" | "failed"; error: string | null; output?: unknown };
export type Result = { turn: Turn; receipt: Meter; proof: Proof };
export type Seal = { runId: string; archiveHash: string; receipts: string[] };
export type Proof = {
  event: {
    seq: number;
    prev: string;
    at: number;
    policyHash: string;
    runId: string;
    kind: "reserve" | "finish" | "unknown" | "seal" | "init" | "release-pause";
    id: string;
    data: Record<string, unknown>;
  };
  signature: string;
};
export function verifyProof(p: Proof, key: string | KeyObject) {
  requireThat(
    p?.event &&
      typeof p.signature === "string" &&
      verify("sha256", Buffer.from(JSON.stringify(p.event)), key, Buffer.from(p.signature, "base64")),
    "Invalid gateway signature.",
  );
}
export function verifyResult(t: Trust, b: Reservation, m: Meter, responseHash: string, proof: Proof) {
  verifyProof(proof, t.publicKey);
  const { data, runId, id: rid, policyHash, kind } = proof.event;
  requireThat(
    policyHash === t.policyHash &&
      runId === b.runId &&
      rid === b.id &&
      kind === "finish" &&
      data.reservation === hashJson(b) &&
      data.receipt === hashJson(m) &&
      data.turn === responseHash,
    "Gateway receipt does not match this reservation and response.",
  );
}
export function verifySeal(t: Trust, seal: Seal, proof: Proof) {
  verifyProof(proof, t.publicKey);
  requireThat(
    proof.event.kind === "seal" &&
      proof.event.runId === seal.runId &&
      proof.event.policyHash === t.policyHash &&
      proof.event.data.seal === hashJson(seal),
    "Gateway archive seal mismatch.",
  );
}
export async function bounded(stream: AsyncIterable<Buffer>, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of stream) {
    size += part.length;
    requireThat(size <= limit, "Message exceeds the byte limit.");
    chunks.push(part);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}
