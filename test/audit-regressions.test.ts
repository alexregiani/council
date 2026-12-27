// Synthetic controls from audits/2026-12-25. No model calls and no production cases.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { exportVerifiedArtifacts, extractMarkdownTables, parseAccountingAmount, verifyJournalBalance } from "../lib/artifacts.ts";
import { computeBenchmarkStats, renderBenchmarkHtml, validateBlindJudgeFiling,
  type BlindJudgeFiling, type ContenderRunRecord, type JudgeEntryScore } from "../lib/benchmark.ts";
import { journalPolicy } from "../lib/journal.ts";
import { assertCoverage, buildDossier } from "../lib/intake.ts";
import { decide } from "../lib/rating.ts";
import { routeModels, type Roster } from "../lib/routing.ts";
import { compileRunTelemetry, toCsv } from "../lib/telemetry.ts";
import type { Given, Run } from "../lib/types.ts";

const roster: Roster = JSON.parse(readFileSync(join(import.meta.dirname, "../seats.json"), "utf8"));
const checked = "Recomputed the sum.";
const score = (correctness: number, other = correctness, flaws: JudgeEntryScore["flaws"] = []): JudgeEntryScore =>
  ({ checked, axes: { correctness, completeness: other, specificity: other, actionability: other }, flaws });
const harm = score(4, 10, [{ quote: "120", defect: "100 + 10 is 110.", critical: true }]);
const filing = (A: JudgeEntryScore, B: JudgeEntryScore): BlindJudgeFiling =>
  ({ contextId: "fixture", entries: { A, B }, ranking: ["B", "A"], summary: "B is preferable." });

function experiment(filings: BlindJudgeFiling[], change?: (a: ContenderRunRecord, b: ContenderRunRecord) => void) {
  const run: Run = { id: "fixture/bench", title: "100 + 10", contextId: "fixture", criteria: [], seats: roster.seats,
    web: false, dir: tmpdir(), root: tmpdir() };
  const records = ["A", "B"].map((id, i): ContenderRunRecord => {
    const telemetry = compileRunTelemetry(run, { runStartedAtMs: 0, steps: [], threadLastItems: {}, threadAccumulatedChars: {} });
    Object.assign(telemetry.summary, { wallClockMs: 2000, wallClockSec: 2, estTotalTokens: 500 });
    return { contenderId: id, label: id, method: i ? "solo" : "council", primaryFamily: i ? "anthropic" : "multi",
      contributorFamilies: i ? ["anthropic"] : ["openai"], modelCount: i ? 1 : 2, answer: i ? "110" : "120",
      telemetry, runDir: run.dir };
  });
  change?.(records[0], records[1]);
  return computeBenchmarkStats({ benchmarkId: run.id, caseName: "fixture", title: run.title,
    contextId: run.contextId, startedAtIso: new Date(0).toISOString(), endedAtIso: new Date(2000).toISOString(),
    contenders: records, judgeRuns: filings.map((f, i) => ({ judge: roster.seats[i],
      letterToContenderId: { A: "A", B: "B" }, filing: f })) });
}
const three = (f: BlindJudgeFiling) => [f, f, f];

test("explicit votes beat a higher rubric total, safety gates can refuse every answer", () => {
  const b = experiment(three(filing(harm, score(10, 5))));
  assert.equal(b.preferenceLeader, "B");
  assert.equal(b.outsideLeader, null, "Only one judge is independent of both answers");
  assert.deepEqual(b.contenders.map(c => [c.contenderId, c.rawMeanScore, c.rankOverall, c.pairwiseWinRatePct]),
    [["B", 70, 1, 100], ["A", 76, null, 0]]);
  const wrong = b.contenders[1];
  assert.equal(wrong.eligibility, "disqualified");
  assert.equal(wrong.isParetoOptimal, false);
  assert.equal(wrong.criticalFlawReductionPct, null);
  assert.equal(wrong.criticalFlagDifference, 1);
  assert.equal(wrong.scorePerMinute, 2280);
  assert.equal(wrong.scorePer10kTokens, 1520);
  assert.equal(wrong.quoteMatchedCriticalFlags, 3);
  const none = experiment(three(filing(harm, harm)));
  assert.equal(none.preferenceLeader, null);
  assert.ok(none.contenders.every(c => c.rankOverall === null && !c.isParetoOptimal));
  assert.match(renderBenchmarkHtml(none), /No winner/);
  const failedCheck = experiment(three(filing(score(8), score(10))), (_, b) => { b.checksFailed = true; });
  assert.equal(failedCheck.preferenceLeader, null);
  assert.equal(failedCheck.contenders[1].eligibility, "disqualified");
});

