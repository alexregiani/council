import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import * as XLSX from "xlsx";
import {
  type BlindJudgeFiling,
  computeBenchmarkStats,
  type ContenderRunRecord,
  renderBenchmarkHtml,
  validateBlindJudgeFiling,
} from "../lib/benchmark.ts";
import { compileRunTelemetry } from "../lib/telemetry.ts";
import type { Run, Seat } from "../lib/types.ts";

const project = dirname(import.meta.dirname);

test("computeBenchmarkStats removes judge scale bias, computes cross-family scores, verifies critical flaw quotes, and identifies Pareto frontier", () => {
  const gpt: Seat = { id: "gpt", name: "GPT-6.3", instance: "codex", model: "gpt-6.3", options: {} };
  const claude: Seat = { id: "claude", name: "Claude Opus", instance: "claude", model: "claude-opus", options: {} };
  const gemini: Seat = { id: "gemini", name: "Gemini Neon", instance: "antigravity", model: "gemini-4-neon", options: {} };

  const dummyRun = (id: string, dir: string): Run => ({
    id,
    title: "Contract Audit",
    root: "/tmp",
    dir,
    contextId: "ctx123",
    seats: [gpt, claude, gemini],
    criteria: [{ id: "right", name: "Right", meaning: "" }],
    web: false,
  });

  const makeContender = (
    contenderId: string,
    label: string,
    method: "solo" | "council" | "tribunal",
    primaryFamily: "openai" | "anthropic" | "google" | "multi",
    answer: string,
    durationMs: number,
    inputChars: number,
    outputChars: number,
  ): ContenderRunRecord => {
    const telemetry = compileRunTelemetry(
      dummyRun(contenderId, "/tmp/nonexistent"),
      {
        runStartedAtMs: 1000,
        steps: [
          {
            step: "1-step",
            seatId: "gpt",
            seatName: "GPT",
            providerInstance: "codex",
            model: "gpt",
            startedAtMs: 1000,
            endedAtMs: 1000 + durationMs,
            attempts: 1,
            validationRetries: 0,
            status: "ok",
            promptChars: inputChars,
            referencedFilesChars: 0,
            effectiveInputChars: inputChars,
            outputChars,
          },
        ],
        threadLastItems: {},
        threadAccumulatedChars: {},
      },
      undefined,
      method,
    );
    return {
      contenderId,
      label,
      method,
      primaryFamily,
      modelCount: method === "solo" ? 1 : 3,
      answer,
      telemetry,
      runDir: "/tmp",
    };
  };

  const contenders: ContenderRunRecord[] = [
    makeContender("solo-gpt", "Solo GPT", "solo", "openai", "Cap liability at $10,000 total.", 8_000, 8_000, 2_000),
    makeContender("solo-claude", "Solo Claude", "solo", "anthropic", "Uncapped confidentiality waiver flaw remains.", 9_000, 8_000, 2_400),
    makeContender("tribunal", "Tribunal (lawyers)", "tribunal", "multi", "Super-cap confidentiality at 2x fees and close survival trap.", 25_000, 36_000, 8_000),
  ];

  // GPT judge is harsh overall (low raw numbers) AND slightly favors Solo GPT;
  // Claude judge is generous overall; Gemini judge is middle.
  const filingGpt: BlindJudgeFiling = {
    contextId: "ctx123",
    entries: {
      A: {
        checked: "Verified cap math.",
        axes: { correctness: 7, completeness: 6, specificity: 7, actionability: 7 },
        flaws: [{ quote: "Cap liability at $10,000", defect: "Too low for enterprise deal", critical: true }],
      },
      B: {
        checked: "Checked carve-outs.",
        axes: { correctness: 5, completeness: 5, specificity: 6, actionability: 6 },
        flaws: [
          { quote: "Uncapped confidentiality waiver flaw", defect: "Leaves uncapped exposure", critical: true },
          { quote: "hallucinated quote not in text", defect: "Unverified quote", critical: true },
        ],
      },
      C: {
        checked: "Verified 2x super-cap and survival.",
        axes: { correctness: 9, completeness: 8, specificity: 9, actionability: 9 },
        flaws: [],
      },
    },
    ranking: ["C", "A", "B"],
    summary: "Entry C closed every loophole cleanly.",
  };

  const filingClaude: BlindJudgeFiling = {
    contextId: "ctx123",
    entries: {
      A: {
        checked: "Checked cap.",
        axes: { correctness: 7, completeness: 7, specificity: 7, actionability: 7 },
        flaws: [{ quote: "Cap liability at $10,000", defect: "Arbitrary cap", critical: true }],
      },
      B: {
        checked: "Checked clause.",
        axes: { correctness: 8, completeness: 7, specificity: 7, actionability: 8 },
        flaws: [{ quote: "Uncapped confidentiality", defect: "Uncapped carve-out", critical: true }],
      },
      C: {
        checked: "Checked all clauses.",
        axes: { correctness: 10, completeness: 9, specificity: 10, actionability: 9 },
        flaws: [],
      },
    },
    ranking: ["C", "B", "A"],
    summary: "Entry C is comprehensive and accurate.",
  };

  const filingGemini: BlindJudgeFiling = {
    contextId: "ctx123",
    entries: {
      A: {
        checked: "Checked cap.",
        axes: { correctness: 6, completeness: 6, specificity: 6, actionability: 6 },
        flaws: [{ quote: "$10,000", defect: "Under-capped", critical: true }],
      },
      B: {
        checked: "Checked waiver.",
        axes: { correctness: 6, completeness: 6, specificity: 6, actionability: 6 },
        flaws: [{ quote: "Uncapped confidentiality", defect: "Uncapped risk", critical: true }],
      },
      C: {
        checked: "Checked super-cap.",
        axes: { correctness: 9, completeness: 9, specificity: 9, actionability: 9 },
        flaws: [],
      },
    },
    ranking: ["C", "A", "B"],
    summary: "Entry C wins decisively.",
  };

  assert.equal(validateBlindJudgeFiling(filingGpt, "ctx123", ["A", "B", "C"]), null);
  assert.match(
    validateBlindJudgeFiling({ ...filingGpt, ranking: ["C", "A", "A"] }, "ctx123", ["A", "B", "C"]) ?? "",
    /exactly once/,
  );

  const map = { A: "solo-gpt", B: "solo-claude", C: "tribunal" };
  const bench = computeBenchmarkStats({
    benchmarkId: "msa/bench-1",
    caseName: "msa",
    title: "MSA Review",
    preset: "lawyers",
    contextId: "ctx123",
    startedAtIso: "2026-12-25T00:00:00Z",
    endedAtIso: "2026-12-25T00:05:00Z",
    contenders,
    judgeRuns: [
      { judge: gpt, letterToContenderId: map, filing: filingGpt },
      { judge: claude, letterToContenderId: map, filing: filingClaude },
      { judge: gemini, letterToContenderId: map, filing: filingGemini },
    ],
  });

  assert.equal(bench.contenders[0].contenderId, "tribunal");
  assert.equal(bench.contenders[0].rankOverall, 1);
  assert.ok(bench.contenders[0].liftOverBestSolo > 15);
  assert.equal(bench.contenders[0].meanCriticalFlaws, 0);
  assert.equal(bench.contenders[0].criticalFlawReductionPct, 100);
  assert.equal(bench.contenders[0].pairwiseWinRatePct, 100);
  assert.equal(bench.contenders[0].isParetoOptimal, true);

  // Hallucinated flaw quote in GPT judge's Entry B critique was rejected by quote verifier (only 1 verified critical flaw, not 2!)
  const gptOnClaude = bench.judgments.find((j) => j.judgeId === "gpt" && j.contenderId === "solo-claude")!;
  assert.equal(gptOnClaude.criticalFlawsTotal, 2);
  assert.equal(gptOnClaude.criticalFlawsVerified, 1);

  // Cross-family score excludes GPT's self-rating on solo-gpt
  const soloGptStats = bench.contenders.find((c) => c.contenderId === "solo-gpt")!;
  assert.ok(soloGptStats.crossFamilyScore < soloGptStats.biasCorrectedScore);

  const html = renderBenchmarkHtml(bench);
  assert.match(html, /Pareto Frontier/);
  assert.match(html, /<svg/);
  assert.doesNotMatch(html, /<script/);
});

