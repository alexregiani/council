import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  assertHarnessWalls,
  materializeVerificationProbe,
  probeTokenFor,
  resolveSandboxDir,
  unlockWritableTree,
  writeReadOnlyStagedPaper,
} from "../lib/harness.ts";
import { buildDossier, dossierIdentity } from "../lib/intake.ts";
import { auditVerificationTraces, claimsExecutedVerification, isQuantitativeTask } from "../lib/rigor.ts";
import { cleanupIsolatedStage, prepareIsolatedStage, writeAtomic } from "../lib/runner.ts";
import { separateArbiter } from "./stand-in.ts";

const project = dirname(import.meta.dirname);

test("OS read-only walls lock staged dossier/papers and reject sandboxes inside the project root", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "council-wall-unit-")));
  const customSandbox = join(tmpdir(), `council-ext-sandbox-${process.pid}-${Date.now()}`);
  t.after(() => {
    unlockWritableTree(customSandbox);
    rmSync(customSandbox, { recursive: true, force: true });
    unlockWritableTree(root);
    rmSync(root, { recursive: true, force: true });
  });

  const caseDir = join(root, "cases", "deal");
  mkdirSync(join(caseDir, "sources"), { recursive: true });
  writeFileSync(join(caseDir, "case.md"), "# Deal Audit\nCheck all clauses.\n");
  writeFileSync(join(caseDir, "sources", "msa.md"), "Clause 1: Cap is $50,000.\n");

  const runDir = join(caseDir, "runs", "r1");
  mkdirSync(join(runDir, "papers"), { recursive: true });
  const built = await buildDossier(caseDir, join(runDir, "dossier"));
  const identity = dossierIdentity(join(runDir, "dossier"));

  // Reject any sandbox configured inside or equal to root
  const prevEnv = process.env.COUNCIL_SANDBOX_DIR;
  try {
    process.env.COUNCIL_SANDBOX_DIR = root;
    assert.throws(() => resolveSandboxDir(root), /Harness wall violation/);
    process.env.COUNCIL_SANDBOX_DIR = join(root, "cases", "sub-sandbox");
    assert.throws(() => resolveSandboxDir(root), /Harness wall violation/);

    process.env.COUNCIL_SANDBOX_DIR = customSandbox;
    const sandbox = resolveSandboxDir(root);
    assert.ok(!sandbox.startsWith(root));
    assert.equal(statSync(sandbox).mode & 0o222, 0, "sandbox directory must have no write bits (0o555)");
    assert.deepEqual(readdirSync(sandbox), ["README.md"]);
    assert.equal(statSync(join(sandbox, "README.md")).mode & 0o222, 0);

    const stageDir = prepareIsolatedStage(runDir);
    try {
      // Dossier & papers are locked read-only; scratch is writable
      assert.equal(statSync(join(stageDir, "dossier")).mode & 0o222, 0);
      assert.equal(statSync(join(stageDir, "dossier", "INDEX.md")).mode & 0o222, 0);
      assert.equal(statSync(join(stageDir, "dossier", "files", "msa.md")).mode & 0o222, 0);
      assert.equal(statSync(join(stageDir, "papers")).mode & 0o222, 0);
      assert.notEqual(statSync(join(stageDir, "scratch")).mode & 0o200, 0);

      writeAtomic(join(runDir, "papers", "1-slot-1.md"), "Canonical paper\n");
      const stagedPaper = writeReadOnlyStagedPaper(stageDir, "1-slot-1.md", "Canonical paper\n", writeAtomic);
      assert.equal(statSync(stagedPaper).mode & 0o222, 0);
      assert.equal(statSync(join(stageDir, "papers")).mode & 0o222, 0);

      // Clean wall check passes
      assertHarnessWalls({
        root,
        runDir,
        stageDir,
        contextId: built.contextId,
        expectedIdentity: identity,
      });

      // Injecting a rogue file in stageDir fails wall verification immediately
      writeFileSync(join(stageDir, "rogue.txt"), "exfiltrated");
      assert.throws(
        () =>
          assertHarnessWalls({
            root,
            runDir,
            stageDir,
            contextId: built.contextId,
            expectedIdentity: identity,
          }),
        /Harness wall violation: unexpected entry "rogue\.txt"/,
      );
      rmSync(join(stageDir, "rogue.txt"));

      // Tampering with a staged paper fails wall verification immediately
      chmodSync(join(stageDir, "papers"), 0o700);
      chmodSync(stagedPaper, 0o600);
      writeFileSync(stagedPaper, "Tampered paper\n");
      assert.throws(
        () =>
          assertHarnessWalls({
            root,
            runDir,
            stageDir,
            contextId: built.contextId,
            expectedIdentity: identity,
          }),
        /Harness wall violation: staged paper "1-slot-1\.md"/,
      );
    } finally {
      cleanupIsolatedStage(stageDir);
    }
  } finally {
    if (prevEnv === undefined) delete process.env.COUNCIL_SANDBOX_DIR;
    else process.env.COUNCIL_SANDBOX_DIR = prevEnv;
  }
});

