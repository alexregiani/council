#!/usr/bin/env node
// Puts a task to multiple AIs from different providers — either in classic peer-rated Council mode
// (best answer wins) or Adversarial Blackboard Tribunal mode (orthogonal roles + arbiter + post-verify).
//
//   node bin/council.ts start <case> [--mode council|tribunal] [--preset lawyers|accountants|implementation|strategy|self-improve|custom]
//                                    [--perspective "..."] [--role "Title::Lens::Mandate"] [--assign <seat>=<role>] [--pin-roles]
//                                    [--arbiter <seatId>] [--seats-file <path>] [--shard] [--no-verify] [--web] [--failover] [--quick] [--no-rubric]
//   node bin/council.ts self-improve [--focus "..."] [--no-web] [--failover] [--shard] [--dry-run] [--no-rubric]
//   node bin/council.ts resume <case>
//   node bin/council.ts presets
//   node bin/council.ts install-global
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {studyStatus} from "../lib/study-status.ts";
import { registerStudy } from "../lib/study.ts";
import { scheduler } from "../lib/scheduler.ts";
import { requestProbe, setPower, workerStatus } from "../lib/worker.ts";
import { cancelRetry, notifications, retryDue, retryList, withRecovery } from "../lib/recovery.ts";
import { errorText } from "../lib/availability.ts";
import { evaluate, MIN_CASES, readObservations } from "../lib/learning.ts";
import { exportVerifiedArtifacts } from "../lib/artifacts.ts";
import { aggregateWorkspaceStats, type BenchmarkMethod, experimentDirectory, runBenchmarkSuite } from "../lib/benchmark.ts";
import { compareExperimentSuites, stageSanitizedSelfImproveMetrics } from "../lib/compare.ts";
import { runPinnedWorktreeEvolutionCheck } from "../lib/evolve.ts";
import { seedPilotEvals } from "../lib/seed-evals.ts";
import { deliver, failed } from "../lib/briefs.ts";
import { hold } from "../lib/council.ts";
import { assertHarnessWalls, inspectSandbox, sandboxPath, resolveSandboxDir } from "../lib/harness.ts";
import { assertCoverage, buildDossier, dossierIdentity, fingerprint, readCase, sha256 } from "../lib/intake.ts";
import { parseAssignments, parseRoleSpec, PRESETS, type PresetGroup, resolvePresetId, resolveRoles } from "../lib/presets.ts";
import { blackboardText, page, text, tribunalPage, tribunalText } from "../lib/report.ts";
import { cleanupIsolatedStage, createCliTools, loadOrCreateState, prepareIsolatedStage, highStakes, requireAll, validateRoster, writeAtomic } from "../lib/runner.ts";
import { routeModels, validateRouting, type Roster as SeatsConfig, type RoutingOptions } from "../lib/routing.ts";
import { connectBroker, loadConnection, preflightProfiles, usage as readUsage } from "../lib/control.ts";
import { checkClaims,loadClaims } from "../lib/claims.ts";
import { completeArchive, attestArchive, verifyArchive } from "../lib/archive.ts";
import { brokerMode, health } from "../lib/gateway-client.ts";
import { setDashboardStage } from "../lib/live-status.ts";
import { LiveView, selectLiveRun, terminalLive, watchLive } from "../lib/live-view.ts";
import { checkT3 } from "../lib/t3.ts";
import { compileRunTelemetry, exportRunTelemetryFiles, inferModelFamily, toCsv } from "../lib/telemetry.ts";
import { allocate, enforceSeparation, type ScheduleOptions } from "../lib/rotation.ts";
import { gradeRoles, gradeTrial, shadowRoles } from "../lib/outcomes.ts";
import { recordTrial } from "../lib/trials.ts";
import { holdTribunal, reconcileVerification } from "../lib/tribunal.ts";
import type { Mode, Run, Seat } from "../lib/types.ts";

const root = dirname(import.meta.dirname);

const showRouter = () => {
  const observations = readObservations(root);
  const segments = new Map(observations.map(o => [o.segment.key, o.segment]));
  const groups = [...segments.values()].map(segment => evaluate(segment, observations));
  const rows = groups.flatMap(g => g.stats.map(s => [
    g.segment.key, g.segment.mode, g.segment.preset, g.segment.task, g.segment.difficulty,
    g.segment.risk, g.segment.responsibility, g.cases, s.tier, s.meanScore, s.meanDelta,
    s.worstDelta, s.minCorrectness, s.critical, s.blocked, s.meanSeconds, s.meanEstimatedTokens, s.eligible, g.shadowCandidate ?? "",
  ]));
  const dir = join(root, "cases", "_metrics");
  mkdirSync(dir, { recursive: true });
  const csv = join(dir, "routing.csv");
  writeAtomic(csv, toCsv(["group", "mode", "preset", "task", "difficulty", "risk", "responsibility", "dossiers",
    "tier", "mean_score", "mean_delta_vs_premium", "worst_delta_vs_premium", "min_correctness", "critical_flags", "blocked",
    "mean_seconds", "mean_est_tokens", "eligible", "shadow_candidate"], rows));
  console.log(JSON.stringify({ observations: observations.length, minimumDistinctDossiers: MIN_CASES, groups, csv }, null, 2));
};

const showPresets = (): void => {
  const out = Object.values(PRESETS).map((p) => ({
    id: p.id,
    group: p.group,
    name: p.name,
    domain: p.domain,
    roles: p.roles.map((r, idx) => ({ index: idx + 1, key: r.key ?? `role-${idx + 1}`, title: r.title })),
  }));
  console.log(JSON.stringify({ presets: out }, null, 2));
};

const GROUP_LABELS: Record<PresetGroup, string> = {
  core: "Core Domain Panels",
  delivery: "Product & Engineering Delivery Panels",
  growth: "Growth, Advertising, Copywriting & Design Panels",
  studio: "Studio Deal, Operations & Governance Panels",
  meta: "Meta & Custom Panels",
};

