import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { buildDossier, readCase } from "../lib/intake.ts";
import { resolveRoles } from "../lib/presets.ts";
import { createSessionRunner, loadOrCreateState, saveStateAtomic, validateRoster } from "../lib/runner.ts";
import { holdTribunal } from "../lib/tribunal.ts";
import type { Run, Seat } from "../lib/types.ts";
import { fill } from "./stand-in.ts";

const project = dirname(import.meta.dirname);

test("validateRoster rejects blank or duplicate Seat.id across seats, fallbacks, and arbiter", () => {
  const s = (id: string, instance = id, model = id): Seat => ({ id, name: id, instance, model, options: {} });
  assert.throws(() => validateRoster({ seats: [s("a")] }), /two to five/);
  assert.throws(() => validateRoster({ seats: [s(" "), s("b")] }), /non-empty id/);
  assert.throws(() => validateRoster({ seats: [s("a"), s("a")] }), /Duplicate seat id "a"/);
  assert.throws(() => validateRoster({ seats: [s("a"), s("b")], fallbacks: [s("b")] }), /Duplicate seat id "b"/);
  assert.throws(() => validateRoster({ seats: [s("a"), s("b")], arbiter: s("a") }), /Duplicate seat id "a"/);

  const ok = validateRoster({
    seats: [s("a", "inst1", "m1"), s("b", "inst2", "m2")],
    arbiter: s("arb", "inst1", "m1"),
  });
  assert.equal(ok.warnings.length, 1);
  assert.match(ok.warnings[0], /shares model/);
});

test("validate-before-save: invalid filings never brick resume and accepted retry saves canonically", () => {
  const root = mkdtempSync(join(tmpdir(), "council-vbs-"));
  for (const part of ["bin", "lib", "seats.json", "package.json"]) {
    cpSync(join(project, part), join(root, part), { recursive: true });
  }
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "cases", "vbs"), { recursive: true });
  writeFileSync(join(root, "cases", "vbs", "case.md"), "# VBS Check\n\nVerify resume after bad context.\n");
  const env = { ...process.env, FAKE_T3: root, T3CODE_CLI_PATH: join(project, "test", "fake-t3.ts") };
  const runCli = (...args: string[]) =>
    spawnSync(process.execPath, [join(root, "bin", "council.ts"), ...args], { env, encoding: "utf8" });

  // Force 2 seats (gpt and claude) to return wrong contextId twice -> round aborts with < 2 seats
  writeFileSync(join(root, "bad-context"), "gpt|claude");
  const failed = runCli("start", "vbs");
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /council\.ts resume vbs/);

  const runDir = join(root, "cases", "vbs", "runs", readdirSync(join(root, "cases", "vbs", "runs"))[0]);
  // Neither failed seat has a cached invalid step file, while gemini's valid step IS cached!
  assert.ok(!existsSync(join(runDir, "steps", "1-answer-gpt.json")));
  assert.ok(!existsSync(join(runDir, "steps", "1-answer-claude.json")));
  assert.ok(existsSync(join(runDir, "steps", "1-answer-gemini.json")));

  // Providers become healthy -> resume re-asks gpt & claude, skips gemini, and finishes cleanly!
  rmSync(join(root, "bad-context"));
  const resumed = runCli("resume", "vbs");
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.ok(existsSync(join(runDir, "result.html")));
  rmSync(root, { recursive: true, force: true });
});