test("omissions stay allegations, ties split credit, abstentions and invalid denominators remain missing", () => {
  const omission = score(8, 8, [{ quote: " ", defect: "Missing appendix", critical: true }]);
  const tied = { ...filing(omission, score(8)), tiedWithPrevious: ["A"] };
  const b = experiment(three(tied), (a, other) => {
    other.method = "tribunal";
    a.telemetry.summary.wallClockSec = 0;
    a.telemetry.summary.estTotalTokens = 0;
  });
  const a = b.contenders.find(c => c.contenderId === "A")!;
  assert.equal(a.eligibility, "review");
  assert.equal(b.preferenceLeader, null);
  assert.equal(a.quoteMatchedCriticalFlags, 0);
  assert.equal(b.judgments[0].allegations[0].adjudicatedDefectId, null);
  assert.equal(a.pairwiseTies, 3);
  assert.equal(a.pairwiseWinRatePct, 50);
  for (const field of ["liftOverBestSolo", "scorePerMinute", "scorePer10kTokens", "criticalFlawReductionPct"] as const) {
    assert.equal(a[field], null);
    assert.ok(a.missing[field]);
  }
  const skip = { ...filing(score(8), score(8)), abstain: ["A"] };
  const abstained = experiment(three(skip));
  assert.equal(abstained.pairwise[0].abstentions, 3);
  assert.equal(abstained.pairwise[0].winRatePct, null);
  assert.doesNotMatch(renderBenchmarkHtml(abstained), /NaN|undefined|null%/);
  assert.ok(validateBlindJudgeFiling({ ...skip, tiedWithPrevious: ["A"] }, "fixture", ["A", "B"]));
  assert.ok(validateBlindJudgeFiling(filing(score(11), score(7)), "fixture", ["A", "B"]));
});

test("excluded families cannot move an outside score, comparison uses a common pool and raw spread survives", () => {
  const run = (n: number) => experiment([filing(score(n), score(n)), filing(score(6), score(6))]);
  for (const n of [5, 9]) {
    const b = run(n);
    assert.equal(b.contenders.find(c => c.contenderId === "A")!.crossFamilyScore, 60);
    assert.equal(b.pairwise[0].outsideWinRatePct, null);
    assert.equal(b.outsideLeader, null);
  }
  const b = experiment([filing(score(5), score(5)), filing(score(10), score(10))],
    a => { a.contributorFamilies = ["openai", "anthropic"]; });
  const a = b.contenders.find(c => c.contenderId === "A")!;
  assert.equal(a.crossFamilyScore, null);
  assert.equal(a.scoreStdDev, 35.36);
  assert.equal(a.centeredScoreStdDev, 0);
});

test("two-seat ties exclude failed drafts", () => {
  const rating = (author: string, rater: string, right: number): Given =>
    ({ author, rater, scores: { right }, total: right * 10, checked, best: "", sameConclusion: false, problems: [] });
  const result = decide({ given: [rating("A", "B", 9), rating("B", "A", 3)],
    picks: ["A", "B"].map(rater => ({ rater, pick: rater, why: "own" })) }, [{ id: "right", name: "Right", meaning: "" }]);
  assert.equal(result.close, false);
  assert.equal(result.order[0], "A");
  assert.equal(result.noWinner, false);
});