const showHelp = (): void => {
  const groups: PresetGroup[] = ["core", "delivery", "growth", "studio", "meta"];
  const presetSections = groups
    .map((g) => {
      const items = Object.values(PRESETS).filter((p) => p.group === g);
      const lines = items.map((p) => {
        const keys = p.roles.map((r) => r.key ?? r.title).join(", ");
        return `    ${p.id.padEnd(15)} ${p.name}  [roles: ${keys}]`;
      });
      return `  ${GROUP_LABELS[g]}:\n${lines.join("\n")}`;
    })
    .join("\n\n");
  console.log(`Council — Multi-Provider Deliberation & Adversarial Tribunal for T3 Code

MODES
  council (default)   Eligible answers only: blind draft -> peer rating -> improve -> re-rate -> fix/confirm.
  tribunal            Orthogonal specialists -> blind discovery (up to 12 issues/seat) -> grounded cross-exam
                      -> selective rebuttal -> Proof-Over-Plurality Decoupled Arbiter -> verification, one repair and independent recheck.

COMMANDS
  council gateway-connect               Save the pinned gateway and explicit limits for T3 and scheduled retries
  council gateway-check                 Check the pinned broker and budget ledger without a provider call
  council verify-archive <run-dir>       Verify local evidence and any signed gateway archive seal
  council attest-archive <run-dir>       Recover a lost seal from the original broker without model calls
  council watch <case-or-run-dir>        Follow live turns, verified usage and cached quota. Add --once for a snapshot
  council usage <run-dir>                Inspect turn budgets, receipts and measured provider costs
  council register-study <plan> <file>   Freeze one contrast and case schedule before enrollment
  council study-status <file>            Show every scheduled repeat, including missing trials
  council compare <dir> <dir> --study <file>  Apply registered safety, uncertainty and resource gates
  council evolve-check <worktree>        Evaluate a reviewed candidate in a disposable environment. Worktree preserved
  council compare <base> <cand>         Offline holdout A/B ratchet (SHIP/REJECT/INCONCLUSIVE, --repeats k for pass^k)
  council seed-evals --keys-dir <dir>   Generate 12-case 4-track synthetic pilot suite + external sealed checklists
  council grade-roles <case> --run <stamp>  Review process evidence after freezing expert grades
  council grade <case> --run <stamp>    Offline review template. Add --checklist <file>, --review <file>, or --key <file>
  council plan <case> [options]         Preview model tiers, effort and reasons locally without calling providers
  council start <case> [options]        Build locked dossier (.docx/.xlsx/.pdf/code/images) & run all rounds
  council resume <case> [--run <stamp>] Resume a checkpoint after provider reset, defaulting to the latest run
  council notifications                  Read the 50 latest local recovery events and report paths
  council scheduler test                 Queue a worker test with T3 and a desktop alert (no model calls)
  council scheduler stay-awake|allow-sleep  Control AC-only sleep prevention for pending retries on macOS
  council retries                        List paused runs and scheduled retry times
  council cancel-retry <case> --run <stamp>  Cancel automatic retry and keep checkpoints
  council scheduler install|status|remove    Manage a macOS LaunchAgent or Linux systemd user timer
  council retry-due                      Run due jobs once (for external schedulers)
  council calibrate <case> [--mode ...] Compare eligible tiers blindly. Uses multiple paid panels. No high-risk trials
  council router                        Review shadow calibration and export cases/_metrics/routing.csv
  council calibrate <case> --resume     Continue the latest unfinished calibration with the frozen roster
  council benchmark <case> [options]    Run Solo AIs vs. Classic Council vs. Tribunal + blind judges with overlap reporting
                                        -> exports graph-ready CSVs, benchmark.xlsx, and SVG chart benchmark.html
  council stats                         Aggregate all historical runs & benchmarks into cases/_metrics/ (.csv + .xlsx)
  council doctor                        Verify Node >=22.18, T3 Code connection, seats.json diversity, and tools
  council self-improve [options]        Audit & evolve Council itself (snapshots code, excludes private cases, offline with text gateway)
  council presets                       Print built-in presets and assignable role keys as JSON
  council install-global                Install $council / /council globally + ~/.local/bin/council CLI
  council help  (or --help / -h)        Show this cheat sheet

LIVE EXECUTION
  Direct T3 runs use your configured subscription or API-key instances when no gateway is configured.
  Multiple seats can share an instance. Use unique seat IDs. Strict and holdout schedules need distinct model families.
  Consequential work and benchmarks require risk.json and a restricted COUNCIL_GATEWAY.
  See GATEWAY.md for the text-only API broker, separate credentials and spending limits.
  See OPERATIONS.md for receipts, risk declarations and studies.
  Independent drafts use separate authors and a blind selector. Only a human may authorize action.

PRESETS & ASSIGNABLE ROLE KEYS  (--preset <id>  |  --assign <seatId>=<roleKey>)
${presetSections}

KEY OPTIONS
  --mode council|tribunal               Choose deliberation mode (default: council)
  --preset <id>                         Use any specialist role preset above (aliases like quote/sow/mvp/copy/tax work)
  --perspective "<text>"                Lock client/stakeholder perspective (e.g. "Supplier", "Series A Founder")
  --role "Title::Lens::Mandate"         Add custom specialist roles (repeatable)
  --assign <seatId>=<role>              Pin a specific AI to a role key, 1..N index, or custom spec (repeatable)
  --pin-roles                           Keep preset roles in seats.json order (1..N) across runs
  --rotation <policy>                   balanced, strict, fixed, random or adaptive (shadow only)
  --rotation-index <n>                  Reproduce a schedule row (starts at 1). No counter increment
  --reviewers <2..5>                     Explicit reviewer count. Strict tribunal needs a separate arbiter
  --holdout                             Reserve one rotating family exclusively for benchmark judging
  benchmark <case> --dry-run             Preview the next role allocation, outside judges and planned filing count
  --judge-order paired|single           Benchmark default paired. Two fresh filings per judge, one vote
  --arbiter <seatId>                    Choose which AI acts as the Decoupled Arbiter (tribunal mode)
  --routing auto|fixed                  Auto selects configured tiers. Fixed uses base models (benchmark default)
  --difficulty low|medium|high          Assess reasoning needed (start, plan, calibrate, benchmark)
  --risk low|medium|high                Assess harm if wrong. High forces base models on tiered seats
  --responsibility low|medium|high      Assess decision authority. Local safety floors always apply in auto
  --seats-file <path>                   Use a custom roster JSON for this run without editing seats.json
  --shard                               Run Sharded Swarm Pre-Scan across sections/sheets/files on huge dossiers
  --failover                            Allow substitutes at initial review or judgment (same model for high stakes)
  --live / --no-live                     Force live progress or disable the terminal dashboard
  --no-auto-resume                      Leave quota pauses for manual resumption only
  --require-all                         Pause on missing reviewers (automatic for high stakes and benchmarks)
  --web / --no-web                      Enable web search (off by default on start; on by default on self-improve)
  --quick                               (Classic) Exit after Round 2 only when all 6 strict consensus floors pass
  --no-rubric / --no-verify             (Tribunal) Omit 4-axis rubric or skip Phase 5 post-synthesis verification
  --methods solo,bo3,independent,council,tribunal   (Benchmark) Contenders to compare head-to-head (bo3 = 3 drafts + 1 selection)
  --solo <seatId[,seatId]>              (Benchmark) Limit Solo / Best-of-3 arms to specific seat IDs (default: all primary seats)
  --arm-order shuffled|fixed            (Benchmark) Randomize execution order across arms (default: shuffled on multi-method)
  --second-review <file> --rubric <file>  Add to --review for paired blind grading
  --adjudication <file>                  Independent third review when the first two disagree
  --checklist <manifest.json>           (Grade) Programmatic planted-defect, false-alarm & missing-fact escalation grader
  --repeats <k>                         (Compare/Evolve) Require all k repeats per dossier to pass (pass^k consistency)
  --contender <id>                      (Compare/Evolve) Contender ID to compare across graded suites (or --base-contender / --cand-contender)
  --baseline <dir> --keys-dir <dir>     (Evolve/Seed) Frozen graded baseline suite and strictly external answer-keys folder
  --keep-on-reject                      (Evolve) Compatibility flag. Rejected worktrees are preserved
  --skip-unit-tests                     (Evolve) Diagnostic only. Disables SHIP
  --resume                              Continue an unfinished benchmark or calibration from its checkpoints

HOW TO READ RESULTS
  pending_review                        Resolve objections, missing checks and decision cards before relying on a draft
  No winner / unavailable               Judges may tie or abstain. A preference is not a correctness guarantee
  benchmarkJudges in seats.json         Optional separate fixed judges. Shared families are excluded from outside results\n  coverage.json                         Review extraction warnings. Incomplete inputs stop before dispatch
  Journal format: de-DE EUR 2           Example case.md line for required financial tables (default en-US, 2 decimals)
  Shadow calibration                    Collects evidence without changing live model choices

EXPORTED OUTPUTS & HARD GRAPH TELEMETRY
  result.html / benchmark.html          Interactive T3 Code inline report + pure-SVG Pareto, Gantt & Win-Matrix charts
  answer.md / result.md / blackboard.md Final deliverable, executive summary, and full claim audit trail
  telemetry.json / deliverables/        Auto-exported Word (.docx), Excel (.xlsx), CSVs, unified .patch, PLUS
                                        telemetry.xlsx & telemetry-{steps,phases,seats,dispatches}.csv on completed runs
  Diagnostics, Reversed                Agreement, matched family gap, order changes and reversed filings
  Accuracy, Roles, RolePerformance       Offline grades and Wilson 95% intervals by distinct dossier
  RotationEffects, TrialCosts           Matched reruns and supplied cost per independently correct answer
  all-trials.json / all-trials.csv       Trial status, inclusion and provenance. Billing stays unknown
  cases/_metrics/all-metrics.xlsx       Master cross-case longitudinal workbook & CSVs built by "council stats"

EXAMPLES
  # In T3 Code: type "$council" + Enter for clickable choice cards, or "$council help" for this guide
  council benchmark msa --preset lawyers --perspective "Supplier" --failover
  council stats
  council start launch-campaign --mode tribunal --preset agency --assign gpt=hunter --assign claude=copywriter --assign gemini=artdirector --failover
  council start get-clients --mode tribunal --preset outbound --web --failover
  council start landing-redesign --mode tribunal --preset design --failover
  council start deal-sow --mode tribunal --preset proposal --perspective "Software Studio" --failover
  council start client-app --mode tribunal --preset rescue --shard --failover
  council plan msa --mode tribunal --preset lawyers --perspective "Supplier" --reviewers 2
  council self-improve --failover --focus "Reduce latency"
`);
};

