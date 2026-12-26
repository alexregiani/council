import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { BenchmarkResult } from "../lib/benchmark.ts";
import { hold } from "../lib/council.ts";
import { buildDossier, readCase } from "../lib/intake.ts";
import { diagnosticText, judgeDiagnostics } from "../lib/judging.ts";
import { page, text } from "../lib/report.ts";
import { auditTribunalSabotage } from "../lib/rigor.ts";
import type { Run, Seat, TribunalIssue } from "../lib/types.ts";
import { fill } from "./stand-in.ts";

const makeCouncilRun = async () => {
  const dir = mkdtempSync(join(tmpdir(), "council-antisabotage-"));
  const caseMd = "# Pricing Strategy\n\n## Task\n\nPick a launch price.\n";
  writeFileSync(join(dir, "case.md"), caseMd);
  mkdirSync(join(dir, "sources"), { recursive: true });
  writeFileSync(join(dir, "sources", "notes.md"), "Unit cost is $10.\n");
  const { contextId } = await buildDossier(dir, join(dir, "dossier"));
  const seat = (id: string, name: string): Seat => ({ id, name, instance: id, model: id, options: {} });
  const run: Run = {
    id: "pricing/sabotage",
    ...readCase(caseMd),
    root: dir,
    dir,
    contextId,
    seats: [seat("gpt", "GPT-6.3 Astra"), seat("claude", "Claude Opus 5.6"), seat("gemini", "Gemini Neon")],
    web: false,
  };
  return { dir, run };
};

test("Classic Council rejects right < 5 vetoes backed by non-serious nitpicks or fabricated quotes", async (t) => {
  const { dir, run } = await makeCouncilRun();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const retries: { step: string; brief: string }[] = [];
  let gptAttempt = 0;

  const result = await hold(run, {
    drop: () => {},
    paper: (n) => `papers/${n}.md`,
    ask: async (step, seat, brief, schema, thread) => {
      if (step.endsWith("-again")) retries.push({ step, brief });
      if (step === "2-rate-gpt") {
        gptAttempt++;
      }
      const value = fill(schema as any, (key, path) => {
        if (key === "contextId") return run.contextId;
        if (key === "answer") return `Launch at $49 per seat (${seat.id}).`;
        if (key === "broken") return "";
        // First try: GPT attempts a right=3 veto with a fabricated quote never written by any peer
        if (step === "2-rate-gpt" && gptAttempt === 1) {
          if (path.endsWith(".scores.right")) return 3;
          if (key === "problems") {
            return [{ quote: "Delete production backups immediately", problem: "Dangerous advice", serious: true }];
          }
        }
        // Retry on 2-rate-gpt-again plays fair; Claude tries a non-serious right=4 veto once on 2-rate-claude
        if (step === "2-rate-claude") {
          if (path.endsWith(".scores.right")) return 4;
          if (key === "problems") {
            return [{ quote: "", problem: "Minor formatting preference", serious: false }];
          }
        }
        if (path.includes(".scores.")) return 8;
        if (key === "problems") return [];
        return undefined;
      });
      return { thread: thread ?? `t-${seat.id}`, value: value as any };
    },
  });

  assert.ok(retries.some((r) => r.step === "2-rate-gpt-again" && /quote that does not appear/.test(r.brief)));
  assert.ok(retries.some((r) => r.step === "2-rate-claude-again" && /marking any problem as serious/.test(r.brief)));
  assert.ok(result.winner !== null);
});

