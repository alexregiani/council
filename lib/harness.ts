// Physical harness walls & observable verification probes.
//
// 1. Neutral T3 execution sandbox outside the Council checkout (0o555 read-only directory, zero `cases/` or keys).
// 2. OS kernel read-only locks (0o444 files / 0o555 dirs) on staged `dossier/`, `papers/`, and `verify-<token>.mjs`.
// 3. Per-step opaque verification probe (`verify-<12hex>.mjs`) recording deterministic execution receipts outside `stageDir`.
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { dossierIdentity, fingerprint, sha256 } from "./intake.ts";

const SANDBOX_README = "Isolated Council execution sandbox. Work strictly from the staged dossier path in your prompt.\n";

const stageTraceDirs = new Map<string, string>();

const isSubpathOrSame = (parentDir: string, candidateDir: string): boolean => {
  const rel = relative(parentDir, candidateDir);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel));
};

/** Recursively unlock a directory tree so the harness can update or remove it (never following symlinks). */
export const unlockWritableTree = (targetPath: string): void => {
  try {
    const st = lstatSync(targetPath);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      chmodSync(targetPath, 0o700);
      for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
        unlockWritableTree(join(targetPath, entry.name));
      }
    } else {
      chmodSync(targetPath, 0o600);
    }
  } catch {
    // best effort on teardown
  }
};

/** Recursively lock a directory tree read-only at the OS level (0o555 dirs, 0o444 files, 0o555 .mjs scripts; skips symlinks). */
export const lockReadOnlyTree = (targetPath: string): void => {
  if (!existsSync(targetPath)) return;
  const st = lstatSync(targetPath);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
      lockReadOnlyTree(join(targetPath, entry.name));
    }
    chmodSync(targetPath, 0o555);
  } else {
    chmodSync(targetPath, targetPath.endsWith(".mjs") ? 0o555 : 0o444);
  }
};

/**
 * Materialize and lock an isolated neutral T3 workspace completely outside `root`.
 * Child threads launch here instead of `root`, physically hiding `cases/`, sibling contenders, and answer keys,
 * and `0o555` prevents seats from dropping files in `cwd`.
 */
export const resolveSandboxDir = (root: string): string => {
  const canonicalRoot = existsSync(root) ? realpathSync(root) : resolve(root);
  const configured = process.env.COUNCIL_SANDBOX_DIR?.trim();
  const rawSandbox = configured
    ? resolve(configured)
    : process.env.FAKE_T3
      ? join(tmpdir(), `council-sandbox-${sha256(canonicalRoot).slice(0, 16)}`)
      : join(homedir(), ".council", "sandbox");

  mkdirSync(dirname(rawSandbox), { recursive: true });
  if (existsSync(rawSandbox)) unlockWritableTree(rawSandbox);
  mkdirSync(rawSandbox, { recursive: true });
  const sandboxDir = realpathSync(rawSandbox);

  if (isSubpathOrSame(canonicalRoot, sandboxDir) || isSubpathOrSame(sandboxDir, canonicalRoot)) {
    throw new Error(
      `Harness wall violation: T3 execution sandbox (${sandboxDir}) must lie completely outside the Council project (${canonicalRoot}).`,
    );
  }

  // Purge any unexpected entries and leave only a read-only README notice before locking 0o555.
  for (const entry of readdirSync(sandboxDir)) {
    if (entry !== "README.md") {
      rmSync(join(sandboxDir, entry), { recursive: true, force: true });
    }
  }
  const readmePath = join(sandboxDir, "README.md");
  writeFileSync(readmePath, SANDBOX_README, { mode: 0o444 });
  chmodSync(readmePath, 0o444);
  chmodSync(sandboxDir, 0o555);
  return sandboxDir;
};

/** Initialize OS read-only walls and an external trace store for an isolated stage directory. */
export const initStageHarness = (stageDir: string): void => {
  mkdirSync(join(stageDir, "papers"), { recursive: true });
  mkdirSync(join(stageDir, "scratch"), { recursive: true, mode: 0o700 });
  chmodSync(join(stageDir, "scratch"), 0o700);
  lockReadOnlyTree(join(stageDir, "dossier"));
  chmodSync(join(stageDir, "papers"), 0o555);
  if (!stageTraceDirs.has(stageDir)) {
    const traceDir = mkdtempSync(join(tmpdir(), "council-trace-"));
    chmodSync(traceDir, 0o700);
    stageTraceDirs.set(stageDir, traceDir);
  }
};

