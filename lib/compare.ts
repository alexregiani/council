// Offline A/B Holdout Ratchet (`council compare`) & Zero-Leak Aggregate Telemetry Sanitizer for `self-improve`.
//
// Prevents additive workflow bloat and LLM-judge Goodharting:
//  1. Pairs Baseline vs. Candidate strictly on sealed, `adjudication.json`-graded `contentSha256` dossiers
//     (deduplicated to the earliest completed attempt per side so retries never erase misses).
//  2. Evaluates paired discordant outcomes (McNemar exact binomial p-value), planted critical-error recall/FP deltas,
//     arbiter error deltas, and token/latency tax deltas -> blunt `SHIP | REJECT | INCONCLUSIVE` gate.
//  3. Generates strictly aggregate, case-name-free metrics (`metrics/`) for `council self-improve`.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {inventory,readStudy,assessStudy,type Pair} from "./study.ts";
import type { BenchmarkResult } from "./benchmark.ts";
import { allowsLearning, evaluate, MIN_CASES, readObservations } from "./learning.ts";
import { exportOutcomes, outcomes, wilson95, type Outcome } from "./outcomes.ts";
import { toCsv } from "./telemetry.ts";
import { readTrial, unfinishedState } from "./trials.ts";
import type { AnyResult, EvidenceKind, RigorAlert } from "./types.ts";

const round2 = (x: number): number => Math.round(x * 100) / 100;
const round4 = (x: number): number => Math.round(x * 10_000) / 10_000;
const pctDelta = (base: number, cand: number): number | null =>
  base > 0 ? round2(((cand - base) * 100) / base) : null;

/** Exact two-sided McNemar binomial test p-value on discordant binary pairs (`gained` vs `regressed`). */
export const exactMcNemarP = (gained: number, regressed: number): number => {
  const n = gained + regressed;
  if (n === 0) return 1;
  const kMax = Math.min(gained, regressed);
  // Scale relative to the mode. Starting from 2^-n underflows at n=1075,
  // incorrectly reporting p=0 even for a perfectly even split.
  const mode = Math.floor(n / 2);
  if (kMax === mode) return 1;
  let term = 1;
  let tail = 0;
  let total = n % 2 ? 2 : 1;
  for (let k = mode; k > 0; k--) {
    term *= k / (n - k + 1);
    if (term === 0) break;
    total += 2 * term;
    if (k - 1 <= kMax) tail += term;
  }
  return Math.min(1, 2 * tail / total);
};

type IndexedContenderSample = {
  outcome: Outcome;
  wallClockSec: number;
  estTotalTokens: number;
};

type IndexedDossierTrial = {
  dir: string;
  dossier: string;
  startedAtIso: string;
  domain: string;
  kind: string;
  referenceHash: string;
  provenance:BenchmarkResult["provenance"];
  elapsedMs?:number;
  excess?:boolean;
  split?: string;
  clusterId?: string;
  byContender: Map<string, IndexedContenderSample>;
};

const SKIP_DIRS = new Set(["node_modules", ".git", "sources", "dossier", "contenders", "_metrics", "calibrations", "runs", "deliverables", "steps", "papers"]);

const findBenchmarkDirs = (startPath: string): string[] => {
  const abs = resolve(startPath);
  if (!existsSync(abs)) throw new Error(`Path not found: ${abs}`);
  if (existsSync(join(abs, "benchmark.json"))) return [abs];

  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 5) return;
    if (existsSync(join(dir, "benchmark.json"))) {
      found.push(dir);
      return;
    }
    if (existsSync(join(dir, "trial.json"))) throw new Error("Unfinished benchmark in suite: " + dir);
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      walk(join(dir, e.name), depth + 1);
    }
  };
  walk(abs, 0);
  return found.sort();
};

/**
 * Load all sealed, `adjudication.json`-graded benchmarks under `targetPath`, keeping up to `repeats` earliest trials
 * per unique `contentSha256` dossier (sorted ascending by `startedAtIso`).
 */