test("concurrent double failover + multi-hop backup chain replays byte-identical blackboard on resume", async () => {
  const dir = mkdtempSync(join(tmpdir(), "council-double-failover-"));
  writeFileSync(join(dir, "case.md"), "# Double Failover\n\nAudit.\n");
  const { contextId } = await buildDossier(dir, join(dir, "dossier"));
  const seat = (id: string, name: string): Seat => ({ id, name, instance: id, model: id, options: {} });
  const seats = [seat("s0", "Primary 0"), seat("s1", "Primary 1"), seat("s2", "Primary 2")];
  const fallbacks = [seat("b0", "Backup 0"), seat("b1", "Backup 1"), seat("b2", "Backup 2")];
  const arbiter = seat("arb", "Arbiter");

  const state = loadOrCreateState(dir, seats, { aliasSeed: "seed-a", roleSeed: "seed-r" });
  const run: Run = {
    id: "df/1",
    ...readCase("# Double Failover\n\nAudit.\n"),
    root: dir,
    dir,
    contextId,
    seats,
    fallbacks,
    arbiter,
    failover: true,
    web: false,
    mode: "tribunal",
    preset: "implementation",
    roles: resolveRoles(seats, { preset: "implementation", force: true, roleSeed: state.roleSeed }),
  };

  // Run 1: s2 fails faster than s0, b0 also fails (multi-hop -> b1/b2), and we abort at Phase 4!
  const stepCache = new Map<string, any>();
  const papersRun1: Record<string, string> = {};
  const makeAsk = (abortAtArbiter: boolean) => async (step: string, s: Seat, _brief: string, schema: any, thread?: string) => {
    if (stepCache.has(step)) return stepCache.get(step);
    if (step === "1-discover-s2") {
      await pause(5);
      throw new Error("s2 quota");
    }
    if (step === "1-discover-s0") {
      await pause(25);
      throw new Error("s0 quota");
    }
    if (step === "1-discover-b0") {
      throw new Error("b0 quota");
    }
    if (step === "1-discover-b2") await pause(2);
    if (step === "1-discover-b1") await pause(20);
    if (step === "4-arbiter" && abortAtArbiter) throw new Error("arbiter offline");

    const value = fill(schema, (key, path) => {
      if (key === "contextId") return run.contextId;
      if (key === "issues") {
        return [
          {
            title: `Issue from ${s.id}`,
            severity: "MAJOR",
            anchor: "case.md L1",
            quote: "",
            claim: "Claim",
            evidence: "Proof",
            remedy: "Fix",
            confidence: 80,
            falsificationTest: "Test",
          },
        ];
      }
      if (key === "stance") return "verify";
      if (key === "rationale") return "Verified against dossier.";
      if (key === "counterEvidence") return "Checked case.md.";
      if (key === "ruling" && path.startsWith("adjudications.")) return "adopted";
      if (key === "epistemicIndependence" || key === "falsificationRigor" || key === "evidenceGrounding" || key === "logicalCoherence") return 5;
      if (key === "confidence" || key === "overallConfidence" || key === "finalConfidence") return 85;
      return undefined;
    });
    const sub = { thread: thread ?? `thread-${s.id}`, value };
    stepCache.set(step, sub);
    return sub;
  };

  await assert.rejects(
    holdTribunal(run, {
      ask: makeAsk(true),
      drop: () => {},
      paper: (name, words) => {
        papersRun1[name] = words;
        return `papers/${name}.md`;
      },
      state,
      saveState: (next) => saveStateAtomic(dir, next),
    }),
  );

  // Resume from persisted steps/state.json with Arbiter now online -> byte-identical 4-blackboard.md!
  const reloadedState = loadOrCreateState(dir, seats);
  const papersRun2: Record<string, string> = {};
  const result = await holdTribunal(run, {
    ask: makeAsk(false),
    drop: () => {},
    paper: (name, words) => {
      papersRun2[name] = words;
      return `papers/${name}.md`;
    },
    state: reloadedState,
    saveState: (next) => saveStateAtomic(dir, next),
  });

  assert.equal(papersRun2["4-blackboard"], papersRun1["4-blackboard"]);
  // All 3 slots remained active via multi-hop backup chain (b0 failed, b1 & b2 took over s2 & s0)
  assert.equal(Object.keys(result.aliases).length, 3);
  assert.ok("s1" in result.aliases);
  assert.ok("b1" in result.aliases);
  assert.ok("b2" in result.aliases);
  rmSync(dir, { recursive: true, force: true });
});

test("createSessionRunner keeps activeSeats intact when scheduledSeats is a subset (selective round)", async () => {
  const seat = (id: string): Seat => ({ id, name: id, instance: id, model: id, options: {} });
  const seats = [seat("a"), seat("b"), seat("c")];
  const run: Run = {
    id: "sel/1",
    title: "Selective",
    root: "/tmp",
    dir: "/tmp",
    contextId: "abc",
    seats,
    criteria: [{ id: "right", name: "Right", meaning: "" }],
    web: false,
  };
  const runner = createSessionRunner(run, {
    ask: async (_step, s) => ({ thread: `t-${s.id}`, value: { ok: true } as any }),
    drop: () => {},
    paper: (n) => n,
  });

  // Schedule ONLY 1 seat (seat "a") -> must NOT drop healthy unscheduled seats "b" and "c" or throw < 2 quorum!
  const out = await runner.runRound({
    name: "3-rebut",
    scheduledSeats: [seats[0]],
    question: () => ({ brief: "go", schema: {} }),
    flaw: () => null,
  });
  assert.deepEqual(Object.keys(out), ["a"]);
  assert.deepEqual(runner.activeSeats().map((s) => s.id), ["a", "b", "c"]);
  assert.equal(runner.absent.length, 0);
});