const runDoctor = async (seatsFile?: string): Promise<void> => {
  const checks: { check: string; status: "pass" | "warn" | "fail"; detail: string }[] = [];
  const [maj, min] = process.versions.node.split(".").map(Number);
  const nodeOk = maj > 22 || (maj === 22 && min >= 18);
  checks.push({
    check: "node_version",
    status: nodeOk ? "pass" : "fail",
    detail: `Node ${process.versions.node} (requires >= 22.18 for native TypeScript stripping)`,
  });

  const seatsPath = seatsFile ? resolve(seatsFile) : join(root, "seats.json");
  if (!existsSync(seatsPath)) {
    checks.push({
      check: "seats_config",
      status: "fail",
      detail: `Missing ${seatsPath}. Copy seats.example.json to seats.json and set your T3 Code provider instances.`,
    });
  } else {
    try {
      const cfg = JSON.parse(readFileSync(seatsPath, "utf8")) as SeatsConfig;
      const { warnings } = validateRoster(cfg);
      validateRouting({}, cfg);
      const families = [...new Set(cfg.seats.map(inferModelFamily))];
      if (!cfg.arbiter || families.includes(inferModelFamily(cfg.arbiter)) || families.includes("other") ||
          inferModelFamily(cfg.arbiter) === "other" || cfg.seats.length !== families.length)
        warnings.push("Strict tribunal cannot fill all configured slots independently. Add another family or preview a smaller --reviewers count.");
      checks.push({
        check: "seats_config",
        status: warnings.length > 0 || families.length < 2 ? "warn" : "pass",
        detail: `${cfg.seats.length} primary seat(s) across ${families.length} model family/families (${families.join(", ")})${warnings.length > 0 ? ` — ${warnings.join(" ")}` : ""}`,
      });
    } catch (err) {
      checks.push({ check: "seats_config", status: "fail", detail: (err as Error).message });
    }
  }

  try {
    const sandboxDir = sandboxPath(root);
    if (existsSync(sandboxDir)) inspectSandbox(sandboxDir);
    checks.push({
      check: "harness_wall",
      status: "pass",
      detail: `T3 workspace ${sandboxDir} (${existsSync(sandboxDir) ? "read-only" : "not initialized"}). OS and tool isolation require a separate enforcement layer.`,
    });
  } catch (err) {
    checks.push({ check: "harness_wall", status: "fail", detail: (err as Error).message });
  }

  if(brokerMode()) {
    try {
      const broker=await health(process.env.COUNCIL_GATEWAY!);
      checks.push({check:"protected_execution",status:"pass",detail:"Pinned gateway online with "+broker.profiles.length+" approved profiles. No provider calls."});
    } catch(error) {
      checks.push({check:"protected_execution",status:"fail",detail:(error as Error).message});
    }
  } else checks.push({check:"protected_execution",status:"warn",detail: process.env.COUNCIL_GATEWAY
    ? "Gateway configured. Check external permissions, budget and receipt reconciliation in a disposable trial."
    : "No COUNCIL_GATEWAY. Protected tasks and experiments cannot dispatch."});
  if(!process.env.COUNCIL_GATEWAY) try {
    await checkT3(root);
    checks.push({ check: "t3_connection", status: "pass", detail: `T3 Code reachable and project registered (${root})` });
  } catch (err) {
    checks.push({
      check: "t3_connection",
      status: "fail",
      detail: `${(err as Error).message} (ensure T3 Code is running and ${root} is registered as a project)`,
    });
  }

  const tu = spawnSync("textutil", ["-help"], { encoding: "utf8" });
  const hasTextutil = tu.error === undefined;
  checks.push({
    check: "docx_exporter",
    status: hasTextutil ? "pass" : "warn",
    detail: hasTextutil
      ? "macOS textutil available (.docx deliverable export & legacy .doc/.rtf intake enabled)"
      : "textutil not found (.docx/.xlsx/.pdf/CSV/code intake & .xlsx/CSV/.patch exports work; .docx deliverable export skipped)",
  });

  const ok = !checks.some((c) => c.status === "fail");
  console.log(JSON.stringify({ ok, checks }, null, 2));
  if (!ok) process.exitCode = 1;
};

const installGlobal = (): void => {
  const home = homedir();
  const srcSkill = join(root, ".agents", "skills", "council", "SKILL.md");
  const raw = readFileSync(srcSkill, "utf8");
  // Keep workspace `.claude/skills/council/SKILL.md` synced as a real file (Windows-safe, no POSIX symlink required)
  const localClaudeSkillDir = join(root, ".claude", "skills", "council");
  mkdirSync(localClaudeSkillDir, { recursive: true });
  writeFileSync(join(localClaudeSkillDir, "SKILL.md"), raw);

  const patched = raw.replaceAll("node bin/council.ts", `node "${join(root, "bin", "council.ts")}"`)
    .replaceAll("--seats-file seats.grok.json",`--seats-file "${join(root,"seats.grok.json")}"`)
    .replaceAll("`OPERATIONS.md`", "`"+join(root,"OPERATIONS.md")+"`")
    .replaceAll("`GATEWAY.md`", "`"+join(root,"GATEWAY.md")+"`");

  const targets = [
    join(home, ".agents", "skills", "council"),
    join(home, ".claude", "skills", "council"),
    ...(existsSync(join(home, ".claude_personal")) ? [join(home, ".claude_personal", "skills", "council")] : []),
    ...(existsSync(join(home, ".codex")) ? [join(home, ".codex", "skills", "council")] : []),
    ...(existsSync(join(home, ".gemini", "config")) ? [join(home, ".gemini", "config", "skills", "council")] : []),
  ];
  for (const dir of targets) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), patched);
  }

  // Also install flat slash-command files for Claude Code accounts so `/council` shows immediately in autocomplete.
  const commandTargets = [
    join(home, ".claude", "commands", "council.md"),
    ...(existsSync(join(home, ".claude_personal"))
      ? [join(home, ".claude_personal", "commands", "council.md")]
      : []),
  ];
  const cmdBody = `---\ndescription: Run a multi-provider Council or Adversarial Tribunal (GPT, Claude, Gemini)\nargument-hint: [optional task or files]\n---\n\nFollow the instructions in \`${join(home, ".agents", "skills", "council", "SKILL.md")}\` for: "$ARGUMENTS"\n`;
  for (const file of commandTargets) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, cmdBody);
  }

  let cliBin: string | null = null;
  const localBin = join(home, ".local", "bin");
  if (existsSync(localBin)) {
    cliBin = join(localBin, "council");
    writeFileSync(cliBin, `#!/usr/bin/env sh\nexec node "${join(root, "bin", "council.ts")}" "$@"\n`);
    chmodSync(cliBin, 0o755);
  }

  console.log(JSON.stringify({ installedGlobalSkills: targets, installedCommands: commandTargets, cliBin, projectRoot: root }, null, 2));
};

type StartOpts = {
  live?: boolean;
  preview?: boolean;
  noAutoResume?: boolean;
  requireAll?: boolean;
  schedule?: ScheduleOptions;
  routing?: RoutingOptions;
  web: boolean;
  mode?: string;
  preset?: string;
  perspective?: string;
  roles: string[];
  assigns: string[];
  pinRoles: boolean;
  arbiterOverride?: string;
  seatsFile?: string;
  shard: boolean;
  noVerify: boolean;
  failover: boolean;
  quick: boolean;
  noRubric: boolean;
  verifyStaged?: string[];
  inputDir?: string;
};