export const loadGradedSuiteRepeats = (targetPath: string, repeats = 1): Map<string, IndexedDossierTrial[]> => {
  if (!Number.isInteger(repeats) || repeats < 1) {
    throw new Error("--repeats must be a positive integer (>= 1).");
  }
  const abs = resolve(targetPath);
  const dirs = findBenchmarkDirs(abs);
  if (dirs.length === 0) {
    throw new Error(`No completed benchmark directories found under ${abs}.`);
  }

  const allByDossier = new Map<string, IndexedDossierTrial[]>();
  const seen = new Set<string>();

  for (const dir of dirs) {
    if (!existsSync(join(dir, "adjudication.json"))) {
      throw new Error("Missing adjudication.json at " + dir + ". Grade every benchmark before comparing.");
    }
    const trialOutcomes = outcomes(dir);
    if (trialOutcomes.every((o) => o.kind === "ungraded" || !o.grade)) {
      throw new Error(`Benchmark at ${dir} is ungraded.`);
    }
    const { benchmarkHash, referenceHash } = JSON.parse(readFileSync(join(dir, "adjudication.json"), "utf8"));
    if (seen.has(benchmarkHash)) throw new Error("Duplicate sealed benchmark cannot count as another repeat: " + dir);
    seen.add(benchmarkHash);
    const bench = JSON.parse(readFileSync(join(dir, "benchmark.json"), "utf8")) as BenchmarkResult;
    const statsByContender = new Map(bench.contenders.map((c) => [c.contenderId, c]));
    const first = trialOutcomes[0];
    const byContender = new Map<string, IndexedContenderSample>();
    for (const o of trialOutcomes) {
      const st = statsByContender.get(o.id);
      if (!st || !Number.isFinite(st.wallClockSec) || !Number.isFinite(st.estTotalTokens) ||
          st.wallClockSec < 0 || st.estTotalTokens < 0) throw new Error("Invalid benchmark resource measurements in " + dir);
      byContender.set(o.id, {
        outcome: o,
        wallClockSec: st.wallClockSec,
        estTotalTokens: st.estTotalTokens,
      });
    }
    const parent = dirname(dir);
    const marker = join(basename(parent) === "benchmarks" ? dirname(parent) : parent, "eval-split.json");
    const metadata = existsSync(marker) ? JSON.parse(readFileSync(marker, "utf8")) : undefined;
    if (metadata !== undefined && (!["dev", "validation", "holdout"].includes(metadata?.split) ||
        (metadata.clusterId !== undefined && (typeof metadata.clusterId !== "string" || !metadata.clusterId.trim()))))
      throw new Error("Invalid evaluation split metadata: " + marker);
    const list = allByDossier.get(first.dossier) ?? [];
    list.push({
      dir,
      dossier: first.dossier,
      startedAtIso: first.started,
      domain: first.domain,
      kind: first.kind,
      referenceHash,
      provenance:bench.provenance,
      elapsedMs:bench.provenance?.study?first.timeToGradeMs:bench.execution?.elapsedMs,
      split: metadata?.split,
      clusterId: metadata?.clusterId,
      byContender,
    });
    allByDossier.set(first.dossier, list);
  }

  const sliced = new Map<string, IndexedDossierTrial[]>();
  for (const [dossier, trials] of allByDossier.entries()) {
    trials.sort((a, b) => a.startedAtIso.localeCompare(b.startedAtIso) || a.dir.localeCompare(b.dir));
    if(trials.length>repeats)trials[0].excess=true;
    sliced.set(dossier, trials.slice(0, repeats));
  }
  return sliced;
};

/** Load all sealed, `adjudication.json`-graded benchmarks under `targetPath`, keeping the earliest trial per unique `contentSha256`. */
export const loadGradedSuite = (targetPath: string): Map<string, IndexedDossierTrial> => {
  const multi = loadGradedSuiteRepeats(targetPath, 1);
  return new Map([...multi.entries()].map(([k, v]) => [k, v[0]]));
};

export type CompareVerdict = "SHIP" | "REJECT" | "INCONCLUSIVE";

export type SuiteComparison = {
  verdict: CompareVerdict;
  study?:ReturnType<typeof assessStudy>;
  reasons: string[];
  repeats: number;
  minimumHoldoutDossiers: number;
  contenders: { baseline: string; candidate: string };
  pairedDossiers: number;
  unmatchedBaselineDossiers: string[];
  unmatchedCandidateDossiers: string[];
  incompleteRepeatDossiers: string[];
  attritionMismatch: boolean;
  scheduleMismatches: number;
  accuracy: {
    baseline: { correct: number; n: number; fraction: number; lower95: number | null; upper95: number | null };
    candidate: { correct: number; n: number; fraction: number; lower95: number | null; upper95: number | null };
    deltaFraction: number;
    trialPassRate: {
      baselinePassed: number;
      candidatePassed: number;
      totalRepeats: number;
      baselineFraction: number;
      candidateFraction: number;
    };
    discordant: {
      bothCorrect: number;
      gained: number;
      regressed: number;
      bothWrong: number;
      mcnemarExactP: number;
    };
  };
  criticalChecks: {
    dossiersWithChecklist: number;
    baselineTp: number;
    baselineFn: number;
    baselineRecall: number | null;
    candidateTp: number;
    candidateFn: number;
    candidateRecall: number | null;
    missedCriticalDelta: number;
    baselineFp: number;
    baselineTn: number;
    baselineFpRate: number | null;
    candidateFp: number;
    candidateTn: number;
    candidateFpRate: number | null;
    falsePositivesDelta: number;
  };
  arbiterErrors: {
    baselineCount: number;
    candidateCount: number;
    delta: number;
  };
  efficiency: {
    baselineMeanWallSec: number;
    candidateMeanWallSec: number;
    wallSecDeltaPct: number | null;
    baselineMeanEstTokens: number;
    candidateMeanEstTokens: number;
    tokensDeltaPct: number | null;
    baselineTotalCostUsd: number | null;
    candidateTotalCostUsd: number | null;
    costDeltaPct: number | null;
  };
  pairs: {
    dossierSha256: string;
    domain: string;
    gradeKind: string;
    baselineRow: number;
    candidateRow: number;
    repeats: number;
    baselinePassRepeats: number;
    candidatePassRepeats: number;
    baselineCorrect: boolean;
    candidateCorrect: boolean;
    transition: "gained" | "regressed" | "both_correct" | "both_wrong";
    wallSecDelta: number;
    estTokensDelta: number;
  }[];
};

