// Run via node audits/2026-12-25/reproduce.mjs at f753b34. POSIX, Node >=22.18.
// Characterization of observed defects, not assertions that those behaviors are correct.
// No real case data, worker, credentials or provider calls. Sandbox fixtures are removed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as XLSX from "xlsx";
import { computeBenchmarkStats, validateBlindJudgeFiling, aggregateWorkspaceStats } from "../../lib/benchmark.ts";
import { extractMarkdownTables, parseAccountingAmount, verifyJournalBalance } from "../../lib/artifacts.ts";
import { compileRunTelemetry } from "../../lib/telemetry.ts";
import { decide } from "../../lib/rating.ts";
import { evaluate } from "../../lib/learning.ts";
import { routeModels } from "../../lib/routing.ts";
import { page } from "../../lib/report.ts";

const repo = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(tmpdir(), "council-audit-"));
const json = p => JSON.parse(readFileSync(p, "utf8"));
const read = p => readFileSync(p, "utf8");
const write = (p, value) => writeFileSync(p, typeof value === "string" ? value : JSON.stringify(value));
const roster = json(join(repo, "seats.json"));
const judges = roster.seats;
const results = { revision: "f753b343ad3c56f80e4df9f6aa0b75f7d2889a22", synthetic: true };
const stamp = "2026-01-01T00:00:00.000Z";
const score = (correctness, other = correctness, flaws = []) => ({
  checked: "Compared the arithmetic with the stated inputs.", flaws,
  axes: { correctness, completeness: other, specificity: other, actionability: other },
});
const constants = { wallClockSec: 2, estTotalTokens: 500, cumulativeComputeSec: 2, parallelismSpeedup: 1,
  totalCalls: 1, totalValidationRetries: 0, failoverCount: 0, estInputTokens: 400, estOutputTokens: 100, finalDeliverableWords: 5 };
