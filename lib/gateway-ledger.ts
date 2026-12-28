import type { AdmissionDenial } from "./gateway-admission.ts";
import { isFunding, type Allowance, type Funding } from "./gateway-funding.ts";
// Single broker writer. No participant, controller or HTTP route can open this file.
// SQLite commit before network I/O; never infer a refund from a timeout or process exit.
import { createCipheriv, createDecipheriv, randomBytes, sign, type KeyObject } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { lstatSync, writeFileSync } from "node:fs";
import {
  hashJson,
  hex,
  id,
  positive,
  requireThat,
  verifyProof,
  type Proof,
  type Request,
  type Result,
  type Seal,
} from "./gateway-protocol.ts";
import { envelope, validateProfile, type History, type Profile } from "./gateway-providers.ts";
export type Terms = {
  version: 1;
  ledgerId: string;
  maxTurns: number;
  maxTokens: number;
  maxCostMicroUsd: number;
  maxWallSec: number;
  timeoutMs: number;
  maxActive: number;
  profiles: Profile[];
  funding?: Partial<Record<Funding, Allowance>>;
  allowPaidApi?: boolean;
};
export function validateTerms(t: Terms) {
  const fields = new Set([
    "version",
    "ledgerId",
    "maxTurns",
    "maxTokens",
    "maxCostMicroUsd",
    "maxWallSec",
    "timeoutMs",
    "maxActive",
    "profiles",
    "funding",
    "allowPaidApi",
  ]);
  requireThat(
    Object.keys(t).every((k) => fields.has(k)) &&
      t.version === 1 &&
      id(t.ledgerId) &&
      Array.isArray(t.profiles) &&
      t.profiles.length > 0 &&
      [t.maxTurns, t.maxTokens, t.maxCostMicroUsd, t.maxWallSec, t.timeoutMs, t.maxActive].every(positive) &&
      t.timeoutMs <= 3600000 &&
      t.maxActive <= 128,
    "Invalid broker limits.",
  );
  requireThat(t.allowPaidApi === undefined || typeof t.allowPaidApi === "boolean", "Invalid paid API policy.");
  if (t.funding !== undefined) {
    requireThat(
      t.funding && typeof t.funding === "object" && !Array.isArray(t.funding) && Object.keys(t.funding).length > 0,
      "Configure at least one approved allowance.",
    );
    for (const [source, limit] of Object.entries(t.funding)) {
      requireThat(
        isFunding(source) &&
          limit &&
          Object.keys(limit).length === 3 &&
          hex(limit.credentialSha256) &&
          positive(limit.maxCostMicroUsd) &&
          Date.parse(limit.expiresAt) > Date.now(),
        "Invalid or expired included-usage allowance.",
      );
    }
  }
  const seen = new Set<string>();
  for (const p of t.profiles) {
    validateProfile(p);
    const key = hashJson([p.instance, p.model, p.options]);
    const cap = envelope(p);
    requireThat(
      !seen.has(key) && cap.cost <= t.maxCostMicroUsd && cap.tokens <= t.maxTokens,
      "Duplicate or unaffordable profile.",
    );
    if (p.funding) {
      const limit = t.funding?.[p.funding];
      requireThat(
        limit && cap.cost <= limit.maxCostMicroUsd && Date.parse(p.expiresAt) <= Date.parse(limit.expiresAt),
        "Profile exceeds the approved funding allowance or expiry.",
      );
    } else if (t.funding || t.allowPaidApi === false) {
      requireThat(t.allowPaidApi === true, "Included usage policy forbids ordinary API profiles.");
    }
    seen.add(key);
  }
}
type Slot = { reserved: Proof; done?: Proof; unknown?: boolean };
type Usage = { cost: number; tokens: number; turns: number };
const zero = (): Usage => ({ cost: 0, tokens: 0, turns: 0 });
function account(a: Usage, cost: number, tokens: number, turns: number) {
  a.cost += cost;
  a.tokens += tokens;
  a.turns += turns;
}
const owner = (q: Request) => {
  const b = q.reservation;
  return hashJson([b.runId, b.contender, b.seatId, b.instance, b.model, b.optionsSha256]);
};
export class Ledger {
  private db: DatabaseSync;
  private signer?: KeyObject;
  private key?: Buffer;
  private terms: Terms;
  readonly policyHash: string;
  private seq = 0;
  private head = "0".repeat(64);
  private total = zero();
  private pauses = new Map<string, AdmissionDenial>();
  private fundingUsed = new Map<Funding, number>();
  private runs = new Map<string, Usage>();
  private slots = new Map<string, Slot>();
  private sessions = new Map<string, Proof>();
  private used = new Set<string>();
  private requests = new Set<string>();
  private sealed = new Map<string, Proof>();
  private active = new Set<string>();
  private fault = false;
  private dataVersion = 0;

