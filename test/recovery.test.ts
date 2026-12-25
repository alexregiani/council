import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { MAX_RETRIES, resetTime, retryTime, WINDOW_MS } from "../lib/availability.ts";
import { cancelRetry, retryDue, retryList, withRecovery } from "../lib/recovery.ts";

const now = Date.parse("2026-01-02T22:00:00Z");
test("provider reset parsing handles relative, absolute, Retry-After and multiple reviewers", () => {
  assert.equal(resetTime("Individual quota reached. Resets in 3h11m32s.", now), now + 11492000);
  assert.equal(resetTime("reset in 1h | try again in 2 hours and 30 minutes", now), now + 9000000);
  assert.equal(resetTime("429 Retry-After: 120", now), now + 120000);
  assert.equal(resetTime("Resets at 2:30 AM UTC", now), Date.parse("2026-01-03T02:30:00Z"));
  assert.equal(resetTime("Resets at 2026-01-02T23:05:00Z", now), now + 3900000);
  assert.equal(retryTime("Quota resets in 2h", now, now, 0), now + 7260000);
  assert.equal(retryTime("429", now, now, 1), now + 240000);
  assert.equal(retryTime("quota", now, now, 2), now + 14400000);
});

test("no background dispatch for billing, oversized inputs, unrelated failures or expired budgets", () => {
  for (const reason of ["context_length_exceeded", "429 insufficient_quota", "Out of credits", "cancelled", "Quota resets in 26h"]) {
    assert.equal(retryTime(reason, now, now, 0), undefined, reason);
  }
  assert.equal(retryTime("Quota", now, now - WINDOW_MS, 0), undefined);
  assert.equal(retryTime("rate limited", now, now, MAX_RETRIES), undefined);
});

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "council-recovery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "cases", "secret-case", "runs", "2026-12-25-185500-991");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run.json"), "{}");
  const file = join(dir, "pause.json");
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  const due = () => writeFileSync(file, JSON.stringify({ ...read(), nextAt: Date.now() - 10 }));
  const fail = async () => { throw new Error("Weekly usage limit reached. Resets in 1h."); };
  return { dir, root, read, due, fail };
}

test("three automatic attempts maximum, persisted across worker launches with a private audit trail", async t => {
  const { dir, root, read, due, fail } = fixture(t);
  await assert.rejects(withRecovery(dir, false, false, fail), /Retry 1/);
  assert.equal(read().used, 0);
  await retryDue(root, async () => assert.fail("too early"));
  for (let i = 1; i <= MAX_RETRIES; i++) {
    due();
    await assert.rejects(withRecovery(dir, true, false, fail), /limit reached/);
    assert.equal(read().used, i);
  }
  assert.equal(read().state, "exhausted");
  assert.equal(read().nextAt, undefined);
  await assert.rejects(withRecovery(dir, true, false, fail), /No retry due/);
  const events = readFileSync(join(dir, "notifications.jsonl"), "utf8");
  assert.match(events, /budget exhausted/);
  assert.doesNotMatch(events, /secret-case|Weekly usage/);
});

test("one worker owns the checkpoint, and cancellation or opt-out prevents subsequent auto execution", async t => {
  const { dir, root, read, due, fail } = fixture(t);
  await assert.rejects(withRecovery(dir, false, false, fail));
  due();
  await withRecovery(dir, true, false, async () => {
    await assert.rejects(withRecovery(dir, false, false, fail), /already running/);
    assert.throws(() => cancelRetry(root, "secret-case"), /already running/);
  });
  assert.equal(retryList(root).length, 0);
  await assert.rejects(withRecovery(dir, false, false, fail));
  cancelRetry(root, "secret-case");
  assert.equal(read().state, "cancelled");
  await assert.rejects(withRecovery(dir, true, false, fail), /No retry due/);
  await assert.rejects(withRecovery(dir, false, true, fail));
  assert.equal(read().state, "manual");
  assert.equal(read().nextAt, undefined);
  await withRecovery(dir, false, false, async () => {});
  assert.equal(existsSync(join(dir, "pause.json")), false);
});

test("a checkpoint that fails before reservation stops after one check, without losing a scheduled backoff", async t => {
  const { dir, root, read, due, fail } = fixture(t);
  await assert.rejects(withRecovery(dir, false, false, fail));
  due();
  await retryDue(root, () => withRecovery(dir, true, false, fail));
  assert.equal(read().state, "scheduled");
  assert.equal(read().used, 1);
  due();
  rmSync(join(dir, "run.json"));
  let attempts = 0;
  const broken = async () => { attempts++; throw new Error("Unknown run"); };
  await retryDue(root, broken);
  await retryDue(root, broken);
  assert.equal(attempts, 1);
  assert.equal(read().state, "manual");
  assert.equal(read().nextAt, undefined);
  assert.match(readFileSync(join(dir, "notifications.jsonl"), "utf8"), /Could not open checkpoint/);
});
