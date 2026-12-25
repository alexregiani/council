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
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { exportVerifiedArtifacts } from "../lib/artifacts.ts";
import { aggregateWorkspaceStats, type BenchmarkMethod, runBenchmarkSuite } from "../lib/benchmark.ts";
import { deliver, failed } from "../lib/briefs.ts";
import { hold } from "../lib/council.ts";
import { buildDossier, readCase } from "../lib/intake.ts";
import { parseAssignments, parseRoleSpec, PRESETS, type PresetGroup, resolvePresetId, resolveRoles } from "../lib/presets.ts";
import { blackboardText, page, text, tribunalPage, tribunalText } from "../lib/report.ts";
import { cleanupIsolatedStage, createCliTools, loadOrCreateState, prepareIsolatedStage, validateRoster, writeAtomic } from "../lib/runner.ts";
import { checkT3 } from "../lib/t3.ts";
import { compileRunTelemetry, exportRunTelemetryFiles, inferModelFamily } from "../lib/telemetry.ts";
import { holdTribunal } from "../lib/tribunal.ts";
import type { Mode, Run, Seat } from "../lib/types.ts";

const root = dirname(import.meta.dirname);

type SeatsConfig = {
  seats: Seat[];
  arbiter?: Seat;
  fallbacks?: Seat[];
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
  council (default)   Best answer wins: blind draft -> bias-corrected peer rating -> improve -> re-rate -> fix/confirm.
  tribunal            Orthogonal specialists -> blind discovery (up to 12 issues/seat) -> grounded cross-exam
                      -> selective rebuttal -> Proof-Over-Plurality Decoupled Arbiter -> Phase 5 verification & repair.

COMMANDS
  council start <case> [options]        Build locked dossier (.docx/.xlsx/.pdf/code/images) & run all rounds
  council resume <case>                 Continue an interrupted run without repeating completed steps
  council benchmark <case> [options]    Run Solo AIs vs. Classic Council vs. Tribunal + blind cross-family judges
                                        -> exports graph-ready CSVs, benchmark.xlsx, and SVG chart benchmark.html
  council stats                         Aggregate all historical runs & benchmarks into cases/_metrics/ (.csv + .xlsx)
  council doctor                        Verify Node >=22.18, T3 Code connection, seats.json diversity, and tools
  council self-improve [options]        Audit & evolve Council itself (snapshots code, excludes private cases, web on)
  council presets                       Print built-in presets and assignable role keys as JSON
  council install-global                Install $council / /council globally + ~/.local/bin/council CLI
  council help  (or --help / -h)        Show this cheat sheet

PRESETS & ASSIGNABLE ROLE KEYS  (--preset <id>  |  --assign <seatId>=<roleKey>)
${presetSections}

KEY OPTIONS
  --mode council|tribunal               Choose deliberation mode (default: council)
  --preset <id>                         Use any specialist role preset above (aliases like quote/sow/mvp/copy/tax work)
  --perspective "<text>"                Lock client/stakeholder perspective (e.g. "Supplier", "Series A Founder")
  --role "Title::Lens::Mandate"         Add custom specialist roles (repeatable)
  --assign <seatId>=<role>              Pin a specific AI to a role key, 1..N index, or custom spec (repeatable)
  --pin-roles                           Keep preset roles in seats.json order (1..N) instead of shuffling
  --arbiter <seatId>                    Choose which AI acts as the Decoupled Arbiter (tribunal mode)
  --seats-file <path>                   Use a custom roster JSON for this run without editing seats.json
  --shard                               Run Sharded Swarm Pre-Scan across sections/sheets/files on huge dossiers
  --failover                            Hot-swap failed/quota-limited primary seats or Arbiter from fallbacks
  --web / --no-web                      Enable web search (off by default on start; on by default on self-improve)
  --quick                               (Classic) Exit after Round 2 only when all 6 strict consensus floors pass
  --no-rubric / --no-verify             (Tribunal) Omit 4-axis rubric or skip Phase 5 post-synthesis verification
  --methods solo,council,tribunal       (Benchmark) Contenders to compare head-to-head (default: all three)
  --solo <seatId[,seatId]>              (Benchmark) Limit Solo baselines to specific seat IDs (default: all primary seats)
  --resume                              (Benchmark) Continue an unfinished benchmark run without repeating completed steps

EXPORTED OUTPUTS & HARD GRAPH TELEMETRY
  result.html / benchmark.html          Interactive T3 Code inline report + pure-SVG Pareto, Gantt & Win-Matrix charts
  answer.md / result.md / blackboard.md Final deliverable, executive summary, and full claim audit trail
  telemetry.json / deliverables/        Auto-exported Word (.docx), Excel (.xlsx), CSVs, unified .patch, PLUS
                                        telemetry.xlsx & telemetry-{steps,phases,seats}.csv on EVERY run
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
  council start msa --mode tribunal --preset lawyers --perspective "Supplier" --failover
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
      const families = [...new Set(cfg.seats.map(inferModelFamily))];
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

  const patched = raw.replaceAll("node bin/council.ts", `node "${join(root, "bin", "council.ts")}"`);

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
  const usedPanelOrFallbackIds = new Set([...config.seats, ...(config.fallbacks ?? [])].map((s) => s.id));
  return usedPanelOrFallbackIds.has(found.id)
    ? { ...found, id: `arbiter-${found.id}`, name: `${found.name} (Arbiter)` }
    : found;
};

