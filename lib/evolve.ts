// Pinned-Evaluator External Worktree Evolution Runner (`council evolve-check`).
//
// Enforces the core Eval-Driven Development anti-Goodharting law:
//  1. Runs strictly from trusted `main` (`root`), NEVER trusting the candidate branch's own grading or comparison code.
//  2. Runs `npm test` inside `<candidate-worktree>` first to catch compilation/regression breaks fast.
//  3. Replays the exact baseline dossiers, methods, and `--rotation-index` rows inside `<candidate-worktree>` using
//     `main`'s pinned `seats.json` so a candidate branch cannot swap models or cherry-pick easier role assignments.
//  4. Grades every finished candidate benchmark externally using `main`'s immutable `gradeTrial` + external `--keys-dir`
//     (verified outside `main`, `<candidate-worktree>`, `--baseline`, and `~/.council/sandbox`), then gates with
//     `main`'s `compareExperimentSuites` (`--repeats <k>` `pass^k`).
//  5. Removes only clean, unchanged linked branches at `<candidate-worktree>` on `REJECT` (unless `--keep-on-reject` or transient provider quota outage),
//     and preserves winning/inconclusive branches untouched for human review without ever auto-merging into `main`.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { limitKind } from "./availability.ts";
import type { BenchmarkResult } from "./benchmark.ts";
import { compareExperimentSuites, loadGradedSuiteRepeats, type CompareVerdict, type SuiteComparison } from "./compare.ts";
import { assertCoverage, sha256 } from "./intake.ts";
import type { RoutingOptions } from "./routing.ts";
import { resolveSandboxDir } from "./harness.ts";
import { gradeTrial } from "./outcomes.ts";

export type EvolutionStage =
  | "unit_tests"
  | "candidate_benchmark_crash"
  | "provider_unavailable"
  | "holdout_comparison";

export type EvolutionAction =
  | "removed_git_worktree"
  | "kept_rejected_for_inspection"
  | "staged_for_human_review"
  | "preserved_inconclusive";

export type EvolutionCheckReport = {
  verdict: CompareVerdict;
  stage: EvolutionStage;
  actionTaken: EvolutionAction;
  evaluatedAtIso: string;
  trustedEvaluatorRoot: string;
  candidateWorktree: string;
  baselinePath: string;
  repeats: number;
  unitTestsPassed: boolean | "skipped";
  candidateBenchmarksRun: number;
  reasons: string[];
  comparison?: SuiteComparison;
  reportPath: string;
};

const isOverlap = (a: string, b: string): boolean => {
  const relAB = relative(a, b);
  const relBA = relative(b, a);
  const inside = (r: string) => r === "" || (r !== ".." && !r.startsWith(".." + sep) && !r.startsWith(sep) && !/^[A-Za-z]:/.test(r));
  return inside(relAB) || inside(relBA);
};

const sleepMs = (ms: number) => new Promise((res) => setTimeout(res, ms));

const isLinkedWorktreeOf = (absRoot: string, candRoot: string): boolean => {
  const gitEntry = join(candRoot, ".git");
  if (!existsSync(gitEntry)) return false;
  try {
    if (!lstatSync(gitEntry).isFile()) return false;
  } catch {
    return false;
  }
  const listed = spawnSync("git", ["-C", absRoot, "worktree", "list", "--porcelain"], { encoding: "utf8" });
  if (listed.status !== 0) return false;
  for (const line of listed.stdout.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const wtPath = line.slice("worktree ".length).trim();
    if (!wtPath || !existsSync(wtPath)) continue;
    const resolvedWt = realpathSync(wtPath);
    if (resolvedWt !== absRoot && resolvedWt === candRoot) return true;
  }
  return false;
};

// Only a clean linked checkout backed by a branch is disposable. Include ignored files
// because Git will otherwise silently remove them along with the worktree.
const disposableRevision = (root: string, candidate: string): string | undefined => {
  if (!isLinkedWorktreeOf(root, candidate)) return;
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", candidate, ...args], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : undefined;
  };
  const branch = git("symbolic-ref", "-q", "HEAD");
  const head = git("rev-parse", "HEAD");
  if (!branch || !head || git("status", "--porcelain", "--untracked-files=all", "--ignored") !== "") return;
  return branch + "@" + head;
};