const resolveArbiterOverride = (selector: string | undefined, config: SeatsConfig): Seat | undefined => {
  if (!selector) return config.arbiter;
  const all = [...config.seats, ...(config.fallbacks ?? []), ...(config.arbiter ? [config.arbiter] : [])];
  const found =
    all.find((s) => s.id === selector) ??
    all.find((s) => s.model.toLowerCase() === selector.toLowerCase() || s.name.toLowerCase().includes(selector.toLowerCase()));
  if (!found) {
    throw new Error(
      `Unknown --arbiter "${selector}". Available IDs: ${all.map((s) => s.id).join(", ")}.`,
    );
  }
  // An explicit arbiter choice pins the base model.
  const { tiers: _tiers, ...pinned } = found;
  const usedPanelOrFallbackIds = new Set([...config.seats, ...(config.fallbacks ?? [])].map((s) => s.id));
  return usedPanelOrFallbackIds.has(found.id)
    ? { ...pinned, id: `arbiter-${found.id}`, name: `${found.name} (Arbiter)` }
    : pinned;
};

const start = async (name: string, opts: StartOpts): Promise<void> => {
  const caseDir = join(root, "cases", name);
  const file = join(opts.inputDir ?? caseDir, "case.md");
  if (!existsSync(file)) throw new Error(`Write ${file} first. It holds the task.`);
  const parsed = readCase(readFileSync(file, "utf8"));
  const { title, criteria } = parsed;
  const seatsPath = opts.seatsFile ? resolve(opts.seatsFile) : join(root, "seats.json");
  if (!existsSync(seatsPath)) throw new Error(`Seats config not found: ${seatsPath}`);
  const rawConfig = JSON.parse(readFileSync(seatsPath, "utf8")) as SeatsConfig;
  const config = { ...rawConfig, arbiter: resolveArbiterOverride(opts.arbiterOverride, rawConfig) };
  validateRoster(config);
  validateRouting(opts.routing ?? {}, config);
  if (!opts.preview && !brokerMode()) await checkT3(root);

  const rawMode = (opts.mode ?? parsed.mode ?? "council").toLowerCase();
  if (rawMode !== "council" && rawMode !== "tribunal") {
    throw new Error(`Unknown mode "${rawMode}". Use "council" or "tribunal".`);
  }
  const mode: Mode = rawMode;
  const preset = resolvePresetId(opts.preset ?? parsed.preset);
  const perspective = opts.perspective ?? parsed.perspective;
  const cliRoles = opts.roles.map((raw, i) => parseRoleSpec(raw, i));
  const customRoles = cliRoles.length > 0 ? cliRoles : parsed.customRoles;
  const cliAssignments = opts.assigns.length > 0 ? parseAssignments(opts.assigns) : {};
  const assignments = { ...parsed.assignments, ...cliAssignments };
  const pinRoles = opts.pinRoles || parsed.pinRoles === true;
  const shard = opts.shard || parsed.shard === true;

  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString();
  const stamp = `${local.slice(0, 10)}-${local.slice(11, 23).replaceAll(":", "").replace(".", "-")}`;
  const dir = join(caseDir, "runs", stamp);
  const prepare = async (folder: string) => {
    const dossier = join(folder, "dossier");
    const built = await buildDossier(opts.inputDir ?? caseDir, dossier);
    const tribunal = mode === "tribunal";
    const route = (roster: SeatsConfig) => routeModels({
      seats: roster.seats,
      arbiter: tribunal ? roster.arbiter : undefined,
      fallbacks: opts.failover ? config.fallbacks : undefined,
    }, dossier, opts.routing, {
      root, excludeContext:dossierIdentity(dossier).contentSha256, settings: { judge: config.arbiter, benchmarkJudges: config.benchmarkJudges, customRoles, assignments, pinRoles, perspective, quick: opts.quick, noVerify: opts.noVerify, noRubric: opts.noRubric },
      tribunal: mode === "tribunal", preset, shard, web: opts.web, instructions: [perspective, ...opts.roles, ...opts.assigns].join("\n"),
    });
    const fullRouted = route(config);
    const base = fullRouted.decision;
    const high = base.risk === "high" || base.responsibility === "high";
    if (!opts.preview) assertCoverage(dossier);
    if (!opts.preview && base.requiresClassification) throw new Error("Ambiguous commitment. Supply a human assessment with --risk low|medium|high. Resolve unknown authority, recipient or exposure in risk.json.");
    const draw = allocate(config, opts.schedule ?? {}, {
      root, trial: name + "/" + stamp, preview: opts.preview, tribunal, protectedTask: high,
      domain: preset ?? "custom", stratum: [base.risk, base.responsibility, base.target, customRoles],
      pinned: pinRoles || Object.keys(assignments).length > 0 || !!opts.arbiterOverride,
    });
    const routed = route(draw);
    const { allocation } = draw;
    routed.decision.allocation = allocation;
    enforceSeparation(allocation, routed.seats, routed.arbiter);
    if (high && tribunal && !allocation.separateArbiter)
      throw new Error("Consequential work requires a separate arbiter family.");
    if (allocation.policy === "strict" && (opts.noVerify || opts.quick))
      throw new Error("Strict runs require full verification and deliberation.");
    const roles = resolveRoles(routed.seats, { preset, customRoles, assignments,
      pinRoles: pinRoles || !!preset || tribunal || !!customRoles.length, force: tribunal });
    if (allocation.policy === "adaptive") {
      const candidatePool = [...fullRouted.seats, ...(fullRouted.arbiter ? [fullRouted.arbiter] : [])];
      allocation.shadow = shadowRoles(root, dossierIdentity(dossier).contentSha256,
        preset ?? "custom", mode, routed.decision, routed.seats, roles, routed.arbiter, candidatePool);
    }
    return { ...built, ...routed, roles, warnings: [...built.warnings, ...allocation.warnings, ...validateRoster(routed).warnings] };
  };
  if (opts.preview) {
    const temp = mkdtempSync(join(caseDir, ".plan-"));
    try {
      const plan = await prepare(temp);
      const fullPanelRequired = requireAll({ routing: plan.decision, preset, requireAll: opts.requireAll });
      console.log(JSON.stringify({ mode, preset, fullPanelRequired, ...plan }, null, 2));
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    return;
  }
  mkdirSync(join(caseDir, "runs"), { recursive: true });
  mkdirSync(dir);
  recordTrial(dir, "planned");
  const { contextId, warnings, seats, fallbacks, arbiter, decision, roles } = await prepare(dir).catch(error => {
    recordTrial(dir, "excluded", "pre-dispatch validation failed");
    throw error;
  });
  if (opts.verifyStaged && opts.verifyStaged.length > 0) {
    const indexMd = readFileSync(join(dir, "dossier", "INDEX.md"), "utf8");
    const missing = opts.verifyStaged.filter((rel) => !indexMd.includes(`files/${rel}`));
    if (missing.length > 0) {
      throw new Error(`Self-improve dossier is missing staged source(s) in INDEX.md: ${missing.join(", ")}`);
    }
  }

  loadOrCreateState(dir, seats);
  const run: Run = {
    id: `${name}/${stamp}`,
    routing: decision,
    dossierIdentity: dossierIdentity(join(dir, "dossier")),
    coverageHash:sha256(readFileSync(join(dir,"coverage.json"))),
    claimPolicy:loadClaims(join(dir,"dossier"))?.digest,
    requireAll: opts.requireAll,
    title,
    root,
    dir,
    contextId,
    seats,
    criteria,
    web: opts.web,
    ...(mode !== "council" ? { mode } : {}),
    ...(preset ? { preset } : {}),
    ...(perspective ? { perspective } : {}),
    ...(roles ? { roles } : {}),
    ...(Object.keys(assignments).length > 0 ? { assignments } : {}),
    ...(pinRoles ? { pinRoles: true } : {}),
    ...(mode === "tribunal" && arbiter ? { arbiter } : {}),
    ...(opts.failover && fallbacks ? { fallbacks, failover: true } : {}),
    ...(opts.quick ? { quick: true } : {}),
    ...(opts.noRubric ? { noRubric: true } : {}),
    ...(shard ? { shard: true } : {}),
    ...(opts.noVerify ? { noVerify: true } : {}),
  };
  const manifest = JSON.stringify(run, null, 2);
  writeAtomic(join(dir, "steps", "roster.sha256"), sha256(manifest));
  writeAtomic(join(dir, "run.json"), manifest);
  console.log(`"${title}" goes to ${seats.map((seat) => seat.name).join(", ")}.`);
  if (mode === "tribunal") {
    console.log(
      `Mode: adversarial tribunal (${preset ?? "custom"} roles, arbiter: ${arbiter?.name ?? seats[0].name}${shard ? ", sharded swarm pre-scan on" : ""}).`,
    );
  } else {
    console.log(`They score each other on: ${criteria.map((each) => each.name).join(", ")}.`);
  }
  if (requireAll(run)) console.log("All required reviewers must finish. Missing coverage pauses this run.");
  const schedule = decision.allocation!;
  console.log(`Role policy ${schedule.policy}, row ${schedule.index}.${schedule.arbiter ? " Arbiter " + schedule.arbiter : ""}`);
  console.log(`Routing (${decision.policy}): ${decision.choices.map(c => c.id + "=" + c.tier).join(", ")}. ${decision.reasons.join(", ")}.`);
  if (schedule.shadow) console.log(JSON.stringify(schedule.shadow));
  for (const warning of warnings) console.log(`Note: ${warning}`);
  console.log(`How far it is: ${join(dir, "log.txt")}`);
  await carryOut(run, false, opts.noAutoResume, opts.live);
};

const resume = async (name: string, selected?: string, automatic = false, disabled = false, live = false): Promise<void> => {
  const runs = join(root, "cases", name, "runs");
  const last = existsSync(runs)
    ? readdirSync(runs)
        .filter((each) => (!selected || each === selected) && existsSync(join(runs, each, "run.json")))
        .sort()
        .at(-1)
    : undefined;
  if (last === undefined && selected) throw new Error("Unknown run: " + selected);
  if (last === undefined) throw new Error(`No council has been started on "${name}".`);
  if (existsSync(join(runs, last, "result.html"))) {
    throw new Error(`That council has finished. Its result is ${join(runs, last, "result.html")}.`);
  }
  const manifest = readFileSync(join(runs, last, "run.json"), "utf8");
  const run = JSON.parse(manifest) as Run;
  const seal = join(runs, last, "steps", "roster.sha256");
  if (!existsSync(seal) || sha256(manifest) !== readFileSync(seal, "utf8") || !run.dossierIdentity || !run.coverageHash)
    throw new Error("Run settings or role assignments changed. Restore the original run or start a new one.");
  validateRoster({ seats: run.seats, arbiter: run.arbiter, fallbacks: run.fallbacks });
  if (run.dir !== join(runs, last) || run.id !== name + "/" + last || run.root !== root) throw new Error("Checkpoint identity mismatch.");
  await carryOut(run, automatic, disabled, live);
};

const carryOut = async (run: Run, automatic = false, disabled = false, live = false): Promise<void> => {
  let view: LiveView | undefined;
  try {
    await withRecovery(run.dir, automatic, disabled, async () => {
      view = live ? new LiveView(run.dir).start() : undefined;
      try { await executeRun(run, view); } finally { view?.close(false); }
    }, () => checkT3(root));
  } catch (error) {
    throw new Error(`\n${failed(run.title, errorText(error))}`);
  } finally {
    view?.summary();
  }
};

const executeRun = async (run: Run, view?: LiveView): Promise<void> => {
  const { dir, title } = run;
  const mode: Mode = run.mode ?? "council";
  const note = (line: string) => {
    appendFileSync(join(dir, "log.txt"), `${new Date().toTimeString().slice(0, 8)} ${line}\n`);
    view?.log(line);
  };
  const stage = (label: string) => { setDashboardStage(dir, label); view?.refresh(); };
  const warnings: string[] = [];
  stage("Checking inputs and model access");
  if (fingerprint(join(dir, "dossier")) !== run.contextId) throw new Error("Run dossier changed. Start a new run.");
  const dossier = join(dir, "dossier");
  if (run.dossierIdentity && JSON.stringify(run.dossierIdentity) !== JSON.stringify(dossierIdentity(dossier)))
    throw new Error("Run dossier or index changed. Start a new run.");
  assertCoverage(dossier);
  const policy=loadClaims(dossier);
  if(policy?.digest!==run.claimPolicy || run.coverageHash!==sha256(readFileSync(join(dir,"coverage.json"))))
    throw new Error("Coverage or assertion policy changed. Start a new run.");
  const assertions=(answer:string)=>{
    const report=checkClaims(policy,answer);
    if(report) writeAtomic(join(dir,"assertions.json"),JSON.stringify(report,null,2));
    return report?.checks??[];
  };
  await preflightProfiles([...run.seats, ...(run.arbiter ? [run.arbiter] : []), ...(run.fallbacks ?? [])], run.web);
  const stageDir = prepareIsolatedStage(dir);
  const task = readFileSync(join(dir, "dossier", "case.md"), "utf8");
  const isolatedRun: Run = { ...run, stageDir };
  const state = loadOrCreateState(dir, isolatedRun.seats);
  const tools = createCliTools({ root, run: isolatedRun, state, note });

  try {
    stage("Deliberation");
    const sandboxDir = resolveSandboxDir(root);
    if (mode === "tribunal") {
      const result = await holdTribunal(isolatedRun, tools);
      stage("Verifying result and exporting files");
      assertHarnessWalls({ root, runDir: dir, stageDir, contextId: run.contextId, expectedIdentity: run.dossierIdentity });
      const telemetry = compileRunTelemetry(isolatedRun, tools.telemetry!.snapshot(), result, "tribunal");
      if (result.absent.length) warnings.push("Review coverage changed: " + result.absent.map(a => a.seat + " — " + a.reason).join(" | "));
      result.telemetry = telemetry;
      const verifiedArtifacts = exportVerifiedArtifacts(dir, title, result.answer, task);
      verifiedArtifacts.checks.push(...assertions(result.answer), {
        kind: "harness_wall",
        target: sandboxDir,
        passed: true,
        detail: `Checked workspace (${sandboxDir}, 0555) and staged inputs for changes.`,
      });
      result.artifacts = exportRunTelemetryFiles(dir, telemetry, verifiedArtifacts);
      reconcileVerification(result);
      if (result.verification?.status === "pending_review") warnings.push("Human review required. " + result.verification.reasons?.join(" "));
      writeAtomic(join(dir, "result.json"), JSON.stringify(result, null, 2));
      writeAtomic(join(dir, "blackboard.md"), blackboardText(result));
      writeAtomic(join(dir, "result.md"), tribunalText(result));
      writeAtomic(join(dir, "answer.md"), `${result.answer.trim()}\n`);
      writeAtomic(join(dir, "result.html"), tribunalPage(result));
      stage("Sealing evidence");
      await completeArchive(dir);
      view?.close(false);
      for (const warning of warnings) console.warn(warning);
      console.log(
        `\n${deliver(
          title,
          dir,
          "tribunal",
          result.artifacts.files.map((f) => f.path.replace(/^deliverables\//, "")),
        )}`,
      );
    } else {
      const result = await hold(isolatedRun, tools);
      stage("Verifying result and exporting files");
      assertHarnessWalls({ root, runDir: dir, stageDir, contextId: run.contextId, expectedIdentity: run.dossierIdentity });
      const artifacts = exportVerifiedArtifacts(dir, title, result.answer, task);
      artifacts.checks.push(...assertions(result.answer), {
        kind: "harness_wall",
        target: sandboxDir,
        passed: true,
        detail: `Checked workspace (${sandboxDir}, 0555) and staged inputs for changes.`,
      });
      if(highStakes(run)) {
        result.winner=null;
        result.unsure.push("Consequential action requires independent evidence and human authorization.");
        warnings.push("Human review required. No action authorized.");
      }
      if (artifacts.checks.some(c => !c.passed)) {
        result.winner = null;
        result.tied = false;
        result.unsure.push("Failed deterministic checks. Human review required.");
        warnings.push("Failed deterministic checks. Human review required.");
      }
      const telemetry = compileRunTelemetry(isolatedRun, tools.telemetry!.snapshot(), result, "council");
      if (result.absent.length) warnings.push("Review coverage changed: " + result.absent.map(a => a.seat + " — " + a.reason).join(" | "));
      result.telemetry = telemetry;
      result.artifacts = exportRunTelemetryFiles(dir, telemetry, artifacts);
      writeAtomic(join(dir, "result.json"), JSON.stringify(result, null, 2));
      writeAtomic(join(dir, "result.md"), text(result));
      writeAtomic(join(dir, "answer.md"), `${result.answer.trim()}\n`);
      writeAtomic(join(dir, "result.html"), page(result));
      stage("Sealing evidence");
      await completeArchive(dir);
      view?.close(false);
      for (const warning of warnings) console.warn(warning);
      console.log(
        `\n${deliver(
          title,
          dir,
          "council",
          result.artifacts.files.map((f) => f.path.replace(/^deliverables\//, "")),
        )}`,
      );
    }
  } finally {
    cleanupIsolatedStage(stageDir);
  }
};

const SELF_AUDIT_MAPPINGS: { src: string; dest: string }[] = [
  { src: "bin", dest: "bin" },
  { src: "lib", dest: "lib" },
  { src: "test", dest: "test" },
  { src: "seats.json", dest: "seats.json" },
  { src: "package.json", dest: "package.json" },
  { src: "tsconfig.json", dest: "tsconfig.json" },
  { src: "AGENTS.md", dest: "AGENTS.md" },
  { src: "README.md", dest: "README.md" },
  { src: "RESEARCH.md", dest: "RESEARCH.md" },
  // Map out of hidden `.agents/` so `buildDossier()` includes SKILL.md without dot-folder filtering
  { src: ".agents/skills/council/SKILL.md", dest: "SKILL.md" },
];

/**
 * Prepare an immutable snapshot of Council's own codebase (strictly excluding private `cases/` and `node_modules/`)
 * and run a `self-improve` Adversarial Tribunal with web research enabled by default.
 */
const selfImprove = async ({
  seatsFile,
  noAutoResume,
  live,
  focus = "",
  web = true,
  failover = false,
  shard = false,
  dryRun = false,
  noRubric = false,
}: {
  noAutoResume?: boolean;
  live?: boolean;
  focus?: string;
  seatsFile?: string;
  web?: boolean;
  failover?: boolean;
  shard?: boolean;
  dryRun?: boolean;
  noRubric?: boolean;
}): Promise<void> => {
  const caseName = "self-improve";
  const config = JSON.parse(readFileSync(resolve(seatsFile ?? join(root,"seats.json")), "utf8")) as SeatsConfig;
  const count = new Set([...config.seats, ...(config.arbiter ? [config.arbiter] : [])].map(inferModelFamily)).size;
  const reviewers = Math.min(count - 1, config.seats.length);
  if (dryRun) {
    console.log(JSON.stringify({
      web, shard, failover, focus, reviewers, rotation:"strict",
      sources: SELF_AUDIT_MAPPINGS.filter(m=>existsSync(join(root,m.src))).map(m=>m.dest),
      nextCommand: "node bin/council.ts self-improve",
      note: "Repeat your options without --dry-run. No input files were changed.",
    }, null, 2));
    return;
  }
  mkdirSync(join(root,"cases"), {recursive:true});
  const caseDir = mkdtempSync(join(root,"cases",".audit-input-"));
  try {
  const sourcesDir = join(caseDir, "sources");
  mkdirSync(sourcesDir);

  const copied: string[] = [];
  for (const { src, dest } of SELF_AUDIT_MAPPINGS) {
    const absSrc = join(root, src);
    if (!existsSync(absSrc)) continue;
    const absDest = join(sourcesDir, dest);
    mkdirSync(dirname(absDest), { recursive: true });
    cpSync(absSrc, absDest, { recursive: true });
    copied.push(dest);
  }
  const hasSanitizedMetrics = stageSanitizedSelfImproveMetrics(root, sourcesDir);
  if (hasSanitizedMetrics) copied.push("metrics");

  const focusSection = focus.trim()
    ? `\n## Specific Focus Areas\n\n${focus.trim()}\n`
    : "";
  const metricsNote = hasSanitizedMetrics
    ? " Also inspect `metrics/` (strictly anonymized aggregate accuracy, role performance, rigor alert rates, and order/family-bias diagnostics from real runs) so your proposals target measured failure modes rather than abstract hype."
    : "";

  const caseMd = `# Council Self-Improvement & Protocol Evolution Audit

## Mode
tribunal

## Preset
self-improve

## Perspective
Owner and lead engineer of this T3 Code multi-provider Council system who wants maximum decision accuracy, anti-sycophancy rigor, reliability, and token/latency efficiency without bloat.

## Task

Audit this frozen snapshot of Council's own codebase (\`bin/\`, \`lib/\`, \`test/\`, \`seats.json\`, \`SKILL.md\`, \`README.md\`, \`RESEARCH.md\`${hasSanitizedMetrics ? ", `metrics/`" : ""}) and compare it against the latest multi-agent debate, consensus, and LLM orchestration research${web ? " (searching the web for cutting-edge techniques and failure-mode studies)" : ""}.${metricsNote}

Identify:
1. Real bugs, edge cases, anonymity/position-bias leaks, prompt-injection risks, or resume/failover flaws we missed.
2. High-ROI workflow or scoring upgrades from cutting-edge multi-agent research that genuinely improve output quality or cut wasted tokens/latency.
3. Unnecessary complexity, prompt bloat, or weak mechanisms in our current design that should be simplified or deleted.

**Mandatory Anti-Bloat Subtraction & Holdout Ratchet Rule:**
- Promote lessons to deterministic TypeScript checks or harness walls wherever possible instead of prompt paragraphs.
- For every proposed new phase, prompt rule, or schema field, state its expected token/latency cost, name obsolete complexity to delete or simplify, and specify how it will be falsified on a frozen ground-truth holdout via \`council compare\`.

Deliver a concrete, prioritized Evolution Blueprint with exact file-level patch specifications and test plans. Do NOT modify files directly — humans approve upgrades first.
${focusSection}
## What a good answer does

- Grounded: cites exact files/functions in the frozen codebase and verifiable research links
- High-ROI: proves every proposed upgrade improves accuracy, reliability, or cost/latency enough to justify its complexity
- Actionable: specifies exact file changes, schemas, and tests to add
- Anti-bloat: rejects hype or extra rounds that do not clearly beat simpler designs
`;

  writeFileSync(join(caseDir, "case.md"), caseMd);
  writeFileSync(join(caseDir,"risk.json"),JSON.stringify({authority:"recommend",recipient:"none",
    reversible:true,maxExposureMinor:0,currency:"USD",actions:[],language:"en",jurisdiction:"internal"}));
  await start(caseName, {
    noAutoResume,
    live,
    web,
    failover,
    quick: false,
    noRubric,
    shard,
    noVerify: false,
    pinRoles: false,
    assigns: [],
    mode: "tribunal",
    preset: "self-improve",
    schedule: { rotation: "strict", reviewers: String(reviewers) },
    seatsFile,
    inputDir:caseDir,
    roles: [],
    verifyStaged: copied,
  });
  } finally { rmSync(caseDir, {recursive:true,force:true}); }
};

const main = async (args = process.argv.slice(2), automatic = false): Promise<void> => {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h", default: false },
      web: { type: "boolean", default: false },
      "no-web": { type: "boolean", default: false },
      failover: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      quick: { type: "boolean", default: false },
      "no-rubric": { type: "boolean", default: false },
      shard: { type: "boolean", default: false },
      "no-verify": { type: "boolean", default: false },
      "pin-roles": { type: "boolean", default: false },
      resume: { type: "boolean", default: false },
      "no-auto-resume": { type: "boolean", default: false },
      live: { type: "boolean", default: false },
      "no-live": { type: "boolean", default: false },
      once: { type: "boolean", default: false },
      "require-all": { type: "boolean", default: false },
      run: { type: "string" },
      key: { type: "string" },
      review: { type: "string" },
      "second-review": { type:"string" },
      adjudication:{type:"string"},
      rubric:{type:"string"},
      checklist: { type: "string" },
      repeats: { type: "string" },
      "arm-order": { type: "string" },
      "cases-dir": { type: "string" },
      "keys-dir": { type: "string" },
      baseline: { type: "string" },
      study: {type:"string"},
      "keep-on-reject": { type: "boolean", default: false },
      "skip-unit-tests": { type: "boolean", default: false },
      rotation: { type: "string" },
      "rotation-index": { type: "string" },
      reviewers: { type: "string" },
      holdout: { type: "boolean", default: false },
      "judge-order": { type: "string" },
      routing: { type: "string" },
      difficulty: { type: "string" },
      risk: { type: "string" },
      responsibility: { type: "string" },
      mode: { type: "string" },
      preset: { type: "string" },
      perspective: { type: "string" },
      arbiter: { type: "string" },
      focus: { type: "string" },
      "seats-file": { type: "string" },
      methods: { type: "string" },
      solo: { type: "string" },
      contender: { type: "string" },
      "base-contender": { type: "string" },
      "cand-contender": { type: "string" },
      role: { type: "string", multiple: true, default: [] },
      assign: { type: "string", multiple: true, default: [] },
    },
  });
  const [command, name, secondPositional] = positionals;
  if (values.help || command === "help" || command === undefined) return showHelp();
  if (values.live && values["no-live"]) throw new Error("Choose --live or --no-live.");
  if (values.once && command !== "watch") throw new Error("--once applies to council watch.");
  const live = !automatic && !values["no-live"] && (!!values.live || terminalLive());
  if (["plan", "start", "resume", "retry-due", "benchmark", "calibrate", "self-improve", "doctor", "gateway-check",
      "verify-archive", "attest-archive", "usage", "watch", "grade", "grade-roles", "study-status", "compare", "stats", "router", "evolve-check"].includes(command))
    loadConnection(root);
  if (values["dry-run"] && (!["plan", "start", "self-improve", "benchmark"].includes(command) || values.resume)) {
    throw new Error("Use council plan <case> to preview model selection without launching provider threads.");
  }
  if (command === "gateway-connect") {
    console.log(JSON.stringify(await connectBroker(root), null, 2));
    return;
  }
  if (command === "notifications") {
    console.log(JSON.stringify(notifications(root), null, 2));
    return;
  }
  if (command === "scheduler") {
    const result = name === "test" ? requestProbe(root)
      : name === "stay-awake" || name === "allow-sleep" ? setPower(root, name === "stay-awake")
      : { ...scheduler(root, name), ...workerStatus(root) };
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === "retry-due") return retryDue(root, argv => main(argv, true));
  if (command === "retries") {
    console.log(JSON.stringify(retryList(root), null, 2));
    return;
  }
  if (command === "cancel-retry" && name) return cancelRetry(root, name, values.run);
  if (command === "seed-evals") {
    if (!values["keys-dir"]) {
      throw new Error("Use council seed-evals --keys-dir <external-dir-outside-repo> [--cases-dir <dir>].");
    }
    const casesDir = values["cases-dir"] ? resolve(values["cases-dir"]) : join(root, "cases");
    const seeded = await seedPilotEvals({ root, casesDir, keysDir: resolve(values["keys-dir"]) });
    console.log(JSON.stringify(seeded, null, 2));
    return;
  }
  if (command === "evolve-check") {
    if (!name || !values.baseline || !values["keys-dir"]) {
      throw new Error(
        "Use council evolve-check <candidate-worktree> --baseline <baseline-dir> --keys-dir <external-keys-dir> [--contender <id>] [--repeats <k>] [--keep-on-reject] [--skip-unit-tests].",
      );
    }
    const repeats = values.repeats !== undefined ? Number(values.repeats) : 1;
    if (!Number.isInteger(repeats) || repeats < 1) throw new Error("--repeats must be a positive integer (>= 1).");
    const report = await runPinnedWorktreeEvolutionCheck({
      root,
      candidateWorktree: name,
      baselinePath: values.baseline,
      keysDir: values["keys-dir"],
      seatsFile: values["seats-file"],
      contender: values.contender,
      baseContender: values["base-contender"],
      candContender: values["cand-contender"],
      repeats,
      skipUnitTests: values["skip-unit-tests"],
      note: (line) => console.error(`[evolve] ${line}`),
    });
    console.log(JSON.stringify(report, null, 2));
    if (report.verdict === "REJECT") process.exitCode = 1;
    return;
  }
  if (command==="gateway-check") {
    if(!brokerMode()) throw new Error("Set COUNCIL_GATEWAY to the absolute client.json path.");
    console.log(JSON.stringify(await health(process.env.COUNCIL_GATEWAY!),null,2));
    return;
  }
  if(command==="attest-archive" || command==="verify-archive"){
    if(!name)throw new Error("Specify a run or benchmark directory.");
    if(command==="attest-archive")await attestArchive(resolve(name));
    console.log(JSON.stringify({digest:verifyArchive(resolve(name))}));
    return;
  }
  if (command === "watch") {
    if (!name) throw new Error("Use council watch <case-or-run-directory> [--once].");
    await watchLive(selectLiveRun(root, name, values.run), !!values.once);
    return;
  }
  if(command==="usage") {
    if(!name) throw new Error("Use council usage <run-or-benchmark-directory>");
    console.log(JSON.stringify(readUsage(resolve(name)),null,2));
    return;
  }
  if (command==="study-status") {
    if(!name) throw new Error("Use council study-status <registration.json>");
    console.log(JSON.stringify(studyStatus(name,values["cases-dir"]?resolve(values["cases-dir"]):join(root,"cases")),null,2));
    return;
  }
  if (command === "register-study") {
    if(!name || !secondPositional) throw new Error("Use register-study <plan.json> <registration.json>");
    console.log(JSON.stringify(registerStudy(name,secondPositional),null,2));
    return;
  }
  if (values.study && command!=="compare") throw new Error("--study applies to compare. Set COUNCIL_STUDY before a registered benchmark.");
  if (command === "compare") {
    if (!name || !secondPositional) {
      throw new Error(
        "Use council compare <baseline-dir-or-root> <candidate-dir-or-root> [--contender <id> | --base-contender <id> --cand-contender <id>] [--repeats <k>].",
      );
    }
    const repeats = values.repeats !== undefined ? Number(values.repeats) : 1;
    if (!Number.isInteger(repeats) || repeats < 1) throw new Error("--repeats must be a positive integer (>= 1).");
    const comparison = compareExperimentSuites(name, secondPositional, {
      study: values.study,
      contender: values.contender,
      baseContender: values["base-contender"],
      candContender: values["cand-contender"],
      repeats,
    });
    console.log(JSON.stringify(comparison, null, 2));
    if (comparison.verdict === "REJECT") process.exitCode = 1;
    return;
  }
  if (values.contender || values["base-contender"] || values["cand-contender"] || values.repeats) {
    throw new Error("--contender, --base-contender, --cand-contender and --repeats apply only to council compare or council evolve-check.");
  }
  if (values.baseline || values["keep-on-reject"] || values["skip-unit-tests"]) {
    throw new Error("--baseline, --keep-on-reject and --skip-unit-tests apply only to council evolve-check.");
  }
  if (values["cases-dir"] || values["keys-dir"]) {
    throw new Error("--cases-dir and --keys-dir apply only to council seed-evals or council evolve-check.");
  }
  if (values["arm-order"] && command !== "benchmark") {
    throw new Error("--arm-order applies only to council benchmark.");
  }
  if (command === "grade" || command==="grade-roles") {
    if (!name || !values.run || [name, values.run].some(v => !v.trim() || v === "." || v === ".." || /[\\/]/.test(v)))
      throw new Error("Use council grade <case> --run <benchmark stamp> [--checklist <file> | --review <file> | --key <file>].");
    const dir = join(root, "cases", name, "benchmarks", values.run);
    if(command==="grade-roles"){
      console.log(JSON.stringify(gradeRoles(dir,values.review),null,2));
      return;
    }
    console.log(JSON.stringify(gradeTrial(dir, values.key, values.review, values.checklist,{
      second:values["second-review"],adjudication:values.adjudication,rubric:values.rubric
    }), null, 2));
    return;
  }
  if (values.key || values.review || values.checklist || values["second-review"] || values.adjudication || values.rubric) throw new Error("Only the offline grade command accepts keys, checklists or reviews.");
  if (values.run && command !== "resume" && !values.resume) throw new Error("--run selects a checkpoint for resume only.");
  if (values.resume && command !== "benchmark" && command !== "calibrate") throw new Error("Use council resume <case>.");
  const { routing, difficulty, risk, responsibility } = values;
  const schedule: ScheduleOptions = { rotation: values.rotation, rotationIndex: values["rotation-index"], reviewers: values.reviewers,
    holdout: values.holdout, judgeOrder: values["judge-order"], arbiterPinned: !!values.arbiter };
  if (Object.values(schedule).some(v => v !== undefined && v !== false) &&
      (!["start", "plan", "benchmark", "calibrate"].includes(command) || values.resume))
    throw new Error("Rotation applies only to a new run. Resume keeps the saved assignments.");
  const assessment = { routing, difficulty, risk, responsibility };
  if (command === "benchmark" && (difficulty || risk || responsibility)) assessment.routing ??= "auto";
  if (Object.values(assessment).some(v => v !== undefined) &&
      (!["start", "plan", "benchmark", "calibrate"].includes(command) || values.resume)) {
    throw new Error("Routing options apply only to plan, start or a new experiment. Resume uses the saved models.");
  }
  if (command === "router") return showRouter();
  if (command === "presets") return showPresets();
  if (command === "install-global") return installGlobal();
  if (command === "doctor") return runDoctor(values["seats-file"]);
  if (command === "stats" || command === "metrics") {
    const summary = aggregateWorkspaceStats(root);
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  if (name !== undefined && (command === "benchmark" || command === "calibrate")) {
    const calibration = command === "calibrate";
    if (calibration && (values.methods || values.solo || values["arm-order"])) {
      throw new Error("Use --mode council or --mode tribunal for calibration.");
    }
    let seatsConfig: SeatsConfig;
    if (!values.resume) {
      const seatsPath = values["seats-file"] ? resolve(values["seats-file"]) : join(root, "seats.json");
      if (!existsSync(seatsPath)) throw new Error(`Seats config not found: ${seatsPath}`);
      const rawConfig = JSON.parse(readFileSync(seatsPath, "utf8")) as SeatsConfig;
      seatsConfig = { ...rawConfig, arbiter: resolveArbiterOverride(values.arbiter, rawConfig) };
      if (!values["dry-run"] && !brokerMode()) await checkT3(root);
    }
    const parsedMethods = (values.methods ?? "solo,council,tribunal")
      .split(",")
      .map((m) => m.trim().toLowerCase())
      .filter(Boolean);
    for (const m of parsedMethods) {
      if (m !== "solo" && m !== "bo3" && m !== "independent" && m !== "council" && m !== "tribunal") {
        throw new Error(`Unknown benchmark method "${m}". Use comma-separated values from: solo,bo3,independent,council,tribunal.`);
      }
    }
    const armOrder = values["arm-order"] as "shuffled" | "fixed" | undefined;
    if (armOrder !== undefined && armOrder !== "shuffled" && armOrder !== "fixed") {
      throw new Error('Unknown --arm-order. Use "shuffled" or "fixed".');
    }
    const soloFilter = values.solo
      ? values.solo
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

    const preview = !!values["dry-run"];
    const benchDir = preview ? mkdtempSync(join(root, "cases", name, ".bench-plan-")) :
      experimentDirectory(root, name, calibration, values.resume, values.run);
    const execute = async (view?: LiveView) => {
      if (values.resume) {
        seatsConfig = JSON.parse(readFileSync(join(benchDir, "routing.json"), "utf8")).contenders;
      }
      return runBenchmarkSuite({
        root, benchDir,
        caseName: name, preview,
        seatsConfig,
        calibration,
        mode: values.mode,
        routing: assessment, schedule,
        methods: parsedMethods as BenchmarkMethod[],
        soloFilter,
        armOrder,
        preset: values.preset,
        perspective: values.perspective,
        roles: values.role,
        assigns: values.assign,
        pinRoles: values["pin-roles"],
        shard: values.shard,
        web: values.web,
        failover: values.failover,
        quick: values.quick,
        noRubric: values["no-rubric"],
        noVerify: values["no-verify"],
        resume: values.resume,
        note: (line) => view ? view.log(line) : console.log(`[bench] ${line}`),
      });
    };
    if (preview) {
      try {
        const response = await execute();
        if ("preview" in response) console.log(JSON.stringify(response.preview, null, 2));
      } finally {
        rmSync(benchDir, { recursive: true, force: true });
      }
      return;
    }
    let view: LiveView | undefined;
    const response = await withRecovery(benchDir, automatic, values["no-auto-resume"], async () => {
      view = live ? new LiveView(benchDir).start() : undefined;
      try { return await execute(view); } finally { view?.close(false); }
    }, () => checkT3(root)).finally(() => view?.summary());
    if ("preview" in response) throw new Error("Unexpected preview");
    const { result } = response;
    if (calibration) {
      console.log(`Calibration complete. ${benchDir}\nUse council router to inspect scores and shadow candidates.`);
      return;
    }
    console.log(
      `\nBenchmark "${result.title}" complete -> ${benchDir}\n` +
        `- Visual SVG Charts (publish with html_preview -> html_render): ${join(benchDir, "benchmark.html")}\n` +
        `- Excel Workbook: ${join(benchDir, "benchmark.xlsx")}\n` +
        `- Graph CSVs: ${join(benchDir, "csv", "contenders.csv")}, ${join(benchDir, "csv", "judgments.csv")}, ${join(benchDir, "csv", "pairwise.csv")}, ${join(benchDir, "csv", "steps.csv")}\n` +
        `- Panel preference: ${result.preferenceLeader ?? "no winner"} · Common outside judges: ${result.outsideJudgeIds.length} · Outside leader: ${result.outsideLeader ?? "unavailable or inconclusive"}`,
    );
    return;
  }
  if (command === "self-improve") {
    return selfImprove({
      seatsFile: values["seats-file"],
      noAutoResume: values["no-auto-resume"],
      live,
      focus: values.focus ?? "",
      web: !values["no-web"] && (!brokerMode() || values.web),
      failover: values.failover,
      shard: values.shard,
      dryRun: values["dry-run"],
      noRubric: values["no-rubric"],
    });
  }
  if (name !== undefined && (command === "start" || command === "plan")) {
    return start(name, {
      noAutoResume: values["no-auto-resume"],
      live,
      requireAll: values["require-all"],
      preview: command === "plan" || values["dry-run"],
      routing: assessment, schedule,
      web: values.web,
      failover: values.failover,
      quick: values.quick,
      noRubric: values["no-rubric"],
      shard: values.shard,
      noVerify: values["no-verify"],
      pinRoles: values["pin-roles"],
      arbiterOverride: values.arbiter,
      mode: values.mode,
      preset: values.preset,
      perspective: values.perspective,
      seatsFile: values["seats-file"],
      roles: values.role,
      assigns: values.assign,
    });
  }
  if (name !== undefined && command === "resume") return resume(name, values.run, automatic, values["no-auto-resume"], live);
  throw new Error(
    `Usage: node bin/council.ts start|plan <case> [--routing auto|fixed] [--difficulty low|medium|high] [--risk low|medium|high] [--responsibility low|medium|high] [--mode council|tribunal] [--preset <${Object.keys(PRESETS).join("|")}>] [--perspective "..."] [--role "Title::Lens::Mandate"] [--assign <seat>=<role>] [--pin-roles] [--arbiter <seatId>] [--seats-file <path>] [--shard] [--no-verify] [--web] [--failover] [--quick] [--no-rubric], or: router, calibrate <case> [--mode council|tribunal] [--resume], benchmark <case> [--methods solo,council,tribunal] [--solo <seatIds>] [--resume], stats, doctor, self-improve [--focus "..."] [--no-web] [--failover] [--shard], resume <case>, presets, install-global, help`,
  );
};

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
