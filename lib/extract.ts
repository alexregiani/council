// Turns any file into text once, so all three AIs read the same words instead of whatever each
// provider's own reader makes of it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { type Element, DOMParser, type Node } from "@xmldom/xmldom";
import { strFromU8, unzipSync } from "fflate";

export type Extract = {
  /** Null for a file with no text of its own, such as a photo. */
  text: string | null;
  /** Whether the file already was text, so the AIs can read it as it is. */
  plain: boolean;
  warnings: string[];
  pages?: { number: number; textChars: number; needsReview: boolean }[];
  sheets?: { name: string; range?: string; filledRowsIncluded: number; truncated: boolean; formulas: number; missingValues: number }[];
};

const IMAGES = [".png", ".jpg", ".jpeg", ".webp", ".gif"];

export const extract = async (path: string): Promise<Extract> => {
  const type = extname(path).toLowerCase();
  const converted = (text: string, warnings: string[] = []): Extract => ({ text, plain: false, warnings });
  const word = (bytes: Uint8Array) => {
    const warnings: string[] = [];
    return converted(docx(bytes, warnings),warnings);
  };
  switch (type) {
    case ".docx":
      return word(readFileSync(path));
    case ".doc":
    case ".rtf":
    case ".odt":
      // macOS ships a converter for these.
      return word(execFileSync("textutil", ["-convert", "docx", "-stdout", path], { maxBuffer: 2 ** 28 }));
    case ".pdf":
      return pdf(path);
    case ".xlsx":
    case ".xlsm":
    case ".xls":
    case ".ods":
      return workbook(path);
  }
  if (IMAGES.includes(type)) return { text: null, plain: false, warnings: [] };
  const bytes = readFileSync(path);
  try {
    if (!bytes.includes(0)) {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), plain: true, warnings: [] };
    }
  } catch {
    // Not text after all.
  }
  throw new Error(`${basename(path)} can't be read. Save it as PDF or text and start again.`);
};

// Word

const elements = (node: Node | undefined, name?: string): Element[] =>
  Array.from(node?.childNodes ?? []).filter(
    (child): child is Element =>
      child.nodeType === 1 && (name === undefined || (child as Element).localName === name),
  );
const element = (node: Node | undefined, ...path: string[]): Element | undefined =>
  path.reduce<Node | undefined>((at, name) => elements(at, name)[0], node) as Element | undefined;
const attribute = (node: Element | undefined, name: string): string | undefined =>
  Array.from(node?.attributes ?? []).find((each) => each.localName === name)?.value;
const value = (node: Element | undefined): string | undefined => attribute(node, "val");

type Level = { start: number; format: string; text: string; style: string | undefined; legal: boolean };