  constructor(
    path: string,
    terms: Terms,
    publicKey: KeyObject,
    writer?: { signer: KeyObject; key: Buffer; init?: boolean },
  ) {
    this.terms = terms;
    this.policyHash = hashJson(terms);
    this.signer = writer?.signer;
    this.key = writer?.key;
    if (writer?.init) writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    const st = lstatSync(path);
    requireThat(st.isFile() && st.nlink === 1 && !(st.mode & 0o077), "Ledger must be a private ordinary file.");
    this.db = new DatabaseSync(path, { readOnly: !writer, timeout: 2000 });
    try {
      if (writer) this.db.exec("PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;");
      if (writer?.init) {
        this.db.exec(`CREATE TABLE records(seq INTEGER PRIMARY KEY,proof TEXT NOT NULL,history TEXT NOT NULL) STRICT;
          CREATE TRIGGER immutable_update BEFORE UPDATE ON records BEGIN SELECT RAISE(ABORT,'append only'); END;
          CREATE TRIGGER immutable_delete BEFORE DELETE ON records BEGIN SELECT RAISE(ABORT,'append only'); END;`);
      }
      this.dataVersion = this.version();
      if (writer?.init) this.append("init", terms.ledgerId, terms.ledgerId, {});
      else {
        for (const row of this.db.prepare("SELECT seq,proof,history FROM records ORDER BY seq").iterate()) {
          const proof = JSON.parse(String(row.proof)) as Proof;
          verifyProof(proof, publicKey);
          const e = proof.event;
          requireThat(
            e.seq === row.seq &&
              e.seq === this.seq + 1 &&
              e.prev === this.head &&
              e.policyHash === this.policyHash &&
              (e.seq !== 1 || (e.kind === "init" && e.id === terms.ledgerId)) &&
              (row.history === "" ? !e.data.history : e.data.history === hashJson(row.history)),
            "Changed ledger chain, policy, or encrypted history.",
          );
          this.apply(proof);
        }
        requireThat(this.seq > 0, "Ledger not initialized.");
      }
      // A previous crash can leave a durable reservation without any known outcome.
      if ([...this.slots.values()].some((s) => !s.done)) this.fault = true;
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private version() {
    return Number(this.db.prepare("PRAGMA data_version").get()!.data_version);
  }
  private append(
    kind: Proof["event"]["kind"],
    runId: string,
    rid: string,
    data: Record<string, unknown>,
    history = "",
  ): Proof {
    requireThat(this.signer, "Read-only ledger.");
    const event = {
      seq: this.seq + 1,
      prev: this.head,
      at: Date.now(),
      policyHash: this.policyHash,
      kind,
      runId,
      id: rid,
      data,
    };
    const proof = {
      event,
      signature: sign("sha256", Buffer.from(JSON.stringify(event)), this.signer).toString("base64"),
    };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      requireThat(this.version() === this.dataVersion, "A different writer changed the ledger.");
      this.db.prepare("INSERT INTO records VALUES (?,?,?)").run(event.seq, JSON.stringify(proof), history);
      this.db.exec("COMMIT");
    } catch (error) {
      this.fault = true;
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.apply(proof);
    return proof;
  }
  private apply(proof: Proof) {
    const { kind, id: rid, runId, data } = proof.event;
    this.seq = proof.event.seq;
    this.head = hashJson(proof);
    const run = this.runs.get(runId) ?? zero();
    if (kind === "reserve") {
      this.runs.set(runId, run);
      this.slots.set(rid, { reserved: proof });
      if (data.parent) this.used.add(String(data.parent));
      if (isFunding(data.funding)) {
        const current = this.fundingUsed.get(data.funding) ?? 0;
        this.fundingUsed.set(data.funding, current + Number(data.cost));
      }
      for (const budget of [this.total, run]) account(budget, Number(data.cost), Number(data.tokens), 1);
    } else if (kind === "finish") {
      const slot = this.slots.get(rid)!;
      slot.done = proof;
      const limit = slot.reserved.event.data;
      for (const budget of [this.total, run])
        account(budget, Number(data.cost) - Number(limit.cost), Number(data.tokens) - Number(limit.tokens), 0);
      if (isFunding(limit.funding)) {
        const current = this.fundingUsed.get(limit.funding) ?? 0;
        this.fundingUsed.set(limit.funding, current + Number(data.cost) - Number(limit.cost));
      }
      if (data.requestId) this.requests.add(String(data.requestId));
      if (data.denial) {
        // Rejected continuations never reached the provider. Keep their single-use
        // handle available after a safe retry window.
        if (limit.parent) this.used.delete(String(limit.parent));
        if (data.requestId) {
          const accountId = String(limit.account);
          const prior = this.pauses.get(accountId);
          const denial = data.denial as AdmissionDenial;
          if (!prior || denial.retryAt === undefined || (prior.retryAt !== undefined && denial.retryAt > prior.retryAt))
            this.pauses.set(accountId, denial);
        }
      }
      if (data.history) this.sessions.set(String(data.thread), proof);
    } else if (kind === "unknown") {
      this.slots.get(rid)!.unknown = true;
      this.fault = true;
    } else if (kind === "seal") this.sealed.set(runId, proof);
    else if (kind === "release-pause") this.pauses.delete(rid);
  }
  status() {
    return {
      ledgerId: this.terms.ledgerId,
      policyHash: this.policyHash,
      sequence: this.seq,
      head: this.head,
      blocked: this.fault,
      active: this.active.size,
      totals: { ...this.total },
      ...(this.terms.funding
        ? {
            funding: Object.fromEntries(
              Object.entries(this.terms.funding).map(([source, limit]) => {
                const used = this.fundingUsed.get(source as Funding) ?? 0;
                return [
                  source,
                  {
                    maxCostMicroUsd: limit.maxCostMicroUsd,
                    used,
                    remaining: limit.maxCostMicroUsd - used,
                    expiresAt: limit.expiresAt,
                  },
                ];
              }),
            ),
          }
        : {}),
      ...(this.pauses.size
        ? {
            providerPauses: Object.fromEntries(
              [...this.pauses].filter(([, value]) => value.retryAt === undefined || value.retryAt > Date.now()),
            ),
          }
        : {}),
      unresolved: [...this.slots.entries()].filter(([, s]) => !s.done).map(([k]) => k),
      sealed: this.sealed.size,
    };
  }
  // Offline export excludes all plaintext, credentials and encrypted conversation bodies.
  *proofs() {
    for (const r of this.db.prepare("SELECT proof FROM records ORDER BY seq").iterate()) yield String(r.proof);
  }
  private pack(q: Request, thread: string, history: History) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key!, nonce);
    cipher.setAAD(Buffer.from(owner(q) + thread));
    const data = Buffer.concat([cipher.update(JSON.stringify(history), "utf8"), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString("base64");
  }
  history(q: Request): History {
    if (q.thread === null) return [];
    const proof = this.sessions.get(q.thread);
    requireThat(
      proof && !this.used.has(q.thread) && proof.event.data.owner === owner(q),
      "Unknown, used or foreign conversation.",
    );
    const row = this.db.prepare("SELECT history FROM records WHERE seq=?").get(proof.event.seq)!;
    requireThat(hashJson(row.history) === proof.event.data.history, "Conversation record changed.");
    const b = Buffer.from(String(row.history), "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.key!, b.subarray(0, 12));
    decipher.setAAD(Buffer.from(owner(q) + q.thread));
    decipher.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(b.subarray(28)), decipher.final()]).toString("utf8"));
  }
  releasePause(account: string) {
    const previous = this.pauses.get(account);
    requireThat(
      !this.fault && !this.active.size && previous && previous.retryAt === undefined,
      "Only a recorded manual provider pause can be cleared. Resolve unknown reservations separately.",
    );
    return this.append("release-pause", this.terms.ledgerId, account, { previous });
  }

