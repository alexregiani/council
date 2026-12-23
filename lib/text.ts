import type { QuoteMatch } from "./types.ts";

/** The same order every time for the same seed, and no order anyone could read anything into. */
export const shuffle = <A>(items: readonly A[], seed: string): A[] => {
  let state = 2166136261;
  for (const character of seed) state = Math.imul(state ^ character.charCodeAt(0), 16777619);
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const shuffled = [...items];
  for (let at = shuffled.length - 1; at > 0; at--) {
    const other = Math.floor(random() * (at + 1));
    [shuffled[at], shuffled[other]] = [shuffled[other], shuffled[at]];
  }
  return shuffled;
};

/**
 * Only what carries meaning: words, numbers with decimals & currencies, parentheses, and logical/math operators.
 * Preserves `.`, `\p{Sc}` (`$`, `€`, `£`, `¥`), `()`, and `! & | * / + - = < > ≠ ≤ ≥ %` so altered numbers,
 * accounting negatives `(450)`, or inverted boolean operators never pass as matching quotes.
 */
const squeeze = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^[ \t]*(?:>+|[-*+•][ \t]+)/gm, "")
    .replace(/(?<![\p{L}\p{N}])[-−+](?=\p{Sc}?\d)/gu, (sign) => (sign === "+" ? "plus" : "minus"))
    .replace(/−/g, "-")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/[^\p{L}\p{M}\p{N}\p{Sc}.()%<>=≤≥≠!&|*/+-]+/gu, "");

/** Whether an answer really says what it is quoted as saying, give or take layout and "...". */
export const says = (answer: string, quote: string): boolean => {
  const whole = squeeze(answer);
  const pieces = quote.split(/\[?(?:\.{3,}|…)\]?/).map(squeeze).filter(Boolean);
  let from = 0;
  return (
    pieces.length > 0 &&
    pieces.every((piece) => {
      const at = whole.indexOf(piece, from);
      from = at + piece.length;
      return at >= 0;
    })
  );
};

export type CompiledFile = { path: string; normalized: string };

/**
 * Non-destructive layout-only normalization for single-file quote matching.
 * Preserves case, decimals, commas, currencies, parentheses, brackets, and all math/boolean operators,
 * while collapsing line-wraps/whitespace and normalizing smart quotes/dashes and outer emphasis outside code.
 */
export const normalizeLayout = (raw: string): string => {
  const code: string[] = [];
  return raw
    .normalize("NFKC")
    .replace(/`[^`\n]+`/g, (found) => `\uE000${code.push(found) - 1}\uE001`)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(?<![\w*])([*])(?=\S)([^*_\n]*?\S)\1(?![\w*])/g, "$2")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\uE000(\d+)\uE001/g, (_, at) => code[Number(at)]);
};

export const compileFile = (path: string, content: string): CompiledFile => ({
  path,
  normalized: normalizeLayout(content),
});

/**
 * Verify a quote strictly within a single dossier file:
 *  - `exact`: contiguous match with no ellipses (`...` / `…`)
 *  - `excerpts`: ordered match within one file across ellipses, returning the omitted middle text (<=160 chars)
 *  - `not_found`: no single-file match (rejects cross-file splices, altered numbers/currencies/operators)
 */
export const findQuote = (files: readonly CompiledFile[], quote: string): QuoteMatch => {
  const trimmed = quote.trim();
  if (trimmed === "") return { kind: "exact" };

  const hasEllipsis = /\[?(?:\.{3,}|…)\]?/.test(trimmed);
  if (!hasEllipsis) {
    const needle = normalizeLayout(trimmed);
    if (needle === "") return { kind: "not_found" };
    for (const file of files) {
      if (file.normalized.includes(needle)) return { kind: "exact", file: file.path };
    }
    return { kind: "not_found" };
  }

  const parts = trimmed
    .split(/\[?(?:\.{3,}|…)\]?/)
    .map((part) => normalizeLayout(part))
    .filter(Boolean);
  if (parts.length === 0) return { kind: "not_found" };

  for (const file of files) {
    let cursor = 0;
    const gaps: string[] = [];
    let ok = true;
    for (let i = 0; i < parts.length; i++) {
      const idx = file.normalized.indexOf(parts[i], cursor);
      if (idx === -1) {
        ok = false;
        break;
      }
      if (i > 0) {
        const gap = file.normalized.slice(cursor, idx).trim();
        if (gap !== "") gaps.push(gap);
      }
      cursor = idx + parts[i].length;
    }
    if (ok) {
      const omitted = gaps.join(" | ").slice(0, 160);
      return { kind: "excerpts", file: file.path, ...(omitted ? { omitted } : {}) };
    }
  }
  return { kind: "not_found" };
};

/** Prefix every line with `> ` so untrusted panelist text cannot forge Markdown headings or sections. */
export const quoted = (raw: string): string =>
  raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/** Collapse newlines and neutralize leading Markdown control tokens on single-line metadata fields. */
export const inlineClean = (raw: string, maxLen = 240): string =>
  raw
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^([#>*-]+)\s*/, "\\$1 ")
    .slice(0, maxLen);

/**
 * The same words in the same plain layout for every answer. AIs rate a nicely formatted answer above
 * a plain one that says the same, so the formatting goes before they see it. Code stays as it is.
 */
export const level = (markdown: string): string => {
  const code: string[] = [];
  return markdown
    .replace(/^```[\s\S]*?^```[^\n]*$|`[^`\n]+`/gm, (found) => `\uE000${code.push(found) - 1}\uE001`)
    .replace(/(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)[ \t]?/gu, "")
    .replace(/^#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm, "$1")
    .replace(/^([ \t]*)[*+•][ \t]+/gm, "$1- ")
    .replace(/(?<![\w])(\*\*)(?=\S)([\s\S]*?\S)\1(?![\w])/g, "$2")
    .replace(/(?<![\w])(__)(?=\S)([\s\S]*?\s[\s\S]*?\S)\1(?![\w])/g, "$2")
    .replace(/(?<![\w*])([*_])(?=\S)([^*_\n]*?\S)\1(?![\w*])/g, "$2")
    .replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .replace(/\uE000(\d+)\uE001/g, (_, at) => code[Number(at)]);
};
