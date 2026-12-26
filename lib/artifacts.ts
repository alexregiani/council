// Domain-Native Deliverable Exporter & Deterministic Verifier
//
// Turns `answer.md` into ready-to-use office, financial, and engineering files inside `<runDir>/deliverables/`
// while running deterministic post-checks:
//  - Tables -> Excel multi-sheet workbook (`tables.xlsx`) + UTF-8 `.csv` files
//  - Accounting Journal Entries (Debit / Credit columns) -> dollar-exact `∑ Debits === ∑ Credits` check
//  - Unified diffs (`diff` / `patch` code blocks) -> `changes.patch` + hunk header validation
//  - Fenced JSON / JS / TS code blocks -> deterministic syntax verification (`JSON.parse`, `node --check`)
//  - Clean Word Document (`deliverable.docx`) via macOS `textutil` when available
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Marked } from "marked";
import * as XLSX from "xlsx";
import { toCsv } from "./telemetry.ts";
import { writeAtomic } from "./runner.ts";
import type { ArtifactCheck, ExportedArtifacts } from "./types.ts";

import { journalPolicy, verifyJournalBalance, type ParsedTable } from "./journal.ts";
export { parseAccountingAmount, verifyJournalBalance, type JournalFormat } from "./journal.ts";

const slugify = (text: string, fallback: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28) || fallback;

const stripInlineMd = (cell: string): string =>
  cell
    .replace(/\\\|/g, "|")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();

const splitTableRow = (line: string): string[] => {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === "\\" && trimmed[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (trimmed[i] === "|") {
      cells.push(stripInlineMd(cur));
      cur = "";
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(stripInlineMd(cur));
  return cells;
};

const isSeparatorRow = (cells: string[]): boolean =>
  cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));

/** Extract all GFM Markdown tables along with their nearest preceding heading. */
export const extractMarkdownTables = (markdown: string): ParsedTable[] => {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const tables: ParsedTable[] = [];
  let lastHeading = "Table";
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    const h = /^#{1,4}\s+(.+)$/.exec(line.trim());
    if (h) {
      lastHeading = stripInlineMd(h[1]);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && lines[i + 1].includes("|")) {
      const headers = splitTableRow(line);
      const sep = splitTableRow(lines[i + 1]);
      if (headers.length >= 2 && sep.length === headers.length && isSeparatorRow(sep)) {
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
          const cells = splitTableRow(lines[i]);
          rows.push(cells);
          i++;
        }
        i--;
        if (rows.length > 0) {
          const idx = tables.length + 1;
          tables.push({
            heading: lastHeading,
            slug: `table-${idx}-${slugify(lastHeading, `t${idx}`)}`,
            headers,
            rows,
          });
        }
      }
    }
  }
  return tables;
};

const safeHtmlRenderer = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }) =>
      text.replace(/[&<>"']/g, (m) => `&#${m.charCodeAt(0)};`),
  },
});