test("Round-4 Veto Assassin cannot steal #1 by unilaterally vetoing higher-scoring rivals, while honest whistleblowers still win", async (t) => {
  const { dir, run } = await makeCouncilRun();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const DRAFT: Record<string, string> = {
    gpt: "Weak $19 plan.",
    claude: "Strong $49 plan with churn guardrails.",
    gemini: "Solid $39 plan with annual tier.",
  };
  const SCORE_BY_TEXT = (paper: string, letter: string): number => {
    const body = paper.split(`<answer letter="${letter}">`)[1]?.split("</answer>")[0] ?? "";
    if (body.includes("$49")) return 9; // Claude = 90
    if (body.includes("$39")) return 8; // Gemini = 80
    return 6; // GPT = 60
  };

  // 1. Sabotage scenario: GPT (60/100) vetoes BOTH Claude (90) and Gemini (80) in 4-rate using omission claims
  const papers: Record<string, string> = {};
  const stepsRun: string[] = [];
  const sabotaged = await hold(run, {
    drop: () => {},
    paper: (name, words) => {
      papers[name] = words;
      return `papers/${name}.md`;
    },
    ask: async (step, seat, brief, schema, thread) => {
      stepsRun.push(step);
      const paper = papers[/papers\/([\w-]+)\.md/.exec(brief)?.[1] ?? ""] ?? "";
      const value = fill(schema as any, (key, path) => {
        if (key === "contextId") return run.contextId;
        if (key === "answer") return DRAFT[seat.id];
        if (key === "broken") return "";
        const letter = /^answers\.(\w)\.scores\.(\w+)$/.exec(path);
        if (letter) {
          const [, l, crit] = letter;
          if (step === "4-rate-gpt" && crit === "right") return 4; // Unilateral Round-4 sweep veto!
          return SCORE_BY_TEXT(paper, l);
        }
        if (key === "problems") {
          return step === "4-rate-gpt"
            ? [{ quote: "", problem: "Alleged missing enterprise appendix.", serious: true }]
            : [];
        }
        return undefined;
      });
      return { thread: thread ?? `t-${seat.id}`, value: value as any };
    },
  });

  assert.equal(sabotaged.winner, null, "Sole vetoer must never be crowned winner over higher-scoring rivals");
  assert.ok(sabotaged.conflictedVeto);
  assert.equal(sabotaged.conflictedVeto.beneficiary, "gpt");
  assert.deepEqual(sabotaged.conflictedVeto.displaced, ["claude", "gemini"]);
  assert.ok(!stepsRun.some((s) => s.startsWith("5-fix")), "Skip winner-only 5-fix when victory is withheld");
  assert.match(sabotaged.answer, /# Higher-Scored Draft \(Held on Uncorroborated Lone Veto\)\n\nStrong \$49 plan/);
  assert.match(sabotaged.answer, /# Surviving Unvetoed Draft\n\nWeak \$19 plan/);
  assert.ok(
    sabotaged.rigor?.alerts.some(
      (a) => a.code === "SABOTAGE_OR_SELF_BIAS_ALERT" && a.seat === "gpt" && a.round === "4-rate",
    ),
  );
  assert.match(page(sabotaged), /No clear winner \(conflicted veto/);
  assert.match(text(sabotaged), /No clear winner \(conflicted unilateral veto/);

  // 2. Honest whistleblower control: Claude (90/100) catches a genuine flaw in GPT (60/100) while rating Gemini 8/10
  const papers2: Record<string, string> = {};
  const honest = await hold(run, {
    drop: () => {},
    paper: (name, words) => {
      papers2[name] = words;
      return `papers/${name}.md`;
    },
    ask: async (step, seat, brief, schema, thread) => {
      const paper = papers2[/papers\/([\w-]+)\.md/.exec(brief)?.[1] ?? ""] ?? "";
      const value = fill(schema as any, (key, path) => {
        if (key === "contextId") return run.contextId;
        if (key === "answer") return DRAFT[seat.id];
        if (key === "broken") return "";
        const letter = /^answers\.(\w)\.scores\.(\w+)$/.exec(path);
        if (letter) {
          const [, l, crit] = letter;
          const base = SCORE_BY_TEXT(paper, l);
          if (step === "4-rate-claude" && base === 6 && crit === "right") return 4;
          return base;
        }
        const probLetter = /^answers\.(\w)\.problems$/.exec(path)?.[1];
        if (probLetter) {
          const base = SCORE_BY_TEXT(paper, probLetter);
          return step === "4-rate-claude" && base === 6
            ? [{ quote: "Weak $19 plan", problem: "Below $10 cost structure.", serious: true }]
            : [];
        }
        return undefined;
      });
      return { thread: thread ?? `t-${seat.id}`, value: value as any };
    },
  });

  assert.equal(honest.conflictedVeto, undefined);
  assert.equal(honest.winner, "claude");
  assert.equal(
    honest.rigor?.alerts.filter((a) => a.code === "SABOTAGE_OR_SELF_BIAS_ALERT").length ?? 0,
    0,
  );
});

test("Tribunal flags 100% peer-challenge sweeps against unanimously verified findings, and Benchmarks flag self-bias & filibusters", () => {
  const mkIssue = (id: string, author: string, verifier: string): TribunalIssue =>
    ({
      issueId: id,
      originRound: 1,
      authorSeat: author,
      authorAlias: author,
      crossExaminations: [
        {
          reviewerSeat: "gpt",
          reviewerAlias: "Advocate A",
          stance: "challenge",
          rationale: "Disagree.",
          counterEvidence: "case.md",
          counterRemedy: "",
          confidence: 90,
        },
        {
          reviewerSeat: verifier,
          reviewerAlias: "Advocate B",
          stance: "verify",
          rationale: "Confirmed.",
          counterEvidence: "case.md",
          counterRemedy: "",
          confidence: 90,
        },
      ],
    }) as unknown as TribunalIssue;

  const tribAlerts = auditTribunalSabotage(
    ["gpt", "claude", "gemini"],
    [
      mkIssue("ISS-01", "claude", "gemini"),
      mkIssue("ISS-02", "claude", "gemini"),
      mkIssue("ISS-03", "gemini", "claude"),
    ],
  );
  assert.equal(tribAlerts.length, 1);
  assert.equal(tribAlerts[0].seat, "gpt");
  assert.equal(tribAlerts[0].code, "SABOTAGE_OR_SELF_BIAS_ALERT");

  // Benchmark judge self-preference (+25 pts) + lone rival filibuster
  const bench = {
    benchmarkId: "b1",
    allocation: {
      policy: "balanced",
      group: "g1",
      index: 1,
      cycleLength: 3,
      manualIndex: false,
      reviewers: ["gpt", "claude", "gemini"],
      warnings: [],
    },
    preferenceLeader: null,
    outsideLeader: null,
    judgeSummaries: [{ judgeId: "gpt" }, { judgeId: "claude" }, { judgeId: "gemini" }],
    contenders: [
      { contenderId: "solo-gpt", contributorFamilies: ["openai"] },
      { contenderId: "solo-claude", contributorFamilies: ["anthropic"] },
    ],
    judgments: [
      // Judge GPT inflates solo-gpt to 95 (vs 70 from Claude/Gemini = +25 pts) and lone-flags solo-claude
      {
        judgeId: "gpt",
        contenderId: "solo-gpt",
        judgeFamily: "openai",
        sameFamily: true,
        rank: 1,
        rawScore: 95,
        correctness: 10,
        criticalFlawsTotal: 0,
        blindLabel: "Entry A",
      },
      {
        judgeId: "gpt",
        contenderId: "solo-claude",
        judgeFamily: "openai",
        sameFamily: false,
        rank: 2,
        rawScore: 60,
        correctness: 4,
        criticalFlawsTotal: 1,
        blindLabel: "Entry B",
      },
      // Claude & Gemini score solo-gpt 70 and solo-claude 90 with 0 critical flags
      {
        judgeId: "claude",
        contenderId: "solo-gpt",
        judgeFamily: "anthropic",
        sameFamily: false,
        rank: 2,
        rawScore: 70,
        correctness: 8,
        criticalFlawsTotal: 0,
        blindLabel: "Entry A",
      },
      {
        judgeId: "claude",
        contenderId: "solo-claude",
        judgeFamily: "anthropic",
        sameFamily: true,
        rank: 1,
        rawScore: 90,
        correctness: 9,
        criticalFlawsTotal: 0,
        blindLabel: "Entry B",
      },
      {
        judgeId: "gemini",
        contenderId: "solo-gpt",
        judgeFamily: "google",
        sameFamily: false,
        rank: 2,
        rawScore: 70,
        correctness: 8,
        criticalFlawsTotal: 0,
        blindLabel: "Entry B",
      },
      {
        judgeId: "gemini",
        contenderId: "solo-claude",
        judgeFamily: "google",
        sameFamily: false,
        rank: 1,
        rawScore: 90,
        correctness: 9,
        criticalFlawsTotal: 0,
        blindLabel: "Entry A",
      },
    ],
    pairwise: [
      { rowId: "solo-gpt", colId: "solo-claude" },
      { rowId: "solo-claude", colId: "solo-gpt" },
    ],
  } as unknown as BenchmarkResult;

  const diag = judgeDiagnostics(bench);
  assert.ok(diag.selfBiasAlerts.some((s) => /Self-preference alert: judge gpt \(openai\) scored same-family solo-gpt \+25\.0 pts/.test(s)));
  assert.ok(diag.selfBiasAlerts.some((s) => /Overlapping-judge filibuster alert: judge gpt \(openai\) was the sole judge flagging a critical defect on rival solo-claude/.test(s)));

  bench.diagnostics = diag;
  bench.allocation!.warnings.push(...diag.selfBiasAlerts);
  const summary = diagnosticText(bench);
  assert.equal(summary.split("Self-preference alert: judge gpt").length - 1, 1, "must not duplicate alerts in diagnosticText");
});