export const cleanupStageHarness = (stageDir?: string): void => {
  if (!stageDir) return;
  const traceDir = stageTraceDirs.get(stageDir);
  if (traceDir) {
    stageTraceDirs.delete(stageDir);
    unlockWritableTree(traceDir);
    rmSync(traceDir, { recursive: true, force: true });
  }
  if (existsSync(stageDir)) {
    unlockWritableTree(stageDir);
    rmSync(stageDir, { recursive: true, force: true });
  }
};

/** Write a staged paper atomically while keeping `stageDir/papers` and all `.md` papers locked read-only (0o555 / 0o444). */
export const writeReadOnlyStagedPaper = (
  stageDir: string,
  baseName: string,
  content: string,
  writeAtomic: (filePath: string, text: string) => void,
): string => {
  const papersDir = join(stageDir, "papers");
  chmodSync(papersDir, 0o700);
  const stagedFile = join(papersDir, baseName);
  if (existsSync(stagedFile)) chmodSync(stagedFile, 0o600);
  try {
    writeAtomic(stagedFile, content);
    chmodSync(stagedFile, 0o444);
  } finally {
    chmodSync(papersDir, 0o555);
  }
  return stagedFile;
};

/** Deterministic opaque token per `(aliasSeed, step)` — collision-free under `Promise.all`, stable across `--resume`, zero seat ID leak. */
export const probeTokenFor = (aliasSeed: string, step: string): string =>
  sha256(JSON.stringify(["verify-probe-v1", aliasSeed, step])).slice(0, 12);

export const probePathFor = (stageDir: string, aliasSeed: string, step: string): string =>
  join(stageDir, `verify-${probeTokenFor(aliasSeed, step)}.mjs`);

export const withVerificationProbeBrief = (brief: string, stageDir: string, probePath: string): string =>
  `${brief}\n\n# Observable Verification Probe & Harness Walls\n\n- Staged \`dossier/\` and \`papers/\` are mounted **read-only**; write temporary files only inside \`${join(stageDir, "scratch")}\`.\n- Run calculations, table reconciliations, or code checks via \`node "${probePath}" "<js expression, statements, or script path>"\` (executes with \`cwd\` at \`${join(stageDir, "dossier")}\` and records an observable execution trace). Never claim you ran a script or verified totals without executing it.`;

const buildProbeScript = (dossierDir: string, scratchDir: string, receiptFile: string): string => `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const dossierDir = ${JSON.stringify(dossierDir)};
const scratchDir = ${JSON.stringify(scratchDir)};
const receiptFile = ${JSON.stringify(receiptFile)};

const args = process.argv.slice(2);
if (args[0] === "-e" || args[0] === "--eval") args.shift();
const target = args.join(" ").trim();
if (!target) {
  console.error("Usage: node verify-<token>.mjs \\"<js expression, statements, or script.mjs>\\"");
  process.exit(2);
}

const env = { ...process.env, COUNCIL_DOSSIER_DIR: dossierDir, COUNCIL_SCRATCH_DIR: scratchDir };
const asFile = args.length === 1 && /\\.(?:m?js|cjs|ts)$/i.test(args[0])
  ? [resolve(dossierDir, args[0]), resolve(scratchDir, args[0]), resolve(args[0])].find((p) => existsSync(p))
  : undefined;

let res;
if (asFile) {
  res = spawnSync(process.execPath, [asFile], { cwd: dossierDir, env, encoding: "utf8", timeout: 30_000 });
} else {
  let exprOk = false;
  try {
    // Test whether target parses as a single JS expression so \`"100.25 + 9.75"\` prints automatically.
    new Function("fs", "path", \`return (\${target});\`);
    exprOk = true;
  } catch {
    exprOk = false;
  }
  const wrapped = exprOk
    ? \`import * as fs from "node:fs"; import * as path from "node:path"; const __v = await (async () => (\${target}))(); if (__v !== undefined) console.log(__v);\`
    : \`import * as fs from "node:fs"; import * as path from "node:path";\\n\${target}\`;
  res = spawnSync(process.execPath, ["--input-type=module", "-e", wrapped], {
    cwd: dossierDir,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
}

const out = (res.stdout ?? "") + (res.stderr ?? "");
const exitCode = typeof res.status === "number" ? res.status : 1;
const codeSha256 = createHash("sha256").update(target).digest("hex");
appendFileSync(
  receiptFile,
  JSON.stringify({ atMs: Date.now(), codeSha256, exitCode, outputChars: out.length }) + "\\n",
);

if (res.stdout) process.stdout.write(res.stdout);
if (res.stderr) process.stderr.write(res.stderr);
process.exit(exitCode);
`;

