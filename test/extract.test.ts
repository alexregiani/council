import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { utils, write } from "xlsx";
import { extract } from "../lib/extract.ts";

const save = (name: string, data: Uint8Array | string): string => {
  const path = join(mkdtempSync(join(tmpdir(), "council-")), name);
  writeFileSync(path, data);
  return path;
};
const read = async (path: string): Promise<string> => (await extract(path)).text!;

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const level = (at: number, format: string, text: string) =>
  `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`;
const word = (body: string): string =>
  save(
    "test.docx",
    zipSync({
      "word/document.xml": strToU8(`<w:document ${W}><w:body>${body}</w:body></w:document>`),
      "word/numbering.xml": strToU8(
        `<w:numbering ${W}><w:abstractNum w:abstractNumId="7">${level(0, "decimal", "%1.")}${level(1, "decimal", "%1.%2")}${level(2, "lowerRoman", "(%3)")}</w:abstractNum>
        <w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num>
        <w:num w:numId="2"><w:abstractNumId w:val="7"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num></w:numbering>`,
      ),
    }),
  );
const item = (list: number, depth: number, content: string, mark = "") =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="${list}"/></w:numPr>${mark}</w:pPr>${content}</w:p>`;
const text = (words: string) => `<w:r><w:t xml:space="preserve">${words}</w:t></w:r>`;

test("Word: clauses are numbered the way Word numbers them", async () => {
  const lines = await read(
    word(
      [
        item(1, 0, text("One")),
        item(1, 1, text("One one")),
        item(1, 1, text("One two")),
        item(1, 2, text("Roman")),
        item(1, 0, text("Two")),
        item(1, 1, text("Two one")),
        item(2, 0, text("Restarted")),
      ].join(""),
    ),
  );
  assert.deepEqual(lines.split("\n\n"), [
    "1. One",
    "1.1 One one",
    "1.2 One two",
    "(i) Roman",
    "2. Two",
    "2.1 Two one",
    "1. Restarted",
  ]);
});

test("Word: a clause struck out whole takes no number, and the change is on record", async () => {
  const by = 'w:author="Them" w:date="2026-12-01T00:00:00Z"';
  const lines = await read(
    word(
      item(1, 0, text("Kept")) +
        item(1, 0, `<w:del ${by}><w:r><w:delText>The cap</w:delText></w:r></w:del>`, `<w:rPr><w:del ${by}/></w:rPr>`) +
        item(1, 0, `${text("Limited to ")}<w:ins ${by}>${text("150%")}</w:ins>`),
    ),
  );
  assert.match(lines, /^1\. Kept\n\n2\. Limited to 150%\n/);
  assert.match(lines, /Deleted by Them on 2026-12-01, at 1: "The cap"/);
  assert.match(lines, /Inserted by Them on 2026-12-01, at 2: "150%"/);
});

test("Excel: a cell shows its value and its formula", async () => {
  const sheet = { "!ref": "A1:B2", A1: { t: "s", v: "Total" }, B1: { t: "n", v: 1200, z: "#,##0" }, B2: { t: "n", v: 2400, f: "B1*2", z: "#,##0" } };
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, "Plan");
  const model = await read(save("plan.xlsx", write(book, { type: "buffer", bookType: "xlsx" })));
  assert.match(model, /^## Sheet: Plan$/m);
  assert.match(model, /^\| 1 \| Total \| 1,200 \|$/m);
  assert.match(model, /^\| 2 \|  \| 2,400 \{=B1\*2\} \|$/m);
});

test("Excel: formulas that were never calculated are pointed out", async () => {
  const sheet = { "!ref": "A1:B1", A1: { t: "n", v: 2 }, B1: { t: "n", f: "A1*2" } };
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, "Plan");
  const { warnings } = await extract(save("plan.xlsx", write(book, { type: "buffer", bookType: "xlsx" })));
  assert.match(warnings.join(), /1 formulas have no saved result/);
});

/** The smallest PDF that holds the given lines, one page for each list. */
const pdf = (pages: string[][]): string => {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, at) => `${4 + at * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.flatMap((lines, at) => {
      const stream = `BT /F1 12 Tf 14 TL 72 720 Td ${lines.map((line) => `(${line}) Tj T*`).join(" ")} ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + at * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
    }),
  ];
  let file = "%PDF-1.4\n";
  const offsets = objects.map((object, at) => {
    const offset = file.length;
    file += `${at + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const start = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  return `${file}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
};

test("PDF: text comes page by page, and an empty page is pointed out", async () => {
  const { text: lines, warnings } = await extract(save("deal.pdf", pdf([["1. Term", "1.1 Three years from signing."], []])));
  assert.match(lines!, /\[page 1\]\n1\. Term\n1\.1 Three years from signing\./);
  assert.match(warnings.join(), /no text on page 2/);
});

test("PDF: a scan is refused with what to do about it", async () => {
  await assert.rejects(extract(save("scan.pdf", pdf([[]]))), /scan with no text.+Add a text version/);
});

test("anything that is text is read as it is, whatever it is called", async () => {
  const { text: code, plain } = await extract(save("main.dart", "void main() => print('olá');\n"));
  assert.equal(code, "void main() => print('olá');\n");
  assert.equal(plain, true);
});

test("a file nobody can read is refused by name", async () => {
  await assert.rejects(extract(save("deck.key", new Uint8Array([80, 0, 1]))), /deck\.key can't be read/);
});