  pause(p: Profile) {
    const denial = this.pauses.get(p.funding ?? p.provider);
    return denial && (denial.retryAt === undefined || denial.retryAt > Date.now()) ? denial : undefined;
  }

  reserve(q: Request, p: Profile, requestHash: string) {
    const { reservation: b, caps: c } = q;
    const now = Date.now(),
      t = this.terms;
    requireThat(
      !this.fault && !this.sealed.has(b.runId) && this.active.size < t.maxActive,
      "Ledger blocked, run sealed or broker busy.",
    );
    requireThat(
      !this.slots.has(b.id) && (!q.thread || !this.used.has(q.thread)),
      "Duplicate reservation or consumed conversation.",
    );
    requireThat(
      q.policyHash === this.policyHash &&
        positive(c.created) &&
        b.started >= c.created &&
        b.started <= now + 30000 &&
        positive(c.deadline) &&
        c.deadline > now &&
        b.started < c.deadline &&
        c.deadline - c.created <= t.maxWallSec * 1000 &&
        Date.parse(p.expiresAt) >= Math.min(c.deadline, now + t.timeoutMs),
      "Expired or invalid execution window or policy.",
    );
    const first = [...this.slots.values()].find((s) => s.reserved.event.runId === b.runId);
    requireThat(!first || first.reserved.event.data.caps === hashJson(c), "Run caps changed.");
    const { cost, tokens } = envelope(p);
    if (p.funding) {
      const allowance = t.funding?.[p.funding];
      const remaining = (allowance?.maxCostMicroUsd ?? 0) - (this.fundingUsed.get(p.funding) ?? 0);
      requireThat(
        allowance && Date.parse(allowance.expiresAt) >= Math.min(c.deadline, now + t.timeoutMs) && cost <= remaining,
        "Included-usage allowance exhausted or expired. No alternate billing route authorized.",
      );
    }
    const run = this.runs.get(b.runId) ?? zero();
    for (const [a, l] of [
      [this.total, t],
      [run, c],
    ] as const) {
      requireThat(
        positive(l.maxTurns) &&
          positive(l.maxTokens) &&
          positive(l.maxCostMicroUsd) &&
          a.turns < l.maxTurns &&
          tokens <= l.maxTokens - a.tokens &&
          cost <= l.maxCostMicroUsd - a.cost,
        "Broker request, token or spend ceiling reached.",
      );
    }
    this.append("reserve", b.runId, b.id, {
      reservation: hashJson(b),
      caps: hashJson(c),
      request: hashJson(q),
      requestHash,
      profile: hashJson(p),
      account: p.funding ?? p.provider,
      ...(p.funding ? { funding: p.funding } : {}),
      instance: b.instance,
      model: b.model,
      owner: owner(q),
      parent: q.thread,
      step: b.step,
      prompt: b.promptSha256,
      options: b.optionsSha256,
      binding: b.binding,
      schema: hashJson(q.schema),
      files: q.files.map((f) => [f.name, hashJson(f.text)]),
      cost,
      tokens,
      deadline: c.deadline,
    });
    this.active.add(b.id);
  }

