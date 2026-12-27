// Builds what all AIs share: the task, and the user's files. It is built once, fingerprinted
// and locked, so nobody works from anything else.
import { createHash } from "node:crypto";
import { lstatSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { journalPolicy } from "./journal.ts";
import { extract } from "./extract.ts";
import { parseAssignments, parseRoleSpec } from "./presets.ts";
import { compileFile, type CompiledFile } from "./text.ts";
import type { Criterion, Mode, RoleSpec } from "./types.ts";

const RIGHT: Criterion = {
  id: "right",
  name: "Right",
  meaning: "nothing in it is wrong: the facts, the reasoning and the sums hold up, and it does what was asked",
};
const USUAL = [
  "Useful: the user could act on it today",
  "Complete: it covers what matters and leaves out what does not",
  "Clear: the reader gets it the first time",
];
const HEADING = /^##\s+What a good answer does\s*$/im;

const sectionOf = (markdown: string, heading: RegExp): string =>
  (markdown.split(heading)[1]?.split(/^##\s/m)[0] ?? "").trim();

const boolOf = (raw: string): boolean | undefined => {
  const v = raw.split(/\s+/)[0]?.toLowerCase();
  if (v === "true" || v === "yes" || v === "on") return true;
  if (v === "false" || v === "no" || v === "off") return false;
  return undefined;
};

export type ParsedCase = {
  title: string;
  criteria: Criterion[];
  mode?: Mode;
  preset?: string;
  perspective?: string;
  customRoles: RoleSpec[];
  assignments: Record<string, string>;
  pinRoles?: boolean;
  shard?: boolean;
};

/** The title, scoring criteria, and optional mode/preset/perspective/roles/assignments/shard from case.md. */
export const readCase = (markdown: string): ParsedCase => {
  const title = /^#\s+(.+)$/m.exec(markdown)?.[1].trim();
  if (title === undefined) throw new Error("case.md needs a title on its first line, such as: # Pricing for the new plan");
  const section = markdown.split(HEADING)[1]?.split(/^##\s/m)[0] ?? "";
  const listed = [...section.matchAll(/^[-*]\s+(.+)$/gm)].map((line) => line[1].trim());
  if (listed.length > 6) throw new Error("Six things a good answer does is the most the AIs can weigh well. Cut the list.");
  const own = (listed.length > 0 ? listed : USUAL).map((line, at) => {
    const [name, ...meaning] = line.split(":");
    return { id: `c${at + 1}`, name: name.trim(), meaning: meaning.join(":").trim() };
  });

  const rawMode = sectionOf(markdown, /^##\s+Mode\s*$/im).split(/\s+/)[0]?.toLowerCase();
  const mode: Mode | undefined = rawMode === "tribunal" || rawMode === "council" ? rawMode : undefined;

  const rawPreset = sectionOf(markdown, /^##\s+Preset\s*$/im).split(/\s+/)[0]?.toLowerCase();
  const preset = rawPreset || undefined;

  const perspective = sectionOf(markdown, /^##\s+Perspective\s*$/im) || undefined;

  const rolesSection = sectionOf(markdown, /^##\s+Roles\s*$/im);
  const customRoles = [...rolesSection.matchAll(/^[-*]\s+(.+)$/gm)].map((m, i) => parseRoleSpec(m[1].trim(), i));

  const assignSection = sectionOf(markdown, /^##\s+Assignments\s*$/im);
  const assignLines = [...assignSection.matchAll(/^[-*]\s+(.+)$/gm)].map((m) => m[1].trim());
  const assignments = assignLines.length > 0 ? parseAssignments(assignLines) : {};

  const pinRoles = boolOf(sectionOf(markdown, /^##\s+Pin\s+Roles\s*$/im));
  const shard = boolOf(sectionOf(markdown, /^##\s+Shard\s*$/im));

  return { title, criteria: [RIGHT, ...own], mode, preset, perspective, customRoles, assignments, pinRoles, shard };
};

/** Every file in a folder, by its path from there. Hidden files stay out. */
export const dossierFilesIn = (folder: string): string[] =>
  !existsSync(folder)
    ? []
    : readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
        .filter((path) => !path.split("/").some((part) => part.startsWith(".") || part === "node_modules"))
        .sort();

/** Detect hidden dot-entries in `sources/` (other than `.DS_Store`) so skipped files are warned loudly. */
const skippedHiddenIn = (folder: string): string[] => {
  if (!existsSync(folder)) return [];
  const skipped: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".DS_Store" && entry.isFile()) continue;
      const rel = relative(folder, join(dir, entry.name));
      if (entry.name.startsWith(".") || entry.name === "node_modules" || (!entry.isFile() && !entry.isDirectory())) {
        skipped.push(rel);
      } else if (entry.isDirectory()) {
        walk(join(dir, entry.name));
      }
    }
  };
  walk(folder);
  return skipped.sort();
};

/** Changes when any file does. INDEX.md is left out, since it states the result. */
export const fingerprint = (folder: string): string => {
  const hash = createHash("sha256");
  for (const path of dossierFilesIn(folder).filter((name) => name !== "INDEX.md")) {
    hash.update(path).update("\0").update(readFileSync(join(folder, path)));
  }
  return hash.digest("hex").slice(0, 8);
};

/** Compile each readable text file in a built dossier separately for single-file quote verification. */
export const compileDossierFiles = (folder: string): CompiledFile[] => {
  const compiled: CompiledFile[] = [];
  for (const rel of dossierFilesIn(folder)) {
    if (rel === "INDEX.md" || rel.startsWith("originals/")) continue;
    try {
      compiled.push(compileFile(rel, readFileSync(join(folder, rel), "utf8")));
    } catch {
      // skip non-text
    }
  }
  return compiled;
};

/** Legacy joined corpus helper retained for callers expecting a single string. */
export const readDossierCorpus = (folder: string): string =>
  compileDossierFiles(folder)
    .map((f) => f.normalized)
    .join("\n\n");

export const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

export function dossierIdentity(folder: string) {
  const names = readdirSync(folder, { recursive: true, withFileTypes: true });
  if (names.some(f => !f.isFile() && !f.isDirectory())) throw new Error("Unexpected link in dossier.");
  const paths = names.filter(f => f.isFile()).map(f => relative(folder, join(f.parentPath, f.name))).sort();
  const files = paths.filter(p => p !== "INDEX.md").map(p => [p, sha256(readFileSync(join(folder, p)))]);
  return { contentSha256: sha256(JSON.stringify(files)), indexSha256: sha256(readFileSync(join(folder, "INDEX.md"))) };
}

export function assertCoverage(folder: string) {
  const manifest = JSON.parse(readFileSync(join(dirname(folder), "coverage.json"), "utf8"));
  const identity = dossierIdentity(folder);
  if (manifest.contentSha256 !== identity.contentSha256 || manifest.indexSha256 !== identity.indexSha256)
    throw new Error("Dossier or index changed. Start a new run.");
  if (manifest.warnings.length) throw new Error("Input coverage incomplete. Resolve before dispatch. " + manifest.warnings.join(" | "));
  return identity;
}

export const buildDossier = async (caseDir: string, folder: string) => {
  const sources = join(caseDir, "sources");
  if (lstatSync(join(caseDir,"case.md")).isSymbolicLink() || lstatSync(sources,{throwIfNoEntry:false})?.isSymbolicLink())
    throw new Error("Input coverage incomplete. Linked briefs and source folders require explicit, regular copies.");
  const brief = readFileSync(join(caseDir, "case.md"), "utf8");
  const { title, criteria } = readCase(brief);
  journalPolicy(brief);
  const skippedHidden = skippedHiddenIn(sources);
  // Read first: a file that can't be read should not leave half a dossier behind.
  const reads = await Promise.all(dossierFilesIn(sources).map(async (path) => ({ path, ...(await extract(join(sources, path))) })));

  // The AIs only read. This keeps a slip by one of them from changing what the others see.
  const lock = (path: string) => chmodSync(path, 0o444);
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
    lock(join(folder, path));
  };
  const copy = (path: string, to: string) => {
    mkdirSync(dirname(join(folder, to)), { recursive: true });
    copyFileSync(join(sources, path), join(folder, to));
    lock(join(folder, to));
  };
  const destinations = new Set<string>();
  for (const entry of reads) {
    if (entry.text === null) continue;
    const name = (entry.path + (entry.plain ? "" : ".md")).normalize("NFC").toLowerCase();
    if (destinations.has(name)) throw new Error("Overlapping extraction paths. Rename the source: " + name);
    destinations.add(name);
  }
  write("case.md", brief);
  const list = ["- case.md: the task"];
  const risk = join(caseDir,"risk.json");
  if (lstatSync(risk,{throwIfNoEntry:false})) {
    if(!lstatSync(risk).isFile()) throw new Error("risk.json must be an ordinary file");
    write("risk.json",readFileSync(risk,"utf8"));
    list.push("- risk.json: declared exposure (advisory only, no external actions authorized)");
  }
  for (const { path, text, plain, warnings } of reads) {
    if (text === null) warnings.push(`${path}: image has no verified transcription.`);
    if (text !== null && !text.trim()) warnings.push(`${path}: no readable text.`);
    if (plain) {
      copy(path, `files/${path}`);
      list.push(`- files/${path}`);
    } else {
      copy(path, `originals/${path}`);
      if (text === null) list.push(`- originals/${path}: an image, open it directly`);
      else {
        write(`files/${path}.md`, text);
        list.push(`- files/${path}.md: extracted text of originals/${path}${warnings.length ? " (incomplete or unverified)" : ""}`);
      }
    }
  }

  const warnings = [
    ...skippedHidden.map(rel => `Skipped hidden path or unsupported entry in sources/: ${rel}. Supply an ordinary visible file.`),
    ...reads.flatMap(r => r.warnings),
  ];
  const contextId = fingerprint(folder);
  write(
    "INDEX.md",
    `# ${title}

Context ID: ${contextId}

Read these in full:

${list.join("\n")}${warnings.length ? "\n\nCoverage warnings\n" + warnings.join("\n") : ""}

An answer is scored on these:

${criteria.map(({ name, meaning }) => `- ${name}${meaning === "" ? "" : `: ${meaning}`}`).join("\n")}
`,
  );

  const coverage = { ...dossierIdentity(folder), warnings,
    attachments: reads.map(({ path, text, plain, warnings, pages, sheets }) => ({
      path, plain, textChars: text?.length ?? null, warnings, pages, sheets,
    })) };
  writeFileSync(join(dirname(folder), "coverage.json"), JSON.stringify(coverage, null, 2));
  return { contextId, ...coverage };
};