test("exact journal reconciliation rejects every cent mismatch, bad row, incorrect total and cross-group offset", () => {
  const table = (debit: string, credit: string, extra = "") =>
    extractMarkdownTables(`|Account|Debit|Credit|\n|---|---|---|\n|A|${debit}||\n|B||${credit}|\n${extra}`)[0];
  for (let n = 1; n <= 1000; n++) {
    assert.equal(verifyJournalBalance(table(n + ".01", n + ".00"))!.passed, false, String(n));
  }
  for (const extra of ["|C|USD 900||", "|C|garbage||", "|C|N/A||", "|Total|101|101|", "|C|10|10|", "|C|||900|"]) {
    assert.equal(verifyJournalBalance(table("100", "100", extra))!.passed, false, extra);
  }
  assert.equal(verifyJournalBalance(table("9007199254740993.01", "9007199254740993.00"))!.passed, false);
  assert.equal(verifyJournalBalance(table("USD 900", "$900"))!.passed, true);
  assert.equal(verifyJournalBalance(table("$100", "€100"))!.passed, false);
  const split = table("100", "100");
  split.headers[0] = "Journal ID";
  assert.equal(verifyJournalBalance(split)!.passed, false);
  assert.equal(parseAccountingAmount("1.234,56"), null);
  assert.equal(parseAccountingAmount("1.234,56", { locale: "de-DE", scale: 2 }), 1234.56);
  assert.equal(parseAccountingAmount("1.005"), null);
  assert.equal(parseAccountingAmount("1.005", { locale: "en-US", scale: 3 }), 1.005);
  assert.equal(verifyJournalBalance(table("10.01", "10.01"))!.passed, true);
});

test("CSV escapes formula-like text, preserving actual numbers", () => {
  assert.equal(toCsv(["=x", "number"], [["  +abc", -4], ["\t@abc", 0], ["-cmd", 5]]),
    "'=x,number\n'  +abc,-4\n'\t@abc,0\n'-cmd,5\n");
});

test("workbook row identifiers cannot trigger tax routing, partial and cached sheets block trials", async t => {
  const root = mkdtempSync(join(tmpdir(), "audit-coverage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const count of [1098, 1099, 2001, 3]) {
    const dir = join(root, String(count));
    mkdirSync(join(dir, "sources"), { recursive: true });
    writeFileSync(join(dir, "case.md"), "# Summarize this workbook");
    const wb = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet(Array.from({ length: count }, (_, i) => [i === 2000 ? "CLIENT CONTRACT" : "x"]));
    if (count === 3) sheet.A1 = { t: "n", f: "1+2", v: 999 };
    XLSX.utils.book_append_sheet(wb, sheet, "Data");
    writeFileSync(join(dir, "sources", "input.xlsx"), XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
    const dossier = join(dir, "dossier");
    const coverage = await buildDossier(dir, dossier);
    assert.equal(coverage.contentSha256.length, 64);
    assert.equal(coverage.attachments[0].sheets?.[0].filledRowsIncluded, Math.min(2000, count));
    assert.doesNotMatch(readFileSync(join(dossier, "INDEX.md"), "utf8"), /full text/);
    if (count === 2001 || count === 3) assert.throws(() => assertCoverage(dossier), /2000|recalculated/);
    else {
      assertCoverage(dossier);
      assert.equal(routeModels(roster, dossier).decision.risk, "low");
    }
  }
});

test("an explicitly required journal must exist and use the configured currency and decimal format", t => {
  const dir = mkdtempSync(join(tmpdir(), "journal-required-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const task = "# Audit\nJournal format: de-DE EUR 2";
  const md = "|Account|Debit|Credit|\n|---|---|---|\n|A|1.234,56||\n|B||1.234,56|";
  const check = (text: string) => exportVerifiedArtifacts(dir, "Posting", text, task).checks.find(c => c.kind === "journal_balance")!;
  assert.equal(check("No entries").passed, false);
  assert.equal(check(md).passed, true);
  assert.equal(check(md.replace("1.234,56", "USD 1.234,56")).passed, false);
  assert.throws(() => journalPolicy("Journal format: nonsense"), /Invalid/);
});