  finish(q: Request, result: Omit<Result, "proof">, history: History, raw: unknown): Result {
    const b = q.reservation,
      { turn, receipt: m } = result;
    const requestId = m.requestIds[0] ? m.provider + ":" + m.requestIds[0] : null;
    const reserved = this.slots.get(b.id)?.reserved.event.data;
    requireThat(reserved && reserved.funding === m.funding, "Receipt funding differs from admission.");
    requireThat(
      this.active.has(b.id) && (requestId ? !this.requests.has(requestId) : !!m.admissionDenied),
      "Duplicate provider response or unknown reservation.",
    );
    const ciphertext =
      turn.status === "completed"
        ? this.pack(q, turn.threadId, [...history, { assignment: q.message, submission: turn.output }])
        : "";
    const proof = this.append(
      "finish",
      b.runId,
      b.id,
      {
        reservation: hashJson(b),
        request: hashJson(q),
        raw: hashJson(raw),
        turn: hashJson(turn),
        receipt: hashJson(m),
        requestId,
        ...(m.admissionDenied ? { denial: m.admissionDenied } : {}),
        auditId: m.auditId,
        revision: m.revision,
        thread: turn.threadId,
        history: ciphertext ? hashJson(ciphertext) : null,
        owner: owner(q),
        cost: m.costMicroUsd,
        tokens: m.inputTokens + m.outputTokens,
        status: turn.status,
      },
      ciphertext,
    );
    this.active.delete(b.id);
    return { ...result, proof };
  }
  unknown(q: Request) {
    this.fault = true;
    if (this.active.delete(q.reservation.id))
      this.append("unknown", q.reservation.runId, q.reservation.id, {
        reason: "No trustworthy provider result. Reconcile externally.",
      });
  }
  seal(s: Seal) {
    requireThat(
      id(s.runId) && hex(s.archiveHash) && Array.isArray(s.receipts) && s.receipts.length && s.receipts.every(hex),
      "Invalid archive summary.",
    );
    const old = this.sealed.get(s.runId);
    if (old) {
      requireThat(old.event.data.seal === hashJson(s), "A different archive was sealed.");
      return old;
    }
    const slots = [...this.slots.values()].filter((v) => v.reserved.event.runId === s.runId);
    requireThat(
      slots.length === s.receipts.length &&
        slots.every((v) => v.done) &&
        hashJson(slots.map((v) => hashJson(v.done)).sort()) === hashJson(s.receipts),
      "Missing or mismatched registered receipts.",
    );
    return this.append("seal", s.runId, s.runId, { archiveHash: s.archiveHash, seal: hashJson(s) });
  }
  close() {
    this.db.close();
  }
}