test("verification probes isolate concurrent seat receipts without leaking seat IDs and remain deterministic across resume", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-probe-unit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const caseDir = join(root, "cases", "math");
  mkdirSync(join(caseDir, "sources"), { recursive: true });
  writeFileSync(join(caseDir, "case.md"), "# Math Check\n");
  writeFileSync(join(caseDir, "sources", "nums.csv"), "item,amount\nA,1250\nB,3750\n");

  const runDir = join(caseDir, "runs", "r1");
  await buildDossier(caseDir, join(runDir, "dossier"));
  const stageDir = prepareIsolatedStage(runDir);
  t.after(() => cleanupIsolatedStage(stageDir));

  // Token stability across resume
  assert.equal(probeTokenFor("seed-1", "1-discover-gpt"), probeTokenFor("seed-1", "1-discover-gpt"));
  assert.notEqual(probeTokenFor("seed-1", "1-discover-gpt"), probeTokenFor("seed-1", "1-discover-claude"));

  const probeGpt = materializeVerificationProbe(stageDir, "seed-1", "1-discover-gpt");
  const probeClaude = materializeVerificationProbe(stageDir, "seed-1", "1-discover-claude");
  assert.doesNotMatch(probeGpt.probePath, /gpt|claude/i);
  assert.doesNotMatch(probeClaude.probePath, /gpt|claude/i);
  assert.equal(statSync(probeGpt.probePath).mode & 0o222, 0, "probe script must be non-writable (0o555)");

  // Execute expression reading from staged dossier cwd + one failing run on GPT's probe only
  const okRun = spawnSync(
    process.execPath,
    [
      probeGpt.probePath,
      'fs.readFileSync("files/nums.csv", "utf8").trim().split("\\n").slice(1).reduce((s, l) => s + Number(l.split(",")[1]), 0)',
    ],
    { encoding: "utf8" },
  );
  assert.equal(okRun.status, 0, okRun.stderr);
  assert.equal(okRun.stdout.trim(), "5000");

  const failRun = spawnSync(process.execPath, [probeGpt.probePath, "process.exit(3)"], { encoding: "utf8" });
  assert.equal(failRun.status, 3);

  assert.deepEqual(probeGpt.readReceipts(), { executions: 1, failures: 1 });
  assert.deepEqual(probeClaude.readReceipts(), { executions: 0, failures: 0 });
});

test("auditVerificationTraces flags fabricated script claims in any domain and unverified quantitative audits", () => {
  assert.equal(isQuantitativeTask("accountants", "# Audit"), true);
  assert.equal(isQuantitativeTask("lawyers", "# Audit\nJournal format: de-DE EUR 2"), true);
  assert.equal(isQuantitativeTask("lawyers", "# Contract review"), false);
  assert.equal(claimsExecutedVerification("I ran a Python script to sum all 47 rows and confirmed $12,400."), true);
  assert.equal(claimsExecutedVerification("Inspected Section 8.2 limitation of liability clause."), false);

  // 1. Fabricated script execution claim in a non-quantitative domain triggers UNVERIFIED_ARITHMETIC when execs = 0
  const fabricated = auditVerificationTraces({
    steps: [{ step: "1-discover-gpt", seatId: "gpt", verifyExecutions: 0 }],
    claims: [
      {
        round: "1-discover",
        step: "1-discover-gpt",
        seat: "gpt",
        text: "I ran a Node script to verify the fee cap schedule.",
      },
    ],
    quantitative: false,
    hasHarnessProbe: false,
  });
  assert.equal(fabricated.length, 1);
  assert.equal(fabricated[0].code, "UNVERIFIED_ARITHMETIC");

  // 2. Same claim with >=1 recorded probe execution emits 0 alerts
  const truthful = auditVerificationTraces({
    steps: [{ step: "1-discover-gpt", seatId: "gpt", verifyExecutions: 1 }],
    claims: [
      {
        round: "1-discover",
        step: "1-discover-gpt",
        seat: "gpt",
        text: "I ran a Node script to verify the fee cap schedule.",
      },
    ],
    quantitative: true,
    hasHarnessProbe: true,
  });
  assert.equal(truthful.length, 0);

  // 3. Quantitative run with active harness probe flags 0-script mental-math discovery, while non-quantitative does not
  const quantSelfReport = auditVerificationTraces({
    steps: [{ step: "1-discover-claude", seatId: "claude", verifyExecutions: 0 }],
    claims: [
      {
        round: "1-discover",
        step: "1-discover-claude",
        seat: "claude",
        text: "Checked revenue totals visually.",
        requireScriptIfQuantitative: true,
      },
    ],
    quantitative: true,
    hasHarnessProbe: true,
  });
  assert.equal(quantSelfReport.length, 1);
  assert.equal(quantSelfReport[0].seat, "claude");
});

