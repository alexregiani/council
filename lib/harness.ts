// Physical harness walls & observable verification probes.
//
// 1. Neutral T3 execution sandbox outside the Council checkout (0o555 read-only directory, zero `cases/` or keys).
// 2. Read-only mode bits (a same-user process can change these) (0o444 files / 0o555 dirs) on staged `dossier/`, `papers/`, and `verify-<token>.mjs`.
// 3. Per-step opaque verification probe (`verify-<12hex>.mjs`) recording deterministic execution receipts outside `stageDir`.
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
  renameSync,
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

// Resolve missing components against the nearest real ancestor before any mutation.
export function sandboxPath(root: string) {
  const canonicalRoot = realpathSync(root);
  const raw = resolve(process.env.COUNCIL_SANDBOX_DIR?.trim() || (process.env.FAKE_T3
    ? join(tmpdir(), "council-sandbox-" + sha256(canonicalRoot).slice(0, 16))
    : join(homedir(), ".council", "sandbox")));
  let parent = raw;
  while (!lstatSync(parent, {throwIfNoEntry:false})) parent = dirname(parent);
  if (lstatSync(parent).isSymbolicLink() && parent === raw) throw new Error("Harness wall violation: linked sandbox.");
  const path = resolve(realpathSync(parent), relative(parent, raw));
  if (isSubpathOrSame(canonicalRoot,path) || isSubpathOrSame(path,canonicalRoot))
    throw new Error("Harness wall violation: T3 execution sandbox must lie completely outside the Council project.");
  return path;
}

export function inspectSandbox(path: string) {
  const dir = lstatSync(path);
  const file = join(path, "README.md");
  const st = dir.isDirectory() && lstatSync(file, {throwIfNoEntry:false});
  if (!st || !st.isFile() || st.nlink !== 1 || (dir.mode & 0o777) !== 0o555 ||
      (st.mode & 0o777) !== 0o444 || readdirSync(path).length !== 1 ||
      readFileSync(file,"utf8") !== SANDBOX_README)
    throw new Error("Harness wall violation: unrecognized or changed sandbox. Preserved for inspection: " + path);
  return path;
}

// Publish a complete immutable directory once. Readers never repair, unlock or purge it.
export function resolveSandboxDir(root: string) {
  const path = sandboxPath(root);
  if (!lstatSync(path, {throwIfNoEntry:false})) {
    mkdirSync(dirname(path), {recursive:true, mode:0o700});
    const temp = mkdtempSync(join(dirname(path), ".council-init-"));
    try {
      const notice = join(temp,"README.md");
      writeFileSync(notice, SANDBOX_README, {flag:"wx"});
      chmodSync(notice,0o444);
      chmodSync(temp,0o555);
      try { renameSync(temp,path); }
      catch (err) { if (!existsSync(path)) throw err; }
    } finally {
      if (existsSync(temp)) {
        unlockWritableTree(temp);
        rmSync(temp,{recursive:true});
      }
    }
  }
  return inspectSandbox(path);
}

const probeHashes = new Map<string,Map<string,string>>();
const paperHashes = new Map<string,Map<string,string>>();
const retained = new Set<string>();

function assertReadOnly(path: string) {
  const st = lstatSync(path);
  if (st.isSymbolicLink() || (st.mode & 0o222) || (!st.isDirectory() && !st.isFile()))
    throw new Error("Harness wall violation: staged input permissions changed: " + path);
  if (st.isDirectory()) for (const entry of readdirSync(path)) assertReadOnly(join(path,entry));
}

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
  if (!stageDir || retained.has(stageDir)) return;
  paperHashes.delete(stageDir);
  probeHashes.delete(stageDir);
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
    const hashes = paperHashes.get(stageDir) ?? new Map<string,string>();
    hashes.set(baseName,sha256(content));
    paperHashes.set(stageDir,hashes);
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
import { appendFileSync, existsSync, readFileSync } from "node:fs";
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

const env = { PATH: process.env.PATH, HOME: scratchDir, TMPDIR: scratchDir, COUNCIL_DOSSIER_DIR: dossierDir, COUNCIL_SCRATCH_DIR: scratchDir };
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
const codeSha256 = createHash("sha256").update(asFile ? readFileSync(asFile) : target).digest("hex");
appendFileSync(
  receiptFile,
  JSON.stringify({ atMs: Date.now(), codeSha256, outputSha256: createHash("sha256").update(out).digest("hex"), exitCode, outputChars: out.length }) + "\\n",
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
): { probePath: string; readReceipts: (archivePath?:string) => ProbeReceipts } => {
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
  const expected = probeHashes.get(stageDir) ?? new Map<string,string>();
  expected.set(probePath, sha256(readFileSync(probePath)));
  probeHashes.set(stageDir,expected);

  const readReceipts = (archivePath?:string): ProbeReceipts => {
    if (!existsSync(receiptFile)) return { executions: 0, failures: 0 };
    let executions = 0;
    let failures = 0;
    if (!lstatSync(receiptFile).isFile()) throw new Error("Invalid verification trace.");
    const raw = readFileSync(receiptFile, "utf8");
    if (archivePath) writeFileSync(archivePath,raw,{mode:0o600,flag:"wx"});
    for (const line of raw.split("\n")) {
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
  try {
  const checkDossier = (folder: string) => {
    if (fingerprint(folder) !== contextId) return false;
    if (expectedIdentity && JSON.stringify(dossierIdentity(folder)) !== JSON.stringify(expectedIdentity)) return false;
    return true;
  };
  if (!checkDossier(join(runDir, "dossier")) || (stageDir && !checkDossier(join(stageDir, "dossier")))) {
    throw new Error("The shared files changed while the council was working, so the AIs no longer had the same ones.");
  }
  if (stageDir && existsSync(stageDir)) {
    const probes=probeHashes.get(stageDir) ?? new Map<string,string>();
    for (const [file,digest] of probes) {
      if (!existsSync(file) || !lstatSync(file).isFile() || sha256(readFileSync(file))!==digest)
        throw new Error("Harness wall violation: verification tool changed.");
    }
    for (const entry of readdirSync(stageDir)) {
      if (entry !== "dossier" && entry !== "papers" && entry !== "scratch" && !probes.has(join(stageDir,entry))) {
        throw new Error(`Harness wall violation: unexpected entry "${entry}" written to staged root.`);
      }
    }
    const stagedPapersDir = join(stageDir, "papers");
    const canonicalPapersDir = join(runDir, "papers");
    assertReadOnly(join(stageDir,"dossier"));
    const expected = paperHashes.get(stageDir);
    if (!lstatSync(stagedPapersDir).isDirectory() || readdirSync(stagedPapersDir).length !== (expected?.size ?? 0))
      throw new Error("Harness wall violation: papers missing or injected.");
    {
      for (const file of readdirSync(stagedPapersDir)) {
        const canonical = join(canonicalPapersDir, file);
        if (!existsSync(canonical) || !lstatSync(join(stagedPapersDir,file)).isFile() || expected?.get(file) !== sha256(readFileSync(canonical)) || sha256(readFileSync(join(stagedPapersDir, file))) !== sha256(readFileSync(canonical))) {
          throw new Error(`Harness wall violation: staged paper "${file}" was altered or injected.`);
        }
      }
    }
  }
  if (stageDir) assertReadOnly(join(stageDir,"papers"));
  inspectSandbox(sandboxPath(root));
  } catch (error) {
    if (stageDir) retained.add(stageDir);
    throw error;
  }
};