export const exportVerifiedArtifacts = (
  runDir: string,
  title: string,
  answerMarkdown: string,
  task = "",
): ExportedArtifacts => {
  const journal = journalPolicy(task);
  const outDir = join(runDir, "deliverables");
  mkdirSync(outDir, { recursive: true });

  const files: ExportedArtifacts["files"] = [];
  const checks: ArtifactCheck[] = [];

  // 1. Tables -> CSVs + Multi-Sheet Excel Workbook (`tables.xlsx`) + Accounting Journal Balance Check
  const tables = extractMarkdownTables(answerMarkdown);
  if (tables.length > 0) {
    const workbook = XLSX.utils.book_new();
    const usedSheetNames = new Set<string>();

    for (const [idx, tbl] of tables.entries()) {
      const csvRel = `deliverables/${tbl.slug}.csv`;
      writeAtomic(join(runDir, csvRel), toCsv(tbl.headers, tbl.rows));
      files.push({ path: csvRel, kind: "csv" });

      // Coerce numeric strings to real Excel numbers so formulas/sums work immediately in Excel
      const aoa = [
        tbl.headers,
        ...tbl.rows.map((r) =>
          r.map((cell) => {
            if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cell) && cell.replace(/\D/g, "").length <= 15) return Number(cell);
            return cell;
          }),
        ),
      ];
      const sheet = XLSX.utils.aoa_to_sheet(aoa);
      let sheetName = `${idx + 1}_${tbl.heading.replace(/[:\\/?*[\]]/g, " ").trim()}`.slice(0, 31) || `Sheet${idx + 1}`;
      while (usedSheetNames.has(sheetName)) sheetName = `${sheetName.slice(0, 28)}_${idx}`;
      usedSheetNames.add(sheetName);
      XLSX.utils.book_append_sheet(workbook, sheet, sheetName);

      const journalCheck = verifyJournalBalance(tbl, journal.format);
      if (journalCheck) checks.push(journalCheck);
    }

    const xlsxRel = "deliverables/tables.xlsx";
    const xlsxBuf = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
    writeFileSync(join(runDir, xlsxRel), xlsxBuf);
    files.push({ path: xlsxRel, kind: "xlsx" });
    checks.push({
      kind: "table_export",
      target: xlsxRel,
      passed: true,
      detail: `Exported ${tables.length} structured table(s) to Excel (${xlsxRel}) and CSV.`,
    });
  }

  if (journal.required && !checks.some(c => c.kind === "journal_balance")) {
    checks.push({ kind: "journal_balance", target: "deliverable", passed: false,
      detail: "Required journal missing. Supply a Markdown table with Debit and Credit columns." });
  }

  // 2. Fenced Diffs / Patches & Code Syntax Verification
  const fenceRe = /^```([a-zA-Z0-9_+-]*)[^\n]*\n([\s\S]*?)^```/gm;
  const patches: string[] = [];
  let codeBlockIdx = 0;

  for (const match of answerMarkdown.matchAll(fenceRe)) {
    const lang = (match[1] || "").toLowerCase();
    const body = match[2];

    if (lang === "diff" || lang === "patch") {
      patches.push(body.trimEnd());
    } else if (lang === "json") {
      codeBlockIdx++;
      try {
        JSON.parse(body);
        checks.push({
          kind: "code_syntax",
          target: `JSON block #${codeBlockIdx}`,
          passed: true,
          detail: "Valid JSON syntax.",
        });
      } catch (err) {
        checks.push({
          kind: "code_syntax",
          target: `JSON block #${codeBlockIdx}`,
          passed: false,
          detail: `Invalid JSON syntax: ${(err as Error).message}`,
        });
      }
    } else if (["js", "javascript", "mjs", "ts", "typescript"].includes(lang)) {
      codeBlockIdx++;
      const ext = lang === "ts" || lang === "typescript" ? "ts" : "mjs";
      const tmp = mkdtempSync(join(tmpdir(), "council-syntax-"));
      const snippetFile = join(tmp, `snippet.${ext}`);
      try {
        writeFileSync(snippetFile, body);
        const check = spawnSync(process.execPath, ["--check", snippetFile], { encoding: "utf8" });
        checks.push({
          kind: "code_syntax",
          target: `${lang.toUpperCase()} block #${codeBlockIdx}`,
          passed: check.status === 0,
          detail:
            check.status === 0
              ? `Valid ${lang.toUpperCase()} syntax (node --check).`
              : `Syntax error: ${(check.stderr || "").split("\n").slice(0, 2).join(" ").trim()}`,
        });
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }

  if (patches.length > 0) {
    const patchRel = "deliverables/changes.patch";
    const combinedPatch = `${patches.join("\n\n")}\n`;
    writeAtomic(join(runDir, patchRel), combinedPatch);
    files.push({ path: patchRel, kind: "patch" });
    const hasHunks = /^@@\s+-\d+/m.test(combinedPatch);
    checks.push({
      kind: "patch_format",
      target: patchRel,
      passed: hasHunks,
      detail: hasHunks
        ? `Exported ${patches.length} unified diff block(s) with valid @@ hunk headers.`
        : `Exported ${patches.length} diff block(s) (advisory snippet — no unified @@ line headers).`,
    });
  }

  // 3. Clean Word Document (`deliverable.docx`) via macOS `textutil` (graceful no-op if unavailable)
  const tmpHtmlDir = mkdtempSync(join(tmpdir(), "council-docx-"));
  try {
    const bodyHtml = safeHtmlRenderer.parse(answerMarkdown, { async: false }) as string;
    const htmlPath = join(tmpHtmlDir, "deliverable.html");
    const docxRel = "deliverables/deliverable.docx";
    const docxAbs = join(runDir, docxRel);
    writeFileSync(
      htmlPath,
      `<!doctype html><html><head><meta charset="utf-8"><title>${title.replace(/[&<>"]/g, "")}</title></head><body>${bodyHtml}</body></html>`,
    );
    const conv = spawnSync("textutil", ["-convert", "docx", "-output", docxAbs, htmlPath], {
      encoding: "utf8",
    });
    if (conv.status === 0 && existsSync(docxAbs)) {
      files.push({ path: docxRel, kind: "docx" });
      checks.push({
        kind: "docx_export",
        target: docxRel,
        passed: true,
        detail: "Exported formatted Word document (deliverables/deliverable.docx).",
      });
    }
  } catch {
    // Non-macOS environment without textutil; skip docx cleanly
  } finally {
    rmSync(tmpHtmlDir, { recursive: true, force: true });
  }

  const summary: ExportedArtifacts = { files, checks };
  writeAtomic(join(outDir, "artifacts.json"), JSON.stringify(summary, null, 2));
  return summary;
};