type KeyMatch = { kind: "checklist" | "exact"; path: string };

const resolveExternalKeyForDossier = ({
  absKeys,
  contentSha256,
  caseName,
  expectedKind,
}: {
  absKeys: string;
  contentSha256: string;
  caseName: string;
  expectedKind: string;
}): KeyMatch => {
  if (expectedKind !== "checklist" && expectedKind !== "exact") {
    throw new Error(
      `Dossier ${contentSha256.slice(0, 16)} (${caseName}) uses "${expectedKind}" grading in baseline; council evolve-check requires deterministic "checklist" or "exact" reference keys in --keys-dir.`,
    );
  }
  const wantChecklist = expectedKind === "checklist";
  const directCandidates = wantChecklist
    ? [join(absKeys, `${contentSha256}.checklist.json`), join(absKeys, `${caseName}.checklist.json`)]
    : [join(absKeys, `${contentSha256}.key.json`), join(absKeys, `${caseName}.key.json`)];

  for (const file of directCandidates) {
    if (existsSync(file)) return { kind: expectedKind, path: file };
  }

  // Fallback: scan JSON manifests in absKeys by matching `contentSha256`
  for (const entry of readdirSync(absKeys, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const full = join(absKeys, entry.name);
    try {
      const parsed = JSON.parse(readFileSync(full, "utf8")) as Record<string, unknown>;
      if (parsed.contentSha256 !== contentSha256) continue;
      if (wantChecklist && Array.isArray(parsed.positiveChecks)) return { kind: "checklist", path: full };
      if (!wantChecklist && typeof parsed.expected === "string") return { kind: "exact", path: full };
    } catch {
      // skip unrelated JSON
    }
  }

  throw new Error(
    `Missing external ${expectedKind} reference in ${absKeys} for dossier ${contentSha256.slice(0, 16)} (case "${caseName}").`,
  );
};

const stageCleanCaseFromBaselineTrial = (bTrialDir: string, candCaseDir: string): void => {
  // Replay the sealed inputs even if the working copy of the case has since changed.
  const dossier = join(bTrialDir, "dossier");
  mkdirSync(candCaseDir);
  writeFileSync(join(candCaseDir, "eval-split.json"), JSON.stringify({ split: "holdout" }));
  cpSync(join(dossier, "case.md"), join(candCaseDir, "case.md"));
  const originals = join(dossier, "originals");
  const files = join(dossier, "files");
  const sources = join(candCaseDir, "sources");
  if (existsSync(originals)) cpSync(originals, sources, { recursive: true });
  if (existsSync(files)) {
    cpSync(files, sources, {
      recursive: true,
      // buildDossier recreates the extracted Markdown from the original binary.
      filter: (name) => !name.endsWith(".md") || !existsSync(join(originals, relative(files, name).slice(0, -3))),
    });
  }
};

const buildMatchedBenchmarkArgs = ({
  caseName,
  bTrialDir,
  pinnedSeatsFile,
}: {
  caseName: string;
  bTrialDir: string;
  pinnedSeatsFile: string;
}): string[] => {
  const bench = JSON.parse(readFileSync(join(bTrialDir, "benchmark.json"), "utf8")) as BenchmarkResult;
  const planPath = join(bTrialDir, "routing.json");
  const savedPlan = existsSync(planPath)
    ? (JSON.parse(readFileSync(planPath, "utf8")) as {
        settings?: {
          routing?: RoutingOptions;
          pinnedArbiter?: string;
          methods?: string[];
          soloFilter?: string[];
          armOrder?: string;
          preset?: string;
          perspective?: string;
          roles?: string[];
          assigns?: string[];
          pinRoles?: boolean;
          shard?: boolean;
          web?: boolean;
          failover?: boolean;
          quick?: boolean;
          noRubric?: boolean;
          noVerify?: boolean;
        };
      })
    : undefined;
  const s = savedPlan?.settings;

  const methods = s?.methods?.length ? s.methods : [...new Set(bench.contenders.map((c) => c.method))];
  const args: string[] = ["benchmark", caseName, "--seats-file", pinnedSeatsFile, "--methods", methods.join(","), "--no-auto-resume"];

  for (const flag of ["routing", "difficulty", "risk", "responsibility"] as const) {
    const value = s?.routing?.[flag];
    if (value) args.push("--" + flag, value);
  }
  if (s?.pinnedArbiter) args.push("--arbiter", s.pinnedArbiter);
  if (s?.soloFilter?.length) {
    args.push("--solo", s.soloFilter.join(","));
  }
  if (s?.armOrder === "shuffled" || s?.armOrder === "fixed") {
    args.push("--arm-order", s.armOrder);
  }
  const preset = s?.preset ?? bench.preset;
  if (preset) args.push("--preset", preset);
  const perspective = s?.perspective ?? bench.perspective;
  if (perspective) args.push("--perspective", perspective);
  for (const role of s?.roles ?? []) args.push("--role", role);
  for (const assign of s?.assigns ?? []) args.push("--assign", assign);
  if (s?.pinRoles) args.push("--pin-roles");
  if (s?.shard) args.push("--shard");
  if (s?.web) args.push("--web");
  if (s?.failover) args.push("--failover");
  if (s?.quick) args.push("--quick");
  if (s?.noRubric) args.push("--no-rubric");
  if (s?.noVerify) args.push("--no-verify");

  if (bench.allocation) {
    args.push("--rotation", bench.allocation.policy);
    if (bench.allocation.cycleLength !== null || bench.allocation.policy === "random") {
      args.push("--rotation-index", String(bench.allocation.index));
      args.push("--reviewers", String(bench.allocation.reviewers.length));
    }
    if (bench.allocation.heldOut) args.push("--holdout");
    if (bench.allocation.judgeOrder) args.push("--judge-order", bench.allocation.judgeOrder);
  }

  return args;
};

export const runPinnedWorktreeEvolutionCheck = async ({
  root,
  candidateWorktree,
  baselinePath,
  keysDir,
  seatsFile,
  contender,
  baseContender,
  candContender,
  repeats = 1,
  keepOnReject = false,
  skipUnitTests = false,
  note = () => {},
}: {
  root: string;
  candidateWorktree: string;
  baselinePath: string;
  keysDir: string;
  seatsFile?: string;
  contender?: string;
  baseContender?: string;
  candContender?: string;
  repeats?: number;
  keepOnReject?: boolean;
  skipUnitTests?: boolean;
  note?: (line: string) => void;
}): Promise<EvolutionCheckReport> => {
  if (!Number.isInteger(repeats) || repeats < 1) {
    throw new Error("--repeats must be a positive integer (>= 1).");
  }
  if (!existsSync(candidateWorktree)) {
    throw new Error(`Candidate worktree not found: ${resolve(candidateWorktree)}`);
  }
  if (!existsSync(baselinePath)) {
    throw new Error(`Baseline benchmark suite not found: ${resolve(baselinePath)}`);
  }
  if (!existsSync(keysDir)) {
    throw new Error(`External keys directory not found: ${resolve(keysDir)}`);
  }

  const absRoot = realpathSync(root);
  const candRoot = realpathSync(candidateWorktree);
  const absBaseline = realpathSync(baselinePath);
  const absKeys = realpathSync(keysDir);

  if (absRoot === candRoot || isOverlap(candRoot, absRoot)) {
    throw new Error("Candidate worktree must be a separate directory/worktree distinct from trusted main.");
  }
  if (!existsSync(join(candRoot, "bin", "council.ts"))) {
    throw new Error(`Candidate worktree is missing bin/council.ts: ${candRoot}`);
  }
  if (isOverlap(candRoot, absBaseline)) {
    throw new Error(`Baseline suite (${absBaseline}) must sit outside candidate worktree (${candRoot}).`);
  }

  const mainSandbox = resolveSandboxDir(absRoot);
  const candSandbox = resolveSandboxDir(candRoot);
  if (
    isOverlap(absRoot, absKeys) ||
    isOverlap(candRoot, absKeys) ||
    isOverlap(absBaseline, absKeys) ||
    isOverlap(mainSandbox, absKeys) ||
    isOverlap(candSandbox, absKeys)
  ) {
    throw new Error(
      `Answer-key isolation violation: --keys-dir (${absKeys}) must sit strictly outside main (${absRoot}), candidate (${candRoot}), baseline (${absBaseline}), and T3 sandbox (${mainSandbox}).`,
    );
  }

  const pinnedSeatsFile = realpathSync(seatsFile ?? join(absRoot, "seats.json"));
  if (isOverlap(candRoot, pinnedSeatsFile)) throw new Error("Use a trusted seats file outside the candidate.");
  const candCasesRoot = join(candRoot, "cases");
  const checkEmptyCases = () => {
    const st = lstatSync(candCasesRoot, { throwIfNoEntry: false });
    if (st && (!st.isDirectory() || readdirSync(candCasesRoot).some(n => n !== ".gitkeep"))) {
      throw new Error("Use a fresh candidate with an empty cases directory. Existing cases will not be overwritten.");
    }
  };
  checkEmptyCases();

  // Validate baseline suite and external keys upfront BEFORE spending any test/provider time
  const baseMap = loadGradedSuiteRepeats(absBaseline, repeats);
  const plannedDossiers: {
    contentSha256: string;
    caseName: string;
    keyMatch: KeyMatch;
    trials: { dir: string }[];
  }[] = [];

  const usedCaseNames = new Set<string>();
  const usedClusters = new Set<string>();
  for (const [contentSha256, trials] of baseMap.entries()) {
    if (trials.length < repeats) {
      throw new Error(
        `Baseline dossier ${contentSha256.slice(0, 16)} has only ${trials.length}/${repeats} graded repeat(s). Complete and grade all ${repeats} baseline repeats first.`,
      );
    }
    const clusters = new Set(trials.flatMap(t => t.clusterId ? [t.clusterId] : []));
    if (clusters.size > 1) throw new Error("Conflicting cluster metadata for the same baseline dossier.");
    for (const id of clusters) {
      if (usedClusters.has(id)) throw new Error("Select one independent case per cluster before replay.");
      usedClusters.add(id);
    }
    const firstBench = JSON.parse(readFileSync(join(trials[0].dir, "benchmark.json"), "utf8")) as BenchmarkResult;
    const rawCaseName = firstBench.caseName || `case-${contentSha256.slice(0, 12)}`;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(rawCaseName)) throw new Error("Unsafe baseline case name.");
    const caseName = usedCaseNames.has(rawCaseName) ? rawCaseName + "-" + contentSha256.slice(0, 8) : rawCaseName;
    usedCaseNames.add(caseName);

    const keyMatch = resolveExternalKeyForDossier({
      absKeys,
      contentSha256,
      caseName: rawCaseName,
      expectedKind: trials[0].kind,
    });
    const keyPath = realpathSync(keyMatch.path);
    if (!isOverlap(absKeys, keyPath)) throw new Error("Reference key escaped --keys-dir.");
    const referenceHash = sha256(readFileSync(keyPath));
    for (const trial of trials) {
      if (trial.kind !== keyMatch.kind || trial.referenceHash !== referenceHash)
        throw new Error("Reference key differs from the graded baseline for " + caseName);
      const identity = assertCoverage(join(trial.dir, "dossier"));
      if (trial.split && trial.split !== "holdout")
        throw new Error("Use only holdout cases for evolution checks: " + caseName);
      const { benchmarkId, provenance } = JSON.parse(readFileSync(join(trial.dir, "benchmark.json"), "utf8"));
      const { protocolDigest } = JSON.parse(readFileSync(join(trial.dir, "experiment.json"), "utf8"));
      const plan = JSON.parse(readFileSync(join(trial.dir, "routing.json"), "utf8"));
      if (sha256(JSON.stringify({ benchmarkId, identity, plan, protocolDigest })) !== provenance.experimentDigest)
        throw new Error("Baseline routing plan or dossier changed for " + caseName);
      if (identity.contentSha256 !== contentSha256)
        throw new Error("Baseline dossier differs from the graded benchmark for " + caseName);
    }
    plannedDossiers.push({
      contentSha256,
      caseName,
      keyMatch,
      trials: trials.map((t) => ({ dir: t.dir })),
    });
  }

  const disposable = keepOnReject ? undefined : disposableRevision(absRoot, candRoot);
  const generated = new Map<string, number>();
  const candNodeModules = join(candRoot, "node_modules");
  let linkInode: number | undefined;
  const unlinkDependencies = () => {
    const st = lstatSync(candNodeModules, { throwIfNoEntry: false });
    if (st?.isSymbolicLink() && st.ino === linkInode) rmSync(candNodeModules);
    linkInode = undefined;
  };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const auditDir = join(absRoot, "cases", "_metrics", "evolve");
  mkdirSync(auditDir, { recursive: true });
  const durableReportPath = join(auditDir, `evolve-${stamp}-${basename(candRoot)}.json`);

  const finalizeReport = ({
    verdict,
    stage,
    unitTestsPassed,
    candidateBenchmarksRun,
    reasons,
    comparison,
  }: {
    verdict: CompareVerdict;
    stage: EvolutionStage;
    unitTestsPassed: boolean | "skipped";
    candidateBenchmarksRun: number;
    reasons: string[];
    comparison?: SuiteComparison;
  }): EvolutionCheckReport => {
    unlinkDependencies();
    let actionTaken: EvolutionAction;
    if (verdict === "REJECT") {
      actionTaken = "kept_rejected_for_inspection";
      if (disposable && realpathSync(candRoot) === candRoot) {
        // Only drop outputs created by this invocation, never clean or reset the checkout.
        for (const [dir, inode] of generated) {
          if (lstatSync(dir, { throwIfNoEntry: false })?.ino === inode && realpathSync(dir) === dir)
            rmSync(dir, { recursive: true });
        }
        if (disposableRevision(absRoot, candRoot) === disposable) {
          const removal = spawnSync("git", ["-C", absRoot, "worktree", "remove", candRoot], { encoding: "utf8" });
          if (removal.status === 0) actionTaken = "removed_git_worktree";
          else reasons.push("Git declined worktree removal. Inspect the candidate manually.");
        }
      }
    } else if (verdict === "SHIP") {
      actionTaken = "staged_for_human_review";
    } else {
      actionTaken = "preserved_inconclusive";
    }

    const report: EvolutionCheckReport = {
      verdict,
      stage,
      actionTaken,
      evaluatedAtIso: new Date().toISOString(),
      trustedEvaluatorRoot: absRoot,
      candidateWorktree: candRoot,
      baselinePath: absBaseline,
      repeats,
      unitTestsPassed,
      candidateBenchmarksRun,
      reasons,
      ...(comparison ? { comparison } : {}),
      reportPath: durableReportPath,
    };
    writeFileSync(durableReportPath, JSON.stringify(report, null, 2));
    const localReport = join(candRoot, "evolve-report.json");
    if (existsSync(candRoot) && !lstatSync(localReport, { throwIfNoEntry: false })) {
      writeFileSync(localReport, JSON.stringify(report, null, 2), { flag: "wx" });
    }
    return report;
  };

  const execute = async () => {
    // Step 1: Candidate unit & typecheck gate (`npm test`)
    let unitTestsPassed: boolean | "skipped" = "skipped";
    if (!skipUnitTests) {
      note(`Running npm test inside candidate worktree ${candRoot}...`);
      const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
      const testRes = spawnSync(npmCmd, ["test"], { cwd: candRoot, encoding: "utf8" });
      if (testRes.status !== 0) {
        const tail = `${testRes.stdout ?? ""}\n${testRes.stderr ?? ""}`.trim().slice(-1200);
        return finalizeReport({
          verdict: "REJECT",
          stage: "unit_tests",
          unitTestsPassed: false,
          candidateBenchmarksRun: 0,
          reasons: [`Candidate failed npm test (exit ${testRes.status ?? 1}).`, ...(tail ? [tail] : [])],
        });
      }
      unitTestsPassed = true;
    }

    // Step 2: Execute matched-schedule candidate benchmarks & grade externally using `main`'s immutable evaluator
    checkEmptyCases();
    mkdirSync(candCasesRoot, { recursive: true });
    let candidateBenchmarksRun = 0;

    for (const item of plannedDossiers) {
      const candCaseDir = join(candCasesRoot, item.caseName);
      stageCleanCaseFromBaselineTrial(item.trials[0].dir, candCaseDir);
      generated.set(candCaseDir, lstatSync(candCaseDir).ino);

      const benchRoot = join(candCaseDir, "benchmarks");
      for (let r = 0; r < repeats; r++) {
        if (r > 0) await sleepMs(5);
        const beforeStamps = new Set(
          existsSync(benchRoot) ? readdirSync(benchRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [],
        );
        const args = buildMatchedBenchmarkArgs({
          caseName: item.caseName,
          bTrialDir: item.trials[r].dir,
          pinnedSeatsFile,
        });
        note(`Candidate benchmark [${item.caseName} repeat ${r + 1}/${repeats}]: council ${args.join(" ")}`);
        const benchRes = spawnSync(process.execPath, [join(candRoot, "bin", "council.ts"), ...args], {
          cwd: candRoot,
          env: process.env,
          encoding: "utf8",
        });
        if (benchRes.status !== 0) {
          const errOut = `${benchRes.stderr ?? ""}\n${benchRes.stdout ?? ""}`.trim();
          const kind = limitKind(errOut);
          if (kind === "quota" || kind === "rate" || kind === "offline" || kind === "billing") {
            return finalizeReport({
              verdict: "INCONCLUSIVE",
              stage: "provider_unavailable",
              unitTestsPassed,
              candidateBenchmarksRun,
              reasons: [
                `Provider or T3 availability limit (${kind}) stopped candidate evaluation on "${item.caseName}"; candidate worktree preserved intact.`,
                errOut.slice(-800),
              ],
            });
          }
          return finalizeReport({
            verdict: "REJECT",
            stage: "candidate_benchmark_crash",
            unitTestsPassed,
            candidateBenchmarksRun,
            reasons: [
              `Candidate benchmark crashed on "${item.caseName}" (repeat ${r + 1}/${repeats}, exit ${benchRes.status ?? 1}).`,
              errOut.slice(-800),
            ],
          });
        }

        const afterStamps = existsSync(benchRoot)
          ? readdirSync(benchRoot, { withFileTypes: true })
              .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !beforeStamps.has(d.name))
              .map((d) => d.name)
              .sort()
          : [];
        const newStamp = afterStamps.at(-1);
        if (!newStamp || !existsSync(join(benchRoot, newStamp, "benchmark.json"))) {
          return finalizeReport({
            verdict: "REJECT",
            stage: "candidate_benchmark_crash",
            unitTestsPassed,
            candidateBenchmarksRun,
            reasons: [`Candidate benchmark "${item.caseName}" exited 0 without producing sealed benchmark.json.`],
          });
        }

        const candBenchDir = join(benchRoot, newStamp);
        candidateBenchmarksRun++;

        // Grade strictly via trusted `main`'s `gradeTrial`, NEVER via candidate code
        if (item.keyMatch.kind === "checklist") {
          gradeTrial(candBenchDir, undefined, undefined, item.keyMatch.path);
        } else {
          gradeTrial(candBenchDir, item.keyMatch.path);
        }
      }
    }

    // Step 3: Compare candidate vs baseline using trusted `main`'s `compareExperimentSuites`
    const comparison = compareExperimentSuites(absBaseline, candCasesRoot, {
      contender,
      baseContender,
      candContender,
      repeats,
    });

    if (unitTestsPassed !== true && comparison.verdict === "SHIP") {
      comparison.verdict = "INCONCLUSIVE";
      comparison.reasons.push("Unit tests were skipped. Run the full gate before promotion.");
    }
    return finalizeReport({
      verdict: comparison.verdict,
      stage: "holdout_comparison",
      unitTestsPassed,
      candidateBenchmarksRun,
      reasons: comparison.reasons,
      comparison,
    });
  };
  try {
    if (!existsSync(candNodeModules) && existsSync(join(absRoot, "node_modules"))) {
      symlinkSync(join(absRoot, "node_modules"), candNodeModules);
      linkInode = lstatSync(candNodeModules).ino;
    }
    return await execute();
  } finally {
    unlinkDependencies();
  }
};