export type ProbeReceipts = { executions: number; failures: number };

/** Materialize a read+execute-only (`0o555`) per-step verification probe in `stageDir` backed by external `traceDir`. */
export const materializeVerificationProbe = (
  stageDir: string,
  aliasSeed: string,
  step: string,
): { probePath: string; readReceipts: () => ProbeReceipts } => {
  let traceDir = stageTraceDirs.get(stageDir);
  if (!traceDir || !existsSync(traceDir)) {
    traceDir = mkdtempSync(join(tmpdir(), "council-trace-"));
    chmodSync(traceDir, 0o700);
    stageTraceDirs.set(stageDir, traceDir);
  }
  const token = probeTokenFor(aliasSeed, step);
  const probePath = join(stageDir, `verify-${token}.mjs`);
  const receiptFile = join(traceDir, `${token}.jsonl`);
  if (existsSync(probePath)) chmodSync(probePath, 0o700);
  writeFileSync(
    probePath,
    buildProbeScript(join(stageDir, "dossier"), join(stageDir, "scratch"), receiptFile),
    { mode: 0o555 },
  );
  chmodSync(probePath, 0o555);

  const readReceipts = (): ProbeReceipts => {
    if (!existsSync(receiptFile)) return { executions: 0, failures: 0 };
    let executions = 0;
    let failures = 0;
    for (const line of readFileSync(receiptFile, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line) as { exitCode?: number };
        if (rec.exitCode === 0) executions++;
        else failures++;
      } catch {
        failures++;
      }
    }
    return { executions, failures };
  };

  return { probePath, readReceipts };
};

/**
 * Verify all physical harness walls held before/after a dispatch:
 *  - Canonical and staged `dossier/` match exact SHA-256 identity & fingerprint.
 *  - Staged `papers/` contains no unexpected files and matches canonical `runDir/papers` byte-for-byte.
 *  - `stageDir` root contains only `dossier`, `papers`, `scratch`, and `verify-*.mjs`.
 *  - `sandboxDir` remains read-only (`0o555`) with only `README.md`.
 */
export const assertHarnessWalls = ({
  root,
  runDir,
  stageDir,
  contextId,
  expectedIdentity,
}: {
  root: string;
  runDir: string;
  stageDir?: string;
  contextId: string;
  expectedIdentity?: { contentSha256: string; indexSha256: string };
}): void => {
  const checkDossier = (folder: string) => {
    if (fingerprint(folder) !== contextId) return false;
    if (expectedIdentity && JSON.stringify(dossierIdentity(folder)) !== JSON.stringify(expectedIdentity)) return false;
    return true;
  };
  if (!checkDossier(join(runDir, "dossier")) || (stageDir && !checkDossier(join(stageDir, "dossier")))) {
    throw new Error("The shared files changed while the council was working, so the AIs no longer had the same ones.");
  }
  if (stageDir && existsSync(stageDir)) {
    for (const entry of readdirSync(stageDir)) {
      if (entry !== "dossier" && entry !== "papers" && entry !== "scratch" && !/^verify-[a-f0-9]{12}\.mjs$/.test(entry)) {
        throw new Error(`Harness wall violation: unexpected entry "${entry}" written to staged root.`);
      }
    }
    const stagedPapersDir = join(stageDir, "papers");
    const canonicalPapersDir = join(runDir, "papers");
    if (existsSync(stagedPapersDir)) {
      for (const file of readdirSync(stagedPapersDir)) {
        const canonical = join(canonicalPapersDir, file);
        if (!existsSync(canonical) || sha256(readFileSync(join(stagedPapersDir, file))) !== sha256(readFileSync(canonical))) {
          throw new Error(`Harness wall violation: staged paper "${file}" was altered or injected.`);
        }
      }
    }
  }
  const sandboxDir = resolveSandboxDir(root);
  const entries = readdirSync(sandboxDir);
  if (entries.length !== 1 || entries[0] !== "README.md" || (statSync(sandboxDir).mode & 0o222) !== 0) {
    throw new Error(`Harness wall violation: isolated T3 sandbox (${sandboxDir}) was modified or unlocked.`);
  }
  // Ensure process uuid import stays warm and available for unique probe traces if needed.
  void randomUUID;
};