const start = async (name: string, opts: StartOpts): Promise<void> => {
  const caseDir = join(root, "cases", name);
  const file = join(caseDir, "case.md");
  if (!existsSync(file)) throw new Error(`Write ${file} first. It holds the task.`);
  const parsed = readCase(readFileSync(file, "utf8"));
  const { title, criteria } = parsed;
  const seatsPath = opts.seatsFile ? resolve(opts.seatsFile) : join(root, "seats.json");
  if (!existsSync(seatsPath)) throw new Error(`Seats config not found: ${seatsPath}`);
  const rawConfig = JSON.parse(readFileSync(seatsPath, "utf8")) as SeatsConfig;
  const arbiter = resolveArbiterOverride(opts.arbiterOverride, rawConfig);
  const config: SeatsConfig = { ...rawConfig, arbiter };
  const { seats, fallbacks } = config;
  const rosterCheck = validateRoster(config);
  await checkT3(root);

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
  const stamp = `${local.slice(0, 10)}-${local.slice(11, 19).replaceAll(":", "")}`;
  const dir = join(caseDir, "runs", stamp);
  const { contextId, warnings } = await buildDossier(caseDir, join(dir, "dossier"));

  if (opts.verifyStaged && opts.verifyStaged.length > 0) {
    const indexMd = readFileSync(join(dir, "dossier", "INDEX.md"), "utf8");
    const missing = opts.verifyStaged.filter((rel) => !indexMd.includes(`files/${rel}`));
    if (missing.length > 0) {
      throw new Error(`Self-improve dossier is missing staged source(s) in INDEX.md: ${missing.join(", ")}`);
    }
  }

  // Create atomic controller state with private randomUUID seeds before assigning preset roles.
  const state = loadOrCreateState(dir, seats);
  const roles = resolveRoles(seats, {
    preset,
    customRoles,
    assignments,
    pinRoles,
    force: mode === "tribunal",
    roleSeed: state.roleSeed,
  });

  const run: Run = {
    id: `${name}/${stamp}`,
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
  writeAtomic(join(dir, "run.json"), JSON.stringify(run, null, 2));
  console.log(`"${title}" goes to ${seats.map((seat) => seat.name).join(", ")}.`);
  if (mode === "tribunal") {
    console.log(
      `Mode: adversarial tribunal (${preset ?? "custom"} roles, arbiter: ${arbiter?.name ?? seats[0].name}${shard ? ", sharded swarm pre-scan on" : ""}).`,
    );
  } else {
    console.log(`They score each other on: ${criteria.map((each) => each.name).join(", ")}.`);
  }
  for (const warning of [...rosterCheck.warnings, ...warnings]) console.log(`Note: ${warning}`);
  console.log(`How far it is: ${join(dir, "log.txt")}`);
  await carryOut(run);
};

const resume = async (name: string): Promise<void> => {
  const runs = join(root, "cases", name, "runs");
  const last = existsSync(runs)
    ? readdirSync(runs)
        .filter((each) => existsSync(join(runs, each, "run.json")))
        .sort()
        .at(-1)
    : undefined;
  if (last === undefined) throw new Error(`No council has been started on "${name}".`);
  if (existsSync(join(runs, last, "result.html"))) {
    throw new Error(`That council has finished. Its result is ${join(runs, last, "result.html")}.`);
  }
  const run = JSON.parse(readFileSync(join(runs, last, "run.json"), "utf8")) as Run;
  validateRoster({ seats: run.seats, arbiter: run.arbiter, fallbacks: run.fallbacks });
  await carryOut(run);
};

const carryOut = async (run: Run): Promise<void> => {
  const { dir, title } = run;
  const mode: Mode = run.mode ?? "council";
  const note = (line: string) => appendFileSync(join(dir, "log.txt"), `${new Date().toTimeString().slice(0, 8)} ${line}\n`);
  const stageDir = prepareIsolatedStage(dir);
  const isolatedRun: Run = { ...run, stageDir };
  const state = loadOrCreateState(dir, isolatedRun.seats);
  const tools = createCliTools({ root, run: isolatedRun, state, note });

  try {
    if (mode === "tribunal") {
      const result = await holdTribunal(isolatedRun, tools);
      const telemetry = compileRunTelemetry(isolatedRun, tools.telemetry!.snapshot(), result, "tribunal");
      result.telemetry = telemetry;
      result.artifacts = exportRunTelemetryFiles(
        dir,
        telemetry,
        exportVerifiedArtifacts(dir, title, result.answer),
      );
      writeAtomic(join(dir, "result.json"), JSON.stringify(result, null, 2));
      writeAtomic(join(dir, "blackboard.md"), blackboardText(result));
      writeAtomic(join(dir, "result.md"), tribunalText(result));
      writeAtomic(join(dir, "answer.md"), `${result.answer.trim()}\n`);
      writeAtomic(join(dir, "result.html"), tribunalPage(result));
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
      const telemetry = compileRunTelemetry(isolatedRun, tools.telemetry!.snapshot(), result, "council");
      result.telemetry = telemetry;
      result.artifacts = exportRunTelemetryFiles(
        dir,
        telemetry,
        exportVerifiedArtifacts(dir, title, result.answer),
      );
      writeAtomic(join(dir, "result.json"), JSON.stringify(result, null, 2));
      writeAtomic(join(dir, "result.md"), text(result));
      writeAtomic(join(dir, "answer.md"), `${result.answer.trim()}\n`);
      writeAtomic(join(dir, "result.html"), page(result));
      console.log(
        `\n${deliver(
          title,
          dir,
          "council",
          result.artifacts.files.map((f) => f.path.replace(/^deliverables\//, "")),
        )}`,
      );
    }
  } catch (error) {
    throw new Error(`\n${failed(title, (error as Error).message, `node bin/council.ts resume ${run.id.split("/")[0]}`)}`);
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
  // Map out of hidden `.agents/` so `buildDossier()` includes SKILL.md without dot-folder filtering
  { src: ".agents/skills/council/SKILL.md", dest: "SKILL.md" },
];

/**
 * Prepare an immutable snapshot of Council's own codebase (strictly excluding private `cases/` and `node_modules/`)
 * and run a `self-improve` Adversarial Tribunal with web research enabled by default.
 */
const selfImprove = async ({
  focus = "",
  web = true,
  failover = false,
  shard = false,
  dryRun = false,
  noRubric = false,
}: {
  focus?: string;
  web?: boolean;
  failover?: boolean;
  shard?: boolean;
  dryRun?: boolean;
  noRubric?: boolean;
}): Promise<void> => {
  const caseName = "self-improve";
  const caseDir = join(root, "cases", caseName);
  const sourcesDir = join(caseDir, "sources");
  if (existsSync(sourcesDir)) rmSync(sourcesDir, { recursive: true, force: true });
  mkdirSync(sourcesDir, { recursive: true });

  const copied: string[] = [];
  for (const { src, dest } of SELF_AUDIT_MAPPINGS) {
    const absSrc = join(root, src);
    if (!existsSync(absSrc)) continue;
    const absDest = join(sourcesDir, dest);
    mkdirSync(dirname(absDest), { recursive: true });
    cpSync(absSrc, absDest, { recursive: true });
    copied.push(dest);
  }

  const focusSection = focus.trim()
    ? `\n## Specific Focus Areas\n\n${focus.trim()}\n`
    : "";

  const caseMd = `# Council Self-Improvement & Protocol Evolution Audit

## Mode
tribunal

## Preset
self-improve

## Perspective
Owner and lead engineer of this T3 Code multi-provider Council system who wants maximum decision accuracy, anti-sycophancy rigor, reliability, and token/latency efficiency without bloat.

## Task

Audit this frozen snapshot of Council's own codebase (\`bin/\`, \`lib/\`, \`test/\`, \`seats.json\`, \`SKILL.md\`, \`README.md\`) and compare it against the latest multi-agent debate, consensus, and LLM orchestration research${web ? " (searching the web for cutting-edge techniques and failure-mode studies)" : ""}.

Identify:
1. Real bugs, edge cases, anonymity/position-bias leaks, prompt-injection risks, or resume/failover flaws we missed.
2. High-ROI workflow or scoring upgrades from cutting-edge multi-agent research that genuinely improve output quality or cut wasted tokens/latency.
3. Unnecessary complexity or weak mechanisms in our current design that should be simplified or cut.

Deliver a concrete, prioritized Evolution Blueprint with exact file-level patch specifications and test plans. Do NOT modify files directly — humans approve upgrades first.
${focusSection}
## What a good answer does

- Grounded: cites exact files/functions in the frozen codebase and verifiable research links
- High-ROI: proves every proposed upgrade improves accuracy, reliability, or cost/latency enough to justify its complexity
- Actionable: specifies exact file changes, schemas, and tests to add
- Anti-bloat: rejects hype or extra rounds that do not clearly beat simpler designs
`;

  writeFileSync(join(caseDir, "case.md"), caseMd);
  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          preparedCase: caseName,
          caseDir,
          copiedSources: copied,
          web,
          failover,
          shard,
          nextCommand: `node bin/council.ts start ${caseName} --mode tribunal --preset self-improve${web ? " --web" : ""}${failover ? " --failover" : ""}${shard ? " --shard" : ""}`,
        },
        null,
        2,
      ),
    );
    return;
  }

  await start(caseName, {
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
    roles: [],
    verifyStaged: copied,
  });
};