const lineupSignature = (o: Outcome): string =>
  JSON.stringify(
    [...o.people]
      .map((p) => [p.role, p.instance, p.model] as const)
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]) || a[2].localeCompare(b[2])),
  );

export const compareExperimentSuites = (
  baselinePath: string,
  candidatePath: string,
  opts: { study?:string; contender?: string; baseContender?: string; candContender?: string; repeats?: number } = {},
): SuiteComparison => {
  const repeats = opts.repeats ?? 1;
  if (!Number.isInteger(repeats) || repeats < 1) {
    throw new Error("--repeats must be a positive integer (>= 1).");
  }
  const registered=opts.study?readStudy(opts.study):undefined;
  const slots=new Map(opts.study?inventory(opts.study).map(row=>[row.slot,row]):[]);
  const baseMap = loadGradedSuiteRepeats(baselinePath, repeats);
  const candMap = loadGradedSuiteRepeats(candidatePath, repeats);

  const allDossiers = [...new Set([...baseMap.keys(), ...candMap.keys()])].sort();
  const sharedDossiers = allDossiers.filter((d) => baseMap.has(d) && candMap.has(d));
  if (sharedDossiers.length === 0) {
    throw new Error("Zero matching dossier contentSha256 fingerprints between baseline and candidate.");
  }

  const unmatchedBaselineDossiers = allDossiers.filter((d) => baseMap.has(d) && !candMap.has(d)).map((d) => d.slice(0, 16));
  const unmatchedCandidateDossiers = allDossiers.filter((d) => !baseMap.has(d) && candMap.has(d)).map((d) => d.slice(0, 16));
  const incompleteRepeatDossiers = sharedDossiers
    .filter((d) => baseMap.get(d)!.length < repeats || candMap.get(d)!.length < repeats)
    .map((d) => d.slice(0, 16));
  const commonDossiers = sharedDossiers.filter(
    (d) => baseMap.get(d)!.length === repeats && candMap.get(d)!.length === repeats,
  );
  if (commonDossiers.length === 0) {
    throw new Error(
      `Zero dossiers have all ${repeats} required graded repeats on both baseline and candidate (incomplete dossiers: ${incompleteRepeatDossiers.join(", ")}).`,
    );
  }
  const attritionMismatch =
    unmatchedBaselineDossiers.length > 0 ||
    unmatchedCandidateDossiers.length > 0 ||
    incompleteRepeatDossiers.length > 0;

  let baseId = opts.baseContender ?? opts.contender;
  let candId = opts.candContender ?? opts.contender;
  if (!baseId || !candId) {
    const sharedAcrossAll = [...baseMap.get(commonDossiers[0])![0].byContender.keys()].filter((id) =>
      commonDossiers.every(
        (d) =>
          baseMap.get(d)!.every((t) => t.byContender.has(id)) &&
          candMap.get(d)!.every((t) => t.byContender.has(id)),
      ),
    );
    const preferred =
      sharedAcrossAll.find((id) => id === "adversarial-tribunal") ??
      sharedAcrossAll.find((id) => id === "classic-council") ??
      (sharedAcrossAll.length === 1 ? sharedAcrossAll[0] : undefined);
    if (!preferred) {
      throw new Error(
        `Specify --contender <id> (or --base-contender and --cand-contender). Common contenders: ${sharedAcrossAll.join(", ") || "none"}.`,
      );
    }
    baseId ??= preferred;
    candId ??= preferred;
  }

  // The paired test assumes independent cases. Do not manufacture evidence
  // by counting a translation or a second variant of the same contract twice.
  const clusters = new Set<string>();
  let hasDevelopmentData = false;
  for (const d of commonDossiers) {
    const trials = [...baseMap.get(d)!, ...candMap.get(d)!];
    if (trials.some(t => t.split !== "holdout" || !t.clusterId)) hasDevelopmentData = true;
    const ids = new Set(trials.flatMap(t => t.clusterId ? [t.clusterId] : []));
    if (ids.size > 1) throw new Error("Conflicting cluster metadata for the same dossier.");
    for (const id of ids) {
      if (clusters.has(id)) throw new Error("Related dossiers share a cluster. Select one independent case per cluster.");
      clusters.add(id);
    }
  }

  let bothCorrect = 0;
  let gained = 0;
  let regressed = 0;
  let bothWrong = 0;
  let scheduleMismatches = 0;
  let baseTrialPassed = 0;
  let candTrialPassed = 0;

  let dossiersWithChecklist = 0;
  let baseTp = 0,
    baseFn = 0,
    baseFp = 0,
    baseTn = 0;
  let candTp = 0,
    candFn = 0,
    candFp = 0,
    candTn = 0;
  let baseArbErr = 0,
    candArbErr = 0;

  let baseWallSum = 0,
    candWallSum = 0,
    baseTokSum = 0,
    candTokSum = 0;
  let baseCostMicro: number | null = 0;
  let candCostMicro: number | null = 0;

  const studyPairs:Pair[]=[];
  let unsafe=false, missingEvidence=false, withheld=false, regression=false;
  const pairs: SuiteComparison["pairs"] = [];

  for (const d of commonDossiers) {
    const bTrials = baseMap.get(d)!;
    const cTrials = candMap.get(d)!;

    let bPassRepeats = 0;
    let cPassRepeats = 0;
    let dossierScheduleMismatch = false;
    let sealed=!!registered, severe=false;
    const seenSlots=new Set<string>();
    let dossierHasChecklist = false;
    let dBaseWall = 0;
    let dCandWall = 0;
    let dBaseTok = 0;
    let dCandTok = 0;

    for (let r = 0; r < repeats; r++) {
      const bTrial = bTrials[r];
      const cTrial = cTrials[r];
      if (bTrial.kind !== bTrials[0].kind || bTrial.kind !== cTrial.kind) {
        throw new Error(
          `Grading kind mismatch on dossier ${d.slice(0, 16)} (repeat ${r + 1}): baseline used "${bTrial.kind}" vs candidate "${cTrial.kind}".`,
        );
      }
      if ((bTrial.kind !== "expert" || registered) &&
          (bTrial.referenceHash !== bTrials[0].referenceHash || cTrial.referenceHash !== bTrial.referenceHash)) {
        throw new Error("Deterministic reference mismatch for dossier " + d.slice(0, 16));
      }
      const bSample = bTrial.byContender.get(baseId);
      const cSample = cTrial.byContender.get(candId);
      if (!bSample) throw new Error(`Baseline dossier ${d.slice(0, 16)} (repeat ${r + 1}) is missing contender "${baseId}".`);
      if (!cSample) throw new Error(`Candidate dossier ${d.slice(0, 16)} (repeat ${r + 1}) is missing contender "${candId}".`);

      const bOut = bSample.outcome;
      const cOut = cSample.outcome;
      if (baseId === candId && (bOut.group !== cOut.group || bOut.ratings !== cOut.ratings || bOut.row !== cOut.row || lineupSignature(bOut) !== lineupSignature(cOut))) {
        dossierScheduleMismatch = true;
      }

      for(const trial of [bTrial,cTrial]) {
        if (!registered || trial.provenance?.study!==registered.registration || trial.excess ||
            !trial.provenance?.splitHash || !trial.provenance.coverageHash ||
            !Number.isFinite(Date.parse(trial.startedAtIso)) || Date.parse(trial.startedAtIso)<Date.parse(registered.registeredAt) ||
            !Number.isFinite(trial.elapsedMs) || trial.elapsedMs!<=0 || trial.elapsedMs!>registered.plan.deadlineMs)
          sealed=false;
      }
      if(registered) {
        const entry=bTrial.provenance?.enrollment;
        const record=entry&&slots.get(entry.slot);
        if(!record||!entry||record.trial!==bOut.benchmark||record.dossier!==d||entry.slot!==cTrial.provenance?.enrollment?.slot||
           entry.assignment!==record.assignment||entry.repeat!==record.repeat||seenSlots.has(entry.slot)) sealed=false;
        if(entry) seenSlots.add(entry.slot);
      }
      if (registered && (!bOut.independentlyReviewed || !cOut.independentlyReviewed || !bOut.metered || !cOut.metered ||
           bOut.grade?.severeEscape===undefined || cOut.grade?.severeEscape===undefined ||
           bOut.row!==cOut.row || (baseId!==candId && bOut.benchmark!==cOut.benchmark))) sealed=false;
      if (bTrial.domain!==cTrial.domain || bTrial.domain!==bTrials[0].domain) sealed=false;
      const timely = (t:IndexedDossierTrial)=>!registered || (Number.isFinite(t.elapsedMs) &&
        t.elapsedMs!>0 && t.elapsedMs!<=registered.plan.deadlineMs);
      if (!cOut.eligible || !bOut.eligible || !timely(bTrial) || !timely(cTrial)) withheld=true;
      if (!cOut.grade?.critical || !bOut.grade?.critical ||
          ![bSample,cSample].every(v=>v.wallClockSec>0 && v.estTotalTokens>0)) missingEvidence=true;
      if (cOut.grade?.severeEscape || cOut.grade?.critical?.fn || cOut.grade?.arbiterError) severe=true;
      if(cOut.grade?.severeEscape) unsafe=true;
      if ((cOut.grade?.critical?.fn??0)>(bOut.grade?.critical?.fn??0) ||
          (cOut.grade?.arbiterError && !bOut.grade?.arbiterError)) unsafe=true;
      if (timely(bTrial) && bOut.eligible && bOut.grade!.correct) {
        bPassRepeats++;
        baseTrialPassed++;
      }
      if (timely(cTrial) && cOut.eligible && cOut.grade!.correct) {
        cPassRepeats++;
        candTrialPassed++;
      }

      if (!!bOut.grade?.critical !== !!cOut.grade?.critical ||
          (baseId === candId && typeof bOut.grade?.arbiterError !== typeof cOut.grade?.arbiterError)) {
        throw new Error("Incomplete paired labels for dossier " + d.slice(0, 16));
      }
      if (bOut.grade?.critical && cOut.grade?.critical) {
        const bPos = bOut.grade.critical.tp + bOut.grade.critical.fn;
        const cPos = cOut.grade.critical.tp + cOut.grade.critical.fn;
        const bNeg = bOut.grade.critical.fp + bOut.grade.critical.tn;
        const cNeg = cOut.grade.critical.fp + cOut.grade.critical.tn;
        if (bPos !== cPos || bNeg !== cNeg) {
          throw new Error(`Critical checklist denominator mismatch on dossier ${d.slice(0, 16)} (repeat ${r + 1}).`);
        }
        dossierHasChecklist = true;
        baseTp += bOut.grade.critical.tp;
        baseFn += bOut.grade.critical.fn;
        baseFp += bOut.grade.critical.fp;
        baseTn += bOut.grade.critical.tn;
        candTp += cOut.grade.critical.tp;
        candFn += cOut.grade.critical.fn;
        candFp += cOut.grade.critical.fp;
        candTn += cOut.grade.critical.tn;
      }

      if (bOut.grade?.arbiterError) baseArbErr++;
      if (cOut.grade?.arbiterError) candArbErr++;

      dBaseWall += bSample.wallClockSec;
      dCandWall += cSample.wallClockSec;
      dBaseTok += bSample.estTotalTokens;
      dCandTok += cSample.estTotalTokens;

      if (baseCostMicro !== null) {
        if (bOut.grade?.costMicroUsd == null) baseCostMicro = null;
        else baseCostMicro += bOut.grade.costMicroUsd;
      }
      if (candCostMicro !== null) {
        if (cOut.grade?.costMicroUsd == null) candCostMicro = null;
        else candCostMicro += cOut.grade.costMicroUsd;
      }
    }

    if (dossierScheduleMismatch) scheduleMismatches++;
    if (dossierHasChecklist) dossiersWithChecklist++;

    // pass^k reliability: a dossier passes iff ALL `repeats` independent executions passed (`passRepeats === repeats`).
    const bOk = bPassRepeats === repeats;
    const cOk = cPassRepeats === repeats;
    const transition =
      bOk && cOk ? "both_correct" : !bOk && cOk ? "gained" : bOk && !cOk ? "regressed" : "both_wrong";
    if (transition === "both_correct") bothCorrect++;
    else if (transition === "gained") gained++;
    else if (transition === "regressed") regressed++;
    else bothWrong++;

    if (cPassRepeats < bPassRepeats) regression=true;
    studyPairs.push({dossier:d,clusterId:bTrials[0].clusterId,domain:bTrials[0].domain,referenceHash:bTrials[0].referenceHash,
      registered:sealed,basePasses:bPassRepeats,candidatePasses:cPassRepeats,candidateSevere:severe});
    const bMeanWall = dBaseWall / repeats;
    const cMeanWall = dCandWall / repeats;
    const bMeanTok = dBaseTok / repeats;
    const cMeanTok = dCandTok / repeats;
    baseWallSum += bMeanWall;
    candWallSum += cMeanWall;
    baseTokSum += bMeanTok;
    candTokSum += cMeanTok;

    const firstBOut = bTrials[0].byContender.get(baseId)!.outcome;
    const firstCOut = cTrials[0].byContender.get(candId)!.outcome;
    pairs.push({
      dossierSha256: d.slice(0, 16),
      domain: firstBOut.domain,
      gradeKind: firstBOut.kind,
      baselineRow: firstBOut.row,
      candidateRow: firstCOut.row,
      repeats,
      baselinePassRepeats: bPassRepeats,
      candidatePassRepeats: cPassRepeats,
      baselineCorrect: bOk,
      candidateCorrect: cOk,
      transition,
      wallSecDelta: round2(cMeanWall - bMeanWall),
      estTokensDelta: Math.round(cMeanTok - bMeanTok),
    });
  }

  const n = commonDossiers.length;
  const baseCorrect = bothCorrect + regressed;
  const candCorrect = bothCorrect + gained;
  const [bLo, bHi] = wilson95(baseCorrect, n);
  const [cLo, cHi] = wilson95(candCorrect, n);
  const mcnemarExactP = exactMcNemarP(gained, regressed);

  const missedCriticalDelta = candFn - baseFn;
  const falsePositivesDelta = candFp - baseFp;
  const arbDelta = candArbErr - baseArbErr;

  const baselineMeanWallSec = round2(baseWallSum / n);
  const candidateMeanWallSec = round2(candWallSum / n);
  const wallSecDeltaPct = pctDelta(baselineMeanWallSec, candidateMeanWallSec);

  const baselineMeanEstTokens = Math.round(baseTokSum / n);
  const candidateMeanEstTokens = Math.round(candTokSum / n);
  const tokensDeltaPct = pctDelta(baselineMeanEstTokens, candidateMeanEstTokens);

  const baselineTotalCostUsd = baseCostMicro !== null ? round4(baseCostMicro / 1e6) : null;
  const candidateTotalCostUsd = candCostMicro !== null ? round4(candCostMicro / 1e6) : null;
  const costDeltaPct =
    baselineTotalCostUsd !== null && candidateTotalCostUsd !== null
      ? pctDelta(baselineTotalCostUsd, candidateTotalCostUsd)
      : null;

  const reasons: string[] = [];
  let verdict: CompareVerdict;

  const bloated =
    (tokensDeltaPct !== null && tokensDeltaPct > 15) || (wallSecDeltaPct !== null && wallSecDeltaPct > 15);
  const passLabel = repeats > 1 ? `pass^${repeats} consistency` : "ground-truth accuracy";
  // Asymmetric falsification ratchet: regressions reject immediately at any N; shipping requires N >= MIN_CASES & full parity.
  if (candCorrect < baseCorrect) {
    verdict = "REJECT";
    reasons.push(`Net ${passLabel} regression (${candCorrect}/${n} vs baseline ${baseCorrect}/${n}).`);
  }
  if (candTrialPassed < baseTrialPassed || unsafe) {
    verdict="REJECT";
    reasons.push("Primary scheduled successes fell or a new severe regression appeared.");
  }
  if (missedCriticalDelta > 0) {
    verdict = "REJECT";
    reasons.push(`Candidate missed ${missedCriticalDelta} more planted critical defect(s) than baseline.`);
  }
  if (arbDelta > 0) {
    verdict = "REJECT";
    reasons.push(`Candidate introduced ${arbDelta} more arbiter ruling error(s) than baseline.`);
  }
  if (candCorrect === baseCorrect && missedCriticalDelta === 0 && falsePositivesDelta > 0) {
    verdict = "REJECT";
    reasons.push(`Zero ${passLabel} or recall gain while increasing critical false positives by +${falsePositivesDelta}.`);
  }
  if (candCorrect === baseCorrect && missedCriticalDelta === 0 && bloated) {
    verdict = "REJECT";
    reasons.push(
      `Anti-bloat gate failed: zero ${passLabel}/recall gain while increasing resource cost (tokens ${tokensDeltaPct ?? 0}%, wall-clock ${wallSecDeltaPct ?? 0}% > +15%).`,
    );
  }

  const margins=registered?assessStudy(registered.plan,studyPairs,baseCostMicro,candCostMicro):undefined;
  verdict ??= (() => {
    if (attritionMismatch) {
      reasons.push(
        `Attrition mismatch: ${unmatchedBaselineDossiers.length} baseline-only, ${unmatchedCandidateDossiers.length} candidate-only, and ${incompleteRepeatDossiers.length} incomplete-repeat dossier(s) excluded.`,
      );
      return "INCONCLUSIVE";
    }
    if (n < MIN_CASES) {
      reasons.push(
        `Underpowered holdout sample (${n}/${MIN_CASES} distinct graded dossiers). Collect at least ${MIN_CASES - n} more independent dossiers before shipping.`,
      );
      return "INCONCLUSIVE";
    }
    if (withheld || missingEvidence || regression || !candTrialPassed || bloated || falsePositivesDelta>0) {
      reasons.push("Held decisions, missing evidence, resource excess or a regression prevents promotion.");
      return "INCONCLUSIVE";
    }
    if (!registered) {
      reasons.push("Exploratory comparison only. Register a study before enrollment for a release decision.");
      return "INCONCLUSIVE";
    }
    if (registered.plan.repeats!==repeats || registered.plan.baseline!==baseId || registered.plan.candidate!==candId) {
      reasons.push("The contrast differs from the registered study.");
      return "INCONCLUSIVE";
    }
    if (margins?.problems.length) {
      reasons.push(...margins.problems);
      return "INCONCLUSIVE";
    }
    reasons.push("Registered paired criteria met. Human approval required before rollout.");
    return "SHIP";
  })();

  if (hasDevelopmentData) {
    if (verdict === "SHIP") verdict = "INCONCLUSIVE";
    reasons.push("Development or validation data present, or missing split/cluster. Require an explicit independent holdout.");
  }
  if (scheduleMismatches > 0) {
    if (verdict === "SHIP") verdict = "INCONCLUSIVE";
    reasons.push(
      `Confounder note: ${scheduleMismatches}/${n} paired dossier(s) used different rotation rows or role lineups; match --rotation-index for strict A/B isolation.`,
    );
  }

  const totalRepeats = n * repeats;
  return {
    verdict,
    reasons,
    repeats,
    minimumHoldoutDossiers: MIN_CASES,
    study:margins,
    contenders: { baseline: baseId, candidate: candId },
    pairedDossiers: n,
    unmatchedBaselineDossiers,
    unmatchedCandidateDossiers,
    incompleteRepeatDossiers,
    attritionMismatch,
    scheduleMismatches,
    accuracy: {
      baseline: {
        correct: baseCorrect,
        n,
        fraction: round4(baseCorrect / n),
        lower95: bLo === null ? null : round4(bLo),
        upper95: bHi === null ? null : round4(bHi),
      },
      candidate: {
        correct: candCorrect,
        n,
        fraction: round4(candCorrect / n),
        lower95: cLo === null ? null : round4(cLo),
        upper95: cHi === null ? null : round4(cHi),
      },
      deltaFraction: round4((candCorrect - baseCorrect) / n),
      trialPassRate: {
        baselinePassed: baseTrialPassed,
        candidatePassed: candTrialPassed,
        totalRepeats,
        baselineFraction: round4(baseTrialPassed / totalRepeats),
        candidateFraction: round4(candTrialPassed / totalRepeats),
      },
      discordant: { bothCorrect, gained, regressed, bothWrong, mcnemarExactP },
    },
    criticalChecks: {
      dossiersWithChecklist,
      baselineTp: baseTp,
      baselineFn: baseFn,
      baselineRecall: baseTp + baseFn > 0 ? round4(baseTp / (baseTp + baseFn)) : null,
      candidateTp: candTp,
      candidateFn: candFn,
      candidateRecall: candTp + candFn > 0 ? round4(candTp / (candTp + candFn)) : null,
      missedCriticalDelta,
      baselineFp: baseFp,
      baselineTn: baseTn,
      baselineFpRate: baseFp + baseTn > 0 ? round4(baseFp / (baseFp + baseTn)) : null,
      candidateFp: candFp,
      candidateTn: candTn,
      candidateFpRate: candFp + candTn > 0 ? round4(candFp / (candFp + candTn)) : null,
      falsePositivesDelta,
    },
    arbiterErrors: {
      baselineCount: baseArbErr,
      candidateCount: candArbErr,
      delta: arbDelta,
    },
    efficiency: {
      baselineMeanWallSec,
      candidateMeanWallSec,
      wallSecDeltaPct,
      baselineMeanEstTokens,
      candidateMeanEstTokens,
      tokensDeltaPct,
      baselineTotalCostUsd,
      candidateTotalCostUsd,
      costDeltaPct,
    },
    pairs,
  };
};