function benchmark(pairs, pool = judges, noSolo = false) {
  const contenders = ["A", "B"].map((id, i) => ({
    contenderId: id, label: id, method: i === 0 ? "council" : noSolo ? "tribunal" : "solo",
    primaryFamily: i === 0 || noSolo ? "multi" : "anthropic", proseAuthorFamily: i === 0 ? "openai" : "anthropic",
    modelCount: i === 0 || noSolo ? 3 : 1, answer: i === 0 ? "Total is 120." : "Total is 110.",
    telemetry: { summary: constants }, runDir: root,
  }));
  const judgeRuns = pairs.map(([A,B,ranking], index) => {
    const filing = { contextId: "fixture", entries: {A,B}, ranking: ranking ?? ["B","A"], summary: "B is preferred." };
    assert.equal(validateBlindJudgeFiling(filing, "fixture", ["A","B"]), null);
    return { judge: pool[index], letterToContenderId: { A:"A", B:"B" }, filing };
  });
  return computeBenchmarkStats({ title:"100 plus 10", contextId:"fixture", benchmarkId:"test", caseName:"fixture",
    startedAtIso:stamp, endedAtIso:stamp, contenders, judgeRuns });
}
function journal(rows) {
  const md = ["| Account | Debit | Credit |", "| --- | --- | --- |", ...rows.map(r => "| " + r.join(" | ") + " |")].join("\n");
  return verifyJournalBalance(extractMarkdownTables(md)[0]);
}
const uniform = (s1, s2) => judges.map(() => [s1,s2]);
const aRow = b => b.contenders.find(c=>c.contenderId==="A");
const caseDir = name => join(root, "cases", name);
function create(name, markdown) {
  const dir = caseDir(name);
  mkdirSync(join(dir,"sources"),{recursive:true});
  write(join(dir,"case.md"), markdown);
  return dir;
}
function only(dir) {
  const entries = readdirSync(dir);
  assert.equal(entries.length, 1);
  return join(dir,entries[0]);
}
function invoke(args, exit=0) {
  const proc = spawnSync(process.execPath, [join(root,"bin/council.ts"),...args], {
    cwd:root, encoding:"utf8", timeout: 120000, maxBuffer: 5_000_000,
    env:{PATH:process.env.PATH, HOME:root, FAKE_T3:root, COUNCIL_NOTIFICATIONS:"off",
      T3CODE_CLI_PATH:join(root,"test/fake-t3.ts")},
  });
  assert.equal(proc.status,exit,proc.stderr || proc.error?.message);
  return proc;
}
function sheet(p, name) {
  const ws = XLSX.read(readFileSync(p)).Sheets[name];
  return XLSX.utils.sheet_to_json(ws);
}
try {
  for (const f of ["bin","lib","test","package.json","seats.json","tsconfig.json","README.md","AGENTS.md",".agents/skills/council"])
    cpSync(join(repo,f),join(root,f),{recursive:true});
  symlinkSync(join(repo,"node_modules"),join(root,"node_modules"),"dir");
  const harm = score(4,10,[{quote:"120", defect:"100 + 10 should be 110.", critical:true}]);
  const b = benchmark(uniform(harm, score(10,5)));
  results.harm = { preferredByAll:"B", reportedWinner:b.contenders[0].contenderId, scores:b.contenders.map(c=>c.biasCorrectedScore),
    winnerCriticalFlags:b.contenders[0].verifiedCriticalFlawsTotal, winnerPairwiseWinPct:b.contenders[0].pairwiseWinRatePct,
    reductionWhenBaselineHasZero:b.contenders[0].criticalFlawReductionPct,
    pointsPerMinute:aRow(b).scorePerMinute, actualPointsPerMinute:76*60/2, pointsPer10k:aRow(b).scorePer10kTokens,
    actualPointsPer10k:76*10000/500 };
  const missing = benchmark(uniform(score(8,8,[{quote:"",defect:"omitted appendix",critical:true}]),score(8)),judges,true);
  results.emptyQuoteAndTies = { judges:missing.judgeSummaries.length,
    markedVerified:aRow(missing).verifiedCriticalFlawsTotal, identicalAxisScores:true, pairwise:missing.pairwise[0],
    liftWithoutSolo:aRow(missing).liftOverBestSolo };
  const cross = [5,9].map(n=>aRow(benchmark([[score(n), score(n)],[score(6), score(6)]])).crossFamilyScore);
  const noExternal = judges.slice(0,2).map(j=>({...j,model:"gpt",instance:"codex"}));
  const same = aRow(benchmark([[score(8),score(8)],[score(8),score(8)]],noExternal));
  results.family = { otherFamilyScoreHeldAt:60, sameFamilyRaw:[50,90], reportedCrossFamily:cross, noOutsideJudge:same.crossFamilyScore };
  const split = aRow(benchmark([[score(5),score(5)],[score(10),score(10)]]));
  results.dispersion = { raw:[50,100], rawSampleSD:Math.round(50/Math.SQRT2*100)/100, reportedAdjustedSD:split.scoreStdDev };
  const two = decide({given:[{rater:"A",author:"B",total:30,scores:{right:3}}, {rater:"B",author:"A",total:90,scores:{right:9}}],
    picks:[{rater:"A",pick:"A"},{rater:"B",pick:"B"}]},[{id:"right"}]);
  results.twoSeats = { lowerRatedCorrectness:3, higherRatedCorrectness:9, close:two.close, includedInTie:two.order.length===2&&two.close };
  const cent = journal([["A","10.01",""],["B","","10.00"]]);
  const omitted = journal([["A","100",""],["B","","100"],["C","USD 900",""]]);
  let falsePasses=0;
  for(let dollars=1;dollars<=1000;dollars++) {
    if(journal([["A",dollars+".01",""],["B","",dollars+".00"]]).passed) falsePasses++;
  }
  results.journal = {cent, omitted, parsedEuropeanAmount:parseAccountingAmount("1.234,56"),
    oneCentCases:{range:"whole dollars 1 through 1000 plus 0.01 versus whole dollars", falsePasses, total:1000},
    positiveControl:journal([["A","10.01",""],["B","","10.01"]]).passed,
    negativeControl:journal([["A","11.00",""],["B","","10.00"]]).passed};
  const brief = create("plain","# Proofread the personal guarantee before I pledge my house as collateral.\n");
  const natural = routeModels(roster,brief).decision;
  const explicit = routeModels(roster,brief,{risk:"high"}).decision;
  results.routing = { plain:{risk:natural.risk,tier:natural.target}, explicit:{risk:explicit.risk,tier:explicit.target} };
  const sample = {score:85,correctness:9,critical:0,seconds:2,estimatedTokens:1000};
  const segment = {key:"b".repeat(64),mode:"council",preset:"custom",task:"editing",risk:"low",responsibility:"low",difficulty:"low"};
  const samples = Array.from({length:8},(_,i)=>({segment,contextId:String(i).padStart(8,"0"),completedAt:stamp,judgeFamilies:["openai","anthropic"],
    results:{economy:sample,standard:sample,premium:sample}}));
  results.routing.synthetic8 = evaluate(segment,samples).recommended;
  results.routing.seven = evaluate(segment,samples.slice(1)).recommended ?? null;
  results.routing.ifIndependentZeroFailuresUpper95 = 1-Math.pow(.05,1/8);
  results.routing.minNForUpperBelowOnePercent = Math.ceil(Math.log(.05)/Math.log(.99));

  // Run a real cached-checkpoint resume on disposable inputs with the repo's own T3 fake.
  const x = create("rows","# Summarize the spreadsheet\n");
  const book = XLSX.utils.book_new();
  const rows = Array.from({length:2000},()=>["x"]);
  rows.push(["CLIENT CONTRACT LIABILITY"]);
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),"Sheet");
  writeFileSync(join(x,"sources","data.xlsx"),XLSX.write(book,{type:"buffer",bookType:"xlsx"}));
  const plan = JSON.parse(invoke(["plan","rows"]).stdout);
  // The extractor adds row numbers. Compare otherwise neutral workbooks around row 1099.
  const rowBoundary = [1098,1099].map(n=>{
    const name="neutral"+n;
    const dir=create(name,"# Summarize the spreadsheet\n");
    const wb=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows.slice(0,n)),"Sheet");
    writeFileSync(join(dir,"sources","data.xlsx"),XLSX.write(wb,{type:"buffer",bookType:"xlsx"}));
    const p=JSON.parse(invoke(["plan",name]).stdout);
    return {rows:n,risk:p.decision.risk,tier:p.decision.target};
  });
  results.routing.neutralWorkbooks = rowBoundary;
  write(join(root,"down"),'gpt.*"ranking"');
  write(join(root,"failure-message"),"Quota reached. Resets in 2h.");
  const initial = invoke(["benchmark","rows","--methods","solo","--solo","gpt,claude","--no-auto-resume"],1);
  const benchDir = only(join(x,"benchmarks"));
  const judgeDir = join(benchDir,"steps");
  const existing = readdirSync(judgeDir).filter(f=>f.startsWith("judge-"));
  assert.equal(existing.length,2);
  const stored = existing.map(f=>read(join(judgeDir,f)));
  const priorPaper = join(benchDir,"papers","blind-entries-slot-2.md");
  const originalPaper = read(priorPaper);
  const benchmarkPlan = json(join(benchDir, "routing.json"));
  const telemetry = json(join(benchDir,"contenders","solo-gpt","telemetry.json"));
  write(join(benchDir,"contenders","solo-gpt","answer.md"), "Changed during the interruption. Total is now 888.");
  rmSync(join(root,"down"));
  const resumed = invoke(["benchmark","rows","--resume"]);
  const saved = json(join(benchDir,"benchmark.json"));
  results.input = { planWarning:plan.warnings.find(w=>w.includes("2000")), highRiskTextPresentInExtract:read(join(benchDir,"dossier","files","data.xlsx.md")).includes("CLIENT CONTRACT"),
    originalRetained:existsSync(join(benchDir,"dossier","originals","data.xlsx")), indexCallsItFullText:read(join(benchDir,"dossier","INDEX.md")).includes("full text"),
    planRisk:plan.decision.risk, benchmarkRisk:benchmarkPlan.contenders.decision.risk,
    benchmarkShowsWarning:/first 2000/.test(initial.stdout+initial.stderr+resumed.stdout+resumed.stderr+JSON.stringify(saved)) };
  results.resume = { alteredAnswerAccepted:read(priorPaper).includes("888")&&!originalPaper.includes("888"),
    staleJudgeCheckpoints:existing.filter((f,i)=>read(join(judgeDir,f))===stored[i]).length,
    completedJudges:saved.judgeSummaries.length, startLaterThanFirstContenderEnd:Date.parse(saved.startedAtIso)>Date.parse(telemetry.endedAtIso) };
  const calls = () => read(join(root,"calls.ndjson")).trim().split("\n").map(JSON.parse);
  const count = () => calls().filter(c=>["start","send"].includes(c.verb)).length;
  const exportedSteps = sheet(join(benchDir,"benchmark.xlsx"),"Steps").length;
  results.benchmarkCost = {dispatchedT3Turns:count(),contenderStepsInXlsx:exportedSteps, judgeRecords:json(join(judgeDir,"telemetry-raw.json")).steps.length};
  // An ordinary T3 failure prompts two continuations below the telemetry recorder.
  const failed = create("offline","# Client contract\n");
  const before = count();
  write(join(root,"down"), "gpt");
  write(join(root,"failure-message"),"The provider is down.");
  invoke(["start","offline","--require-all","--no-auto-resume"],1);
  const after = count();
  const failedDir = only(join(failed,"runs"));
  const raw = json(join(failedDir,"steps","telemetry-raw.json"));
  results.callCount = {startAndSend:after-before, loggedSteps:raw.steps.length, sumAttempts:raw.steps.reduce((a,s)=>a+s.attempts,0)};
  rmSync(join(root,"down"));
  const regular = create("archive","# Neutral text\n");
  invoke(["start","archive"]);
  const normalDir=only(join(regular,"runs"));
  const res=json(join(normalDir,"result.json"));
  const actualRun=json(join(normalDir,"run.json"));
  const step = json(join(normalDir,"steps","telemetry-raw.json")).steps[0];
  const timing = compileRunTelemetry(actualRun,{runStartedAtMs:0,steps:[{...step,startedAtMs:0,endedAtMs:1000},
    {...step,step:"2-rate",startedAtMs:10801000,endedAtMs:10802000}],threadLastItems:{},threadAccumulatedChars:{}},res);
  const svg = page({...res, telemetry:timing});
  results.timeline = { calendarSeconds:timing.summary.calendarSpanSec, activeSeconds:timing.summary.wallClockSec,
    viewBoxWidth:740, secondBarX:Number(svg.match(/<rect x="([\d.]+)" y="46"/)?.[1]) };
  // Mimic a historical result with no telemetry. The aggregate still produces numeric estimates.
  delete res.telemetry;
  write(join(normalDir,"result.json"),res);
  rmSync(join(normalDir,"telemetry.json"));
  rmSync(join(normalDir,"steps","telemetry-raw.json"));
  const stats=aggregateWorkspaceStats(root);
  const all = sheet(join(stats.outDir,"all-metrics.xlsx"),"AllSteps");
  const col = label => [...new Set(all.map(r=>r[label]))];
  results.history = { attemptedRuns:2, exportedRuns:stats.runsCount, inferredRows:all.length,
    promptChars:col("prompt_chars"), estimatedInputs:col("est_input_tokens"),
    hasProvenance:Object.keys(all[0]).some(k=>/backfill|provenance|imputed/.test(k)) };
  // Extend only the disposable provider double. Three valid reviewers reject a
  // faulty draft. Its author claims a repair and returns identical wrong figures.
  const fakePath=join(root,"test","fake-t3.ts");
  const marker='    const output = fill(schema, (key, path) => {';
  const fake=read(fakePath);
  assert.ok(fake.includes(marker));
  const wrong = ["Total 120.", "| Account | Debit | Credit |","| --- | --- | --- |","| A | 120 | |","| B | | 110 |"].join("\n");
  write(fakePath,fake.replace(marker,marker + [
    '      if (key === "deliverableMarkdown") return ' + JSON.stringify(wrong) + ';',
    '      if (key === "verdict") return "needs_repair";',
    '      if (key === "regressions") return [{ anchor:"total", defect:"The debit should be 110.", fix:"Replace 120 with 110.", fatal:true }];',
    '      if (key === "action") return "fixed";',
    '      if (key === "explanation") return "I replaced 120 with 110.";'
  ].join("\n")));
  const dir = create("repair","# Accounting check\nRecord debits of 100 and 10 and a credit of 110.\n");
  invoke(["start","repair","--mode","tribunal","--preset","accountants"]);
  const repairRun=only(join(dir,"runs"));
  const repaired = json(join(repairRun,"result.json"));
  const steps = repaired.telemetry.steps;
  results.repair = {risk:repaired.telemetry.routing.risk, approvals:repaired.verification.approvals,
    fatalReports:repaired.verification.fatalRegressionsReported.length,
    unchanged:repaired.answer===wrong, status:repaired.verification.status,
    lastStep:steps.at(-1).step, greenBadge:read(join(repairRun,"result.html")).includes("pill-ok"+'"'+">POST-SYNTHESIS REPAIRED"),
    journalCheck:repaired.artifacts.checks.find(c=>c.kind==="journal_balance")?.passed };
  console.log(JSON.stringify(results,null,2));
} finally {
  rmSync(root,{recursive:true,force:true});
}