const ROMAN: [number, string][] = [
  [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
  [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
];
const roman = (count: number): string =>
  ROMAN.reduce(
    ([left, text], [size, mark]) => {
      const times = Math.floor(left / size);
      return [left - times * size, text + mark.repeat(times)] as [number, string];
    },
    [count, ""] as [number, string],
  )[1];
const letters = (count: number): string =>
  String.fromCharCode(97 + ((count - 1) % 26)).repeat(Math.ceil(count / 26));

const counted = (count: number, format: string): string => {
  switch (format) {
    case "lowerLetter":
      return letters(count);
    case "upperLetter":
      return letters(count).toUpperCase();
    case "lowerRoman":
      return roman(count);
    case "upperRoman":
      return roman(count).toUpperCase();
    case "decimalZero":
      return String(count).padStart(2, "0");
    default:
      return String(count);
  }
};

/**
 * Word stores clause numbers as list settings, not text, so a plain extraction loses them. This
 * counts them the way Word does.
 */
const numbering = (numberingXml: Element | undefined, stylesXml: Element | undefined) => {
  const styles = new Map(
    elements(stylesXml, "style").map((style) => {
      const properties = element(style, "pPr");
      return [
        attribute(style, "styleId") ?? "",
        {
          basedOn: value(element(style, "basedOn")),
          list: value(element(properties, "numPr", "numId")),
          level: value(element(properties, "numPr", "ilvl")),
          outline: value(element(properties, "outlineLvl")),
        },
      ];
    }),
  );
  const chain = (id: string | undefined) => {
    const found = [];
    for (let at = id; at !== undefined && styles.has(at) && found.length < 20; ) {
      const style = styles.get(at)!;
      found.push({ id: at, ...style });
      at = style.basedOn;
    }
    return found;
  };
  const lists = new Map(
    elements(numberingXml, "num").map((list) => [
      attribute(list, "numId") ?? "",
      {
        definition: value(element(list, "abstractNumId")) ?? "",
        restarts: new Map(
          elements(list, "lvlOverride").flatMap((override) => {
            const start = value(element(override, "startOverride"));
            return start === undefined ? [] : [[Number(attribute(override, "ilvl")), Number(start)]];
          }),
        ),
      },
    ]),
  );
  const definitions = new Map<string, { levels: Map<number, Level>; link: string | undefined }>(
    elements(numberingXml, "abstractNum").map((definition) => [
      attribute(definition, "abstractNumId") ?? "",
      {
        link: value(element(definition, "numStyleLink")),
        levels: new Map(
          elements(definition, "lvl").map((level) => [
            Number(attribute(level, "ilvl")),
            {
              start: Number(value(element(level, "start")) ?? 1),
              format: value(element(level, "numFmt")) ?? "decimal",
              text: value(element(level, "lvlText")) ?? "",
              style: value(element(level, "pStyle")),
              legal: element(level, "isLgl") !== undefined,
            },
          ]),
        ),
      },
    ]),
  );
  const definitionOf = (list: string): string | undefined => {
    const id = lists.get(list)?.definition;
    const link = id === undefined ? undefined : definitions.get(id)?.link;
    if (link === undefined) return id;
    const linked = styles.get(link)?.list;
    return linked === undefined || linked === list ? id : definitionOf(linked);
  };

  const counts = new Map<string, number[]>();
  const restarted = new Set<string>();
  return (paragraph: Element): { label: string; heading: number | undefined } => {
    const properties = element(paragraph, "pPr");
    const inherited = chain(value(element(properties, "pStyle")));
    const outline =
      value(element(properties, "outlineLvl")) ??
      inherited.find((style) => style.outline !== undefined)?.outline;
    const heading = outline === undefined || Number(outline) > 5 ? undefined : Number(outline) + 1;

    const own = value(element(properties, "numPr", "numId"));
    const from = inherited.find((style) => style.list !== undefined);
    const list = own ?? from?.list;
    if (list === undefined || list === "0") return { label: "", heading };
    const id = definitionOf(list);
    const levels = id === undefined ? undefined : definitions.get(id)?.levels;
    if (id === undefined || levels === undefined) return { label: "", heading };
    const styled = [...levels].find(([, level]) =>
      inherited.some((style) => style.id === level.style),
    )?.[0];
    const depth = Number(
      value(element(properties, "numPr", "ilvl")) ?? from?.level ?? styled ?? 0,
    );
    const level = levels.get(depth);
    if (level === undefined) return { label: "", heading };

    const count = counts.get(id) ?? [];
    counts.set(id, count);
    const restart = lists.get(list)?.restarts.get(depth);
    if (restart !== undefined && !restarted.has(`${list}/${depth}`)) {
      restarted.add(`${list}/${depth}`);
      count[depth] = restart;
    } else {
      count[depth] = (count[depth] ?? level.start - 1) + 1;
    }
    count.length = depth + 1;
    for (let above = 0; above < depth; above++) count[above] ??= levels.get(above)?.start ?? 1;
    if (level.format === "bullet") return { label: "•", heading };
    if (level.format === "none") return { label: "", heading };
    const label = level.text.replace(/%(\d)/g, (_, digit: string) => {
      const at = Number(digit) - 1;
      return counted(count[at] ?? 1, level.legal ? "decimal" : (levels.get(at)?.format ?? "decimal"));
    });
    return { label, heading };
  };
};

const docx = (file: Uint8Array, warnings: string[]): string => {
  const files = unzipSync(file, { filter: ({ name }) => /^word\/[^/]+\.xml$/.test(name) });
  for (const [part,bytes] of Object.entries(files)) {
    if (/<(?:\w+:)?(?:drawing|object|pict|altChunk|oleObject|blip)\b/i.test(strFromU8(bytes)))
      warnings.push(part + ": embedded exhibit or drawing requires an independently reviewed transcription.");
  }
  const xml = (name: string): Element | undefined => {
    const data = files[`word/${name}.xml`];
    if (data === undefined) return undefined;
    return new DOMParser().parseFromString(strFromU8(data), "text/xml").documentElement ?? undefined;
  };
  const numberOf = numbering(xml("numbering"), xml("styles"));
  const changes: string[] = [];
  const openComments = new Map<string, string>();
  const commented = new Map<string, string>();
  let place = "";

  const changeBy = (node: Element, verb: string, text: string) => {
    if (text.trim() === "") return;
    const who = attribute(node, "author") ?? "someone";
    const when = attribute(node, "date")?.slice(0, 10);
    changes.push(
      `- ${verb} by ${who}${when === undefined ? "" : ` on ${when}`}${place === "" ? "" : `, at ${place}`}: "${text.trim()}"`,
    );
  };

  /** The text with every tracked change accepted. Changes and comments are noted on the way. */
  const inline = (node: Element, noting: boolean): string => {
    let text = "";
    const add = (piece: string) => {
      text += piece;
      if (noting) for (const [id, soFar] of openComments) openComments.set(id, soFar + piece);
    };
    for (const child of elements(node)) {
      switch (child.localName) {
        case "t":
          add(child.textContent ?? "");
          break;
        case "tab":
          add("\t");
          break;
        case "br":
        case "cr":
          add("\n");
          break;
        case "noBreakHyphen":
          add("-");
          break;
        case "footnoteReference":
        case "endnoteReference":
          add(`[note ${attribute(child, "id")}]`);
          break;
        case "pPr":
        case "rPr":
        case "instrText":
        case "Fallback":
          break;
        case "commentRangeStart":
          openComments.set(attribute(child, "id") ?? "", "");
          break;
        case "commentRangeEnd": {
          const id = attribute(child, "id") ?? "";
          commented.set(id, openComments.get(id) ?? "");
          openComments.delete(id);
          break;
        }
        case "del":
        case "moveFrom":
          if (noting) changeBy(child, "Deleted", deleted(child));
          break;
        case "ins":
        case "moveTo": {
          const inserted = inline(child, noting);
          text += inserted;
          if (noting) changeBy(child, "Inserted", inserted);
          break;
        }
        case "txbxContent":
          if (noting) add(`\n${blocks(child).join("\n")}\n`);
          break;
        default:
          text += inline(child, noting);
      }
    }
    return text;
  };
  const deleted = (node: Element): string =>
    elements(node)
      .map((child) =>
        child.localName === "delText" || child.localName === "t"
          ? (child.textContent ?? "")
          : deleted(child),
      )
      .join("");

  const blocks = (parent: Element): string[] =>
    elements(parent).flatMap((block) => {
      switch (block.localName) {
        case "p": {
          // A paragraph deleted whole takes no number once the change is accepted.
          const gone =
            element(block, "pPr", "rPr", "del") !== undefined && inline(block, false).trim() === "";
          // Numbered before its text is read, so a change inside is placed at its own clause.
          const { label, heading } = gone ? { label: "", heading: undefined } : numberOf(block);
          if (/\d/.test(label)) place = label.replace(/[.)]$/, "");
          const text = inline(block, true).trim();
          if (text === "") return [];
          const line = `${label === "" ? "" : `${label} `}${text}`;
          return [heading === undefined ? line : `${"#".repeat(Math.min(heading + 1, 5))} ${line}`];
        }
        case "tbl":
          return [
            elements(block, "tr")
              .map((row) => {
                const cells = elements(row, "tc").map((cell) => blocks(cell).join(" ").replace(/\s+/g, " "));
                return `| ${cells.join(" | ")} |`;
              })
              .join("\n"),
          ];
        case "sectPr":
          return [];
        default:
          return blocks(block);
      }
    });

  const main = blocks(element(xml("document"), "body")!);
  const notes = ["footnotes", "endnotes"].flatMap((name) =>
    elements(xml(name)).flatMap((note) => {
      const text = blocks(note).join(" ").trim();
      return text === "" ? [] : [`[note ${attribute(note, "id")}] ${text}`];
    }),
  );
  const edges = Object.keys(files)
    .filter((name) => /^word\/(?:header|footer)\d*\.xml$/.test(name))
    .flatMap((name) => blocks(xml(name.slice(5, -4))!));
  const remarks = elements(xml("comments")).map((comment) => {
    const about = commented.get(attribute(comment, "id") ?? "")?.replace(/\s+/g, " ").trim();
    return `- ${attribute(comment, "author") ?? "Someone"}${about ? ` on "${about}"` : ""}: ${blocks(comment).join(" ")}`;
  });
  const section = (title: string, lines: string[], intro?: string) =>
    lines.length === 0 ? [] : [`## ${title}`, ...(intro === undefined ? [] : [intro]), lines.join("\n")];
  return [
    ...main,
    ...section("Notes in this file", notes),
    ...section("Headers and footers in this file", [...new Set(edges)]),
    ...section(
      "Tracked changes in this file",
      changes,
      "The text above is the document with every tracked change accepted.",
    ),
    ...section("Comments in this file", remarks),
  ].join("\n\n");
};

// PDF

const pdf = async (path: string): Promise<Extract> => {
  const { getDocument, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await getDocument({
    data: new Uint8Array(readFileSync(path)),
    verbosity: VerbosityLevel.ERRORS,
  }).promise;
  const pages: string[] = [];
  const blank: number[] = [];
  for (let number = 1; number <= document.numPages; number++) {
    const page = await document.getPage(number);
    const { items } = await page.getTextContent();
    const lines: { y: number; text: string; end: number }[] = [];
    for (const item of items) {
      if (!("str" in item) || item.str === "") continue;
      const [, , , , x, y] = item.transform as number[];
      const size = item.height || 10;
      const last = lines.at(-1);
      if (last !== undefined && Math.abs(last.y - y) < size * 0.5) {
        const gap = x - last.end;
        // A wide gap is the next column of a table.
        const joint = gap > size * 2 ? " | " : gap > size * 0.15 && !/\s$/.test(last.text) ? " " : "";
        last.text += joint + item.str;
        last.end = x + item.width;
      } else {
        lines.push({ y, text: item.str, end: x + item.width });
      }
    }
    const text = lines.map((line) => line.text.trimEnd()).join("\n");
    if (text.replace(/\s/g, "").length < 10) blank.push(number);
    pages.push(`[page ${number}]\n${text}`);
  }
  const name = basename(path);
  if (blank.length === document.numPages) {
    throw new Error(`${name} is a scan with no text in it. Add a text version of it (a .md or .txt with every word) and start again.`);
  }
  return {
    pages: pages.map((text, i) => ({ number: i + 1, textChars: text.slice(text.indexOf("\n") + 1).length, needsReview: blank.includes(i + 1) })),
    text: pages.join("\n\n"),
    plain: false,
    warnings: blank.length === 0 ? [] : [`${name}: no text on page ${blank.join(", ")}. Check whether they are scans or just blank.`],
  };
};

// Excel

// Enough for any model a person built by hand. Past this it is a data export.
const MAX_ROWS = 2000;

const workbook = async (path: string): Promise<Extract> => {
  const { read, utils } = await import("xlsx");
  const book = read(readFileSync(path), { cellFormula: true, cellText: true, sheetStubs: true });
  const coverage: NonNullable<Extract["sheets"]> = [];
  const warnings: string[] = [];
  const sheets = book.SheetNames.map((name, index) => {
    const sheet = book.Sheets[name];
    const hidden = book.Workbook?.Sheets?.[index]?.Hidden ? " (hidden)" : "";
    const title = `## Sheet: ${name}${hidden}`;
    const stats = { name, range: sheet["!ref"], filledRowsIncluded: 0, truncated: false, formulas: 0, missingValues: 0 };
    coverage.push(stats);
    if (sheet["!ref"] === undefined) return `${title}\n\nEmpty.`;
    const range = utils.decode_range(sheet["!ref"]);
    const columns = Array.from({ length: range.e.c - range.s.c + 1 }, (_, at) => range.s.c + at);
    const rows: string[] = [];
    let unsaved = 0;
    let row = range.s.r;
    for (; row <= range.e.r && rows.length < MAX_ROWS; row++) {
      const cells = columns.map((column) => {
        const cell = sheet[utils.encode_cell({ r: row, c: column })];
        if (cell === undefined) return "";
        const shown = cell.w ?? (cell.v === undefined ? "" : String(cell.v));
        if (cell.f !== undefined) {
          stats.formulas++;
          if (shown === "" || cell.v == null || cell.t === "z") unsaved++;
        }
        if (cell.t === "e") stats.missingValues++;
        const formula = cell.f === undefined ? "" : ` {=${cell.f}}`;
        const note = cell.c?.map((comment: { t: string }) => comment.t).join(" ");
        return `${shown}${formula}${note ? ` [note: ${note}]` : ""}`.trim().replace(/\s+/g, " ").replaceAll("|", "\\|");
      });
      if (cells.some((cell) => cell !== "")) rows.push(`| ${row + 1} | ${cells.join(" | ")} |`);
    }
    stats.filledRowsIncluded = rows.length;
    stats.truncated = row <= range.e.r;
    if (stats.missingValues) warnings.push(`${basename(path)}, ${name}: ${stats.missingValues} cell errors.`);
    stats.missingValues += unsaved;
    if (stats.formulas > unsaved) warnings.push(`${basename(path)}, ${name}: cached formula results were not independently recalculated. Supply a verified values-only export.`);
    if (row <= range.e.r) {
      warnings.push(`${basename(path)}, ${name}: only the first ${MAX_ROWS} filled rows are in the text. The original file has the rest.`);
    }
    if (unsaved > 0) {
      warnings.push(`${basename(path)}, ${name}: ${unsaved} formulas have no saved result. Open the file in Excel, save it, and start again to include them.`);
    }
    const letters = columns.map((column) => utils.encode_col(column));
    return [title, "", `|  | ${letters.join(" | ")} |`, `|${" --- |".repeat(letters.length + 1)}`, ...rows].join("\n");
  });
  return {
    sheets: coverage,
    text: ["Each cell shows its value, then its formula in braces.", ...sheets].join("\n\n"),
    plain: false,
    warnings,
  };
};