const main = async (): Promise<void> => {
  const { values, positionals } = parseArgs({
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
      mode: { type: "string" },
      preset: { type: "string" },
      perspective: { type: "string" },
      arbiter: { type: "string" },
      focus: { type: "string" },
      "seats-file": { type: "string" },
      methods: { type: "string" },
      solo: { type: "string" },
      role: { type: "string", multiple: true, default: [] },
      assign: { type: "string", multiple: true, default: [] },
    },
  });
  const [command, name] = positionals;
  if (values.help || command === "help" || command === undefined) return showHelp();
  if (command === "presets") return showPresets();
  if (command === "install-global") return installGlobal();
  if (command === "doctor") return runDoctor(values["seats-file"]);
  if (command === "stats" || command === "metrics") {
    const summary = aggregateWorkspaceStats(root);
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  if (name !== undefined && command === "benchmark") {
    const seatsPath = values["seats-file"] ? resolve(values["seats-file"]) : join(root, "seats.json");
    if (!existsSync(seatsPath)) throw new Error(`Seats config not found: ${seatsPath}`);
    const rawConfig = JSON.parse(readFileSync(seatsPath, "utf8")) as SeatsConfig;
    const arbiter = resolveArbiterOverride(values.arbiter, rawConfig);
    const seatsConfig: SeatsConfig = { ...rawConfig, arbiter };
    await checkT3(root);

    const parsedMethods = (values.methods ?? "solo,council,tribunal")
      .split(",")
      .map((m) => m.trim().toLowerCase())
      .filter(Boolean);
    for (const m of parsedMethods) {
      if (m !== "solo" && m !== "council" && m !== "tribunal") {
        throw new Error(`Unknown benchmark method "${m}". Use comma-separated values from: solo,council,tribunal.`);
      }
    }
    const soloFilter = values.solo
      ? values.solo
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

    const { benchDir, result } = await runBenchmarkSuite({
      root,
      caseName: name,
      seatsConfig,
      methods: parsedMethods as BenchmarkMethod[],
      soloFilter,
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
      note: (line) => console.log(`[bench] ${line}`),
    });
    console.log(
      `\nBenchmark "${result.title}" complete -> ${benchDir}\n` +
        `- Visual SVG Charts (publish with html_preview -> html_render): ${join(benchDir, "benchmark.html")}\n` +
        `- Excel Workbook (5 sheets): ${join(benchDir, "benchmark.xlsx")}\n` +
        `- Graph CSVs: ${join(benchDir, "csv", "contenders.csv")}, ${join(benchDir, "csv", "judgments.csv")}, ${join(benchDir, "csv", "pairwise.csv")}, ${join(benchDir, "csv", "steps.csv")}\n` +
        `- Top Contender: ${result.contenders[0]?.label} (Fair ${result.contenders[0]?.biasCorrectedScore.toFixed(1)}, Cross-Family ${result.contenders[0]?.crossFamilyScore.toFixed(1)}, Lift vs Best Solo ${result.contenders[0]?.liftOverBestSolo.toFixed(1)} pts)`,
    );
    return;
  }
  if (command === "self-improve") {
    return selfImprove({
      focus: values.focus ?? "",
      web: !values["no-web"],
      failover: values.failover,
      shard: values.shard,
      dryRun: values["dry-run"],
      noRubric: values["no-rubric"],
    });
  }
  if (name !== undefined && command === "start") {
    return start(name, {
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
  if (name !== undefined && command === "resume") return resume(name);
  throw new Error(
    `Usage: node bin/council.ts start <case> [--mode council|tribunal] [--preset <${Object.keys(PRESETS).join("|")}>] [--perspective "..."] [--role "Title::Lens::Mandate"] [--assign <seat>=<role>] [--pin-roles] [--arbiter <seatId>] [--seats-file <path>] [--shard] [--no-verify] [--web] [--failover] [--quick] [--no-rubric], or: benchmark <case> [--methods solo,council,tribunal] [--solo <seatIds>] [--resume], stats, doctor, self-improve [--focus "..."] [--no-web] [--failover] [--shard], resume <case>, presets, install-global, help`,
  );
};

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