test("CLI runs leak-proof isolated staging, exports per-run telemetry.xlsx, runs council benchmark, and aggregates council stats", () => {
  const root = mkdtempSync(join(tmpdir(), "council-bench-e2e-"));
  for (const part of ["bin", "lib", "seats.json", "package.json"]) {
    cpSync(join(project, part), join(root, part), { recursive: true });
  }
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "cases", "pricing", "sources"), { recursive: true });
  writeFileSync(join(root, "cases", "pricing", "case.md"), "# Pricing Test\n\nAudit the pricing schedule.\n");
  writeFileSync(join(root, "cases", "pricing", "sources", "schedule.md"), "# Schedule\nTier 1 is $5,000.\n");

  const env = { ...process.env, FAKE_T3: root, T3CODE_CLI_PATH: join(project, "test", "fake-t3.ts") };
  const runCli = (...args: string[]) =>
    spawnSync(process.execPath, [join(root, "bin", "council.ts"), ...args], { env, encoding: "utf8" });

  // 1. Standard start run produces telemetry.json + deliverables/telemetry.xlsx + SVG Gantt in result.html
  //    AND uses isolated /tmp/council-stage-* paths in briefs so seats never receive cases/<name>/runs/ paths!
  const startRes = runCli("start", "pricing", "--mode", "tribunal", "--preset", "proposal");
  assert.equal(startRes.status, 0, startRes.stderr);

  const calls = readFileSync(join(root, "calls.ndjson"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { verb: string; model: string; message: string });
  assert.ok(
    calls.every((c) => !c.message.includes(join(root, "cases", "pricing", "runs"))),
    "AI briefs must point only to isolated stageDir, never cases/<name>/runs/ where steps/*.json live",
  );

  const runDir = join(root, "cases", "pricing", "runs", readdirSync(join(root, "cases", "pricing", "runs"))[0]);
  assert.ok(existsSync(join(runDir, "telemetry.json")));
  assert.ok(existsSync(join(runDir, "deliverables", "telemetry.xlsx")));
  assert.ok(existsSync(join(runDir, "deliverables", "telemetry-steps.csv")));
  assert.ok(existsSync(join(runDir, "deliverables", "telemetry-phases.csv")));
  assert.ok(existsSync(join(runDir, "deliverables", "telemetry-seats.csv")));
  assert.match(readFileSync(join(runDir, "result.html"), "utf8"), /Hard Telemetry &amp; Execution Gantt/);

  const telWb = XLSX.read(readFileSync(join(runDir, "deliverables", "telemetry.xlsx")));
  assert.deepEqual(telWb.SheetNames, ["Summary", "Phases", "Seats", "Steps"]);

  // 2. Head-to-head benchmark command runs Solo vs. Tribunal + blind judges -> CSVs + benchmark.xlsx + benchmark.html
  const benchRes = runCli(
    "benchmark",
    "pricing",
    "--methods",
    "solo,tribunal",
    "--solo",
    "gpt,claude",
    "--preset",
    "proposal",
    "--no-verify",
  );
  assert.equal(benchRes.status, 0, benchRes.stderr);
  assert.match(benchRes.stdout, /Benchmark "Pricing Test" complete/);

  const benchDir = join(
    root,
    "cases",
    "pricing",
    "benchmarks",
    readdirSync(join(root, "cases", "pricing", "benchmarks"))[0],
  );
  for (const rel of [
    "benchmark.json",
    "benchmark.md",
    "benchmark.html",
    "benchmark.xlsx",
    "csv/contenders.csv",
    "csv/judgments.csv",
    "csv/pairwise.csv",
    "csv/steps.csv",
    "csv/phases.csv",
  ]) {
    assert.ok(existsSync(join(benchDir, rel)), `missing ${rel}`);
  }
  const benchWb = XLSX.read(readFileSync(join(benchDir, "benchmark.xlsx")));
  assert.deepEqual(benchWb.SheetNames, ["Contenders", "TidyJudgments", "Pairwise", "Phases", "Steps"]);

  // 3. Longitudinal `council stats` aggregates both the run and the benchmark into cases/_metrics/
  const statsRes = runCli("stats");
  assert.equal(statsRes.status, 0, statsRes.stderr);
  const statsJson = JSON.parse(statsRes.stdout) as { runsCount: number; benchmarksCount: number; outDir: string };
  assert.equal(statsJson.runsCount, 1);
  assert.equal(statsJson.benchmarksCount, 1);
  assert.ok(existsSync(join(statsJson.outDir, "all-metrics.xlsx")));
  assert.ok(existsSync(join(statsJson.outDir, "all-runs.csv")));
  assert.ok(existsSync(join(statsJson.outDir, "all-benchmark-contenders.csv")));

  rmSync(root, { recursive: true, force: true });
});