test("CLI dispatches seats in an outside-repo 0o555 sandbox and distinguishes self-report from observable script traces", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "council-harness-e2e-")));
  const sandboxDir = join(tmpdir(), `council-cli-sandbox-${process.pid}-${Date.now()}`);
  t.after(() => {
    unlockWritableTree(sandboxDir);
    rmSync(sandboxDir, { recursive: true, force: true });
    unlockWritableTree(root);
    rmSync(root, { recursive: true, force: true });
  });

  for (const part of ["bin", "lib", "seats.json", "package.json"]) {
    cpSync(join(project, part), join(root, part), { recursive: true });
  }
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
  separateArbiter(root);
  mkdirSync(join(root, "cases", "ledger", "sources"), { recursive: true });
  writeFileSync(join(root, "cases", "ledger", "case.md"), "# Ledger Audit\n\nReconcile Q4 revenue schedule.\n");
  writeFileSync(join(root, "cases", "ledger", "sources", "q4.csv"), "line,usd\n1,100\n2,10\n");

  // Force fake-t3 to require explicit `t3 project add` for the outside-repo sandbox
  writeFileSync(join(root, "require-project-add"), "");

  const env = {
    ...process.env,
    FAKE_T3: root,
    COUNCIL_SANDBOX_DIR: sandboxDir,
    T3CODE_CLI_PATH: join(project, "test", "fake-t3.ts"),
  };
  const runCli = (...args: string[]) =>
    spawnSync(process.execPath, [join(root, "bin", "council.ts"), ...args], { env, encoding: "utf8" });

  // 1. Run WITHOUT `run-verify` -> sandbox auto-registered outside root, UNVERIFIED_ARITHMETIC emitted
  const unverified = runCli("start", "ledger", "--mode", "tribunal", "--preset", "accountants");
  assert.equal(unverified.status, 0, unverified.stderr);

  const addedProjects: string[] = JSON.parse(readFileSync(join(root, "added-projects.json"), "utf8"));
  assert.equal(addedProjects.length, 1);
  assert.equal(addedProjects[0], realpathSync(sandboxDir));
  assert.ok(!addedProjects[0].startsWith(root));

  const calls = readFileSync(join(root, "calls.ndjson"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { verb: string; project?: string; message: string });
  const starts = calls.filter((c) => c.verb === "start");
  assert.ok(starts.length >= 4);
  assert.ok(
    starts.every((c) => c.project === realpathSync(sandboxDir) && !c.project!.startsWith(root)),
    "Every child thread must start in the isolated outside-repo sandbox, never in the repo containing cases/",
  );

  const runsParent = join(root, "cases", "ledger", "runs");
  const firstRunDir = join(runsParent, readdirSync(runsParent).sort()[0]);
  const firstRes = JSON.parse(readFileSync(join(firstRunDir, "result.json"), "utf8"));
  assert.ok(firstRes.rigor.alerts.some((a: { code: string }) => a.code === "UNVERIFIED_ARITHMETIC"));
  assert.ok(firstRes.artifacts.checks.some((c: { kind: string; passed: boolean }) => c.kind === "harness_wall" && c.passed));
  assert.ok(firstRes.telemetry.steps.every((s: { verifyExecutions: number }) => s.verifyExecutions === 0));

  // 2. Enable `run-verify` so simulated seats & benchmark judges execute their opaque `verify-<token>.mjs` probe
  writeFileSync(join(root, "run-verify"), "");
  const verified = runCli("start", "ledger", "--mode", "tribunal", "--preset", "accountants");
  assert.equal(verified.status, 0, verified.stderr);
  const secondRunDir = join(runsParent, readdirSync(runsParent).sort().at(-1)!);
  const secondRes = JSON.parse(readFileSync(join(secondRunDir, "result.json"), "utf8"));
  assert.equal(
    secondRes.rigor.alerts.filter((a: { code: string }) => a.code === "UNVERIFIED_ARITHMETIC").length,
    0,
  );
  assert.ok(
    secondRes.telemetry.steps.some(
      (s: { verifyExecutions: number; evidenceKind: string }) =>
        s.verifyExecutions === 1 && s.evidenceKind === "deterministic_script",
    ),
  );

  // 3. Benchmark judges also record observable `judgeVerifyExecutions` and `deterministic_script` in judgments.csv
  const bench = runCli(
    "benchmark",
    "ledger",
    "--methods",
    "solo",
    "--solo",
    "gpt,claude",
    "--preset",
    "accountants",
    "--judge-order",
    "single",
  );
  assert.equal(bench.status, 0, bench.stderr);
  const benchParent = join(root, "cases", "ledger", "benchmarks");
  const benchDir = join(benchParent, readdirSync(benchParent)[0]);
  const benchJson = JSON.parse(readFileSync(join(benchDir, "benchmark.json"), "utf8"));
  assert.ok(
    benchJson.judgments.every(
      (j: { judgeVerifyExecutions: number; judgeEvidenceKind: string }) =>
        j.judgeVerifyExecutions === 1 && j.judgeEvidenceKind === "deterministic_script",
    ),
  );
  assert.ok(
    !benchJson.allocation.warnings.some((w: string) => w.includes("observable verification script")),
  );
  assert.match(readFileSync(join(benchDir, "csv", "judgments.csv"), "utf8"), /1,deterministic_script/);
});