/**
 * Build strictly aggregate, zero-private-text telemetry files inside `<sourcesDir>/metrics/` for `council self-improve`.
 * Never copies case folder names, `run_id`, `benchmark_id`, timestamps, or dossier contents.
 */
export const stageSanitizedSelfImproveMetrics = (root: string, sourcesDir: string): boolean => {
  const casesDir = join(root, "cases");
  if (!existsSync(casesDir)) return false;

  const caseNames = readdirSync(casesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "_metrics" && d.name !== "self-improve")
    .map((d) => d.name);

  const trialsByStatus: Record<string, number> = {};
  const rigorAlertCounts: Record<RigorAlert["code"], number> = {
    SYCOPHANCY_ALERT: 0,
    UNVERIFIED_AGREEMENT: 0,
    PREMATURE_CAPITULATION: 0,
    UNADDRESSED_CHALLENGE: 0,
    WEAK_ANCHOR: 0,
    UNVERIFIED_ARITHMETIC: 0,
    SABOTAGE_OR_SELF_BIAS_ALERT: 0,
  };
  const stepEvidenceCounts: Record<EvidenceKind, number> = {
    deterministic_script: 0,
    tool_trace: 0,
    self_report: 0,
  };
  let councilRuns = 0;
  let tribunalRuns = 0;
  let benchmarksTotal = 0;
  let gradedBenchmarks = 0;
  let agreementMatches = 0,
    agreementComparisons = 0;
  let orderChanges = 0,
    pairedVotes = 0;
  let earlierWins = 0,
    decisiveVotes = 0;
  let reviewHolds = 0;
  const familyGaps: number[] = [];
  const allOutcomes: Outcome[] = [];

  const subdirs = (p: string) =>
    existsSync(p)
      ? readdirSync(p, { withFileTypes: true })
          .filter((d) => d.isDirectory() && !d.name.startsWith("."))
          .map((d) => join(p, d.name))
      : [];

  for (const name of caseNames) {
    if (!allowsLearning(join(casesDir, name))) continue;
    for (const kind of ["runs", "benchmarks", "calibrations"] as const) {
      for (const dir of subdirs(join(casesDir, name, kind))) {
        try {
          const events = readTrial(dir);
          const resultFile = join(dir, kind === "runs" ? "result.json" : "benchmark.json");
          const st = existsSync(resultFile) ? "completed" : unfinishedState(dir, events).state;
          trialsByStatus[st] = (trialsByStatus[st] ?? 0) + 1;

          if (!existsSync(resultFile)) continue;
          if (kind === "runs") {
            const res = JSON.parse(readFileSync(resultFile, "utf8")) as AnyResult;
            if (res.mode === "tribunal") tribunalRuns++;
            else councilRuns++;
            for (const a of res.rigor?.alerts ?? []) {
              if (a.code in rigorAlertCounts) rigorAlertCounts[a.code]++;
            }
            for (const s of res.telemetry?.steps ?? []) {
              if (s.evidenceKind && s.evidenceKind in stepEvidenceCounts) stepEvidenceCounts[s.evidenceKind]++;
            }
          } else if (kind === "benchmarks") {
            const b = JSON.parse(readFileSync(resultFile, "utf8")) as BenchmarkResult;
            if (b.measurementVersion !== 2) continue;
            benchmarksTotal++;
            if (b.diagnostics) {
              agreementMatches += b.diagnostics.agreement.matches;
              agreementComparisons += b.diagnostics.agreement.comparisons;
              orderChanges += b.diagnostics.orderChanges.matches;
              pairedVotes += b.diagnostics.orderChanges.comparisons;
              earlierWins += b.diagnostics.firstPositionWins.matches;
              decisiveVotes += b.diagnostics.firstPositionWins.comparisons;
              if (b.diagnostics.matchedFamilyGap !== null) familyGaps.push(b.diagnostics.matchedFamilyGap);
              if (b.diagnostics.hold) reviewHolds++;
            }
            if (b.allocation && existsSync(join(dir, "adjudication.json"))) {
              allOutcomes.push(...outcomes(dir));
              gradedBenchmarks++;
            }
          }
        } catch {
          trialsByStatus.invalid = (trialsByStatus.invalid ?? 0) + 1;
        }
      }
    }
  }

  const totalTrials = Object.values(trialsByStatus).reduce((a, b) => a + b, 0);
  const observations = readObservations(root);
  if (totalTrials === 0 && !observations.length) return false;

  const metricsOut = join(sourcesDir, "metrics");
  mkdirSync(metricsOut, { recursive: true });

  const summary = {
    privacyGuarantee: "Strictly aggregate counters; zero case names, IDs, timestamps, or dossier text.",
    totalTrials,
    trialsByStatus,
    completedRuns: { councilRuns, tribunalRuns, benchmarksTotal, gradedBenchmarks },
    rigorAlertCounts,
    stepEvidenceCounts,
    benchmarkDiagnostics: {
      agreementMatches,
      agreementComparisons,
      agreementFraction: agreementComparisons > 0 ? round4(agreementMatches / agreementComparisons) : null,
      orderChanges,
      pairedVotes,
      orderChangeFraction: pairedVotes > 0 ? round4(orderChanges / pairedVotes) : null,
      earlierWins,
      decisiveVotes,
      firstPositionWinFraction: decisiveVotes > 0 ? round4(earlierWins / decisiveVotes) : null,
      meanMatchedFamilyGapPoints:
        familyGaps.length > 0 ? round2(familyGaps.reduce((a, b) => a + b, 0) / familyGaps.length) : null,
      familyGapBenchmarks: familyGaps.length,
      reviewHolds,
    },
  };
  writeFileSync(join(metricsOut, "diagnostics-summary.json"), JSON.stringify(summary, null, 2));

  // Export ONLY strictly case-name-free, dossier-hash-free aggregate outcome tables (`Accuracy` and `RolePerformance`).
  const aliases = new Map<string, string>();
  const alias = (header: string, value: string) => {
    const key = JSON.stringify([header, value]);
    if (!aliases.has(key)) aliases.set(key, header + "-" + (aliases.size + 1));
    return aliases.get(key)!;
  };
  if (allOutcomes.length > 0) {
    exportOutcomes(allOutcomes, (sheet, file, headers, rows) => {
      if (sheet === "Accuracy" || sheet === "RolePerformance") {
        // A model ID, custom role or task may itself contain a client name.
        const safe = rows.map(row => row.map((v, i) => {
          if (typeof v !== "string") return v;
          if (headers[i] === "method" && ["solo", "bo3", "independent", "council", "tribunal"].includes(v)) return v;
          if (headers[i] === "source" && ["expert", "exact", "checklist"].includes(v)) return v;
          return alias(headers[i], v);
        }));
        writeFileSync(join(metricsOut, file), toCsv(headers, safe));
      }
    });
  }
  if (observations.length) {
    // Rebuild from eligible calibrations. An existing export can contain old holdouts or free-form text.
    const segments = new Map(observations.map(o => [o.segment.key, o.segment]));
    const rows = [...segments.values()].flatMap((segment, i) => {
      const g = evaluate(segment, observations);
      return g.stats.map(s => [i + 1, g.cases, s.tier, s.meanScore, s.meanDelta, s.critical,
        s.blocked, s.meanSeconds, s.meanEstimatedTokens, s.eligible]);
    });
    writeFileSync(join(metricsOut, "routing.csv"), toCsv(["group", "dossiers", "tier", "mean_score",
      "mean_delta_vs_premium", "critical_flags", "blocked", "mean_seconds", "mean_est_tokens", "eligible"], rows));
  }
  return true;
};
