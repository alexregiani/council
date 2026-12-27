import type { ArtifactCheck } from "./types.ts";

export type ParsedTable = {
  heading: string;
  slug: string;
  headers: string[];
  rows: string[][];
};

export type JournalFormat = { locale: "en-US" | "de-DE"; scale: number; currency?: string };
const defaultFormat: JournalFormat = { locale: "en-US", scale: 2 };
export function journalPolicy(task: string) {
  const line = /^Journal format:[ \t]*(.*)$/im.exec(task);
  const required = !!line || /\b(journal entr(?:y|ies)|debits?\b.{0,100}\bcredits?|asientos? contables?|lan[cç]amentos? cont[aá]beis)\b/is.test(task);
  if (!line) return { required, format: defaultFormat };
  const fields = /^(en-US|de-DE)\s+([A-Z]{3})\s+([0-9])$/.exec(line[1].trim());
  if (!fields) throw new Error("Invalid Journal format. Use a locale, currency and decimal places, e.g. de-DE EUR 2.");
  const format: JournalFormat = { locale: fields[1] as JournalFormat["locale"], currency: fields[2], scale: Number(fields[3]) };
  return { required, format };
}

const symbolCodes: Record<string, string> = { "$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY" };

// Never use binary fractions for posting sums. A missing side is allowed, malformed text is not.
function amount(raw: string, { locale, scale }: JournalFormat) {
  if (!Number.isInteger(scale) || scale < 0 || scale > 9) throw new Error("Invalid currency scale");
  let value = raw.trim();
  if (/^(?:[-—–])?$/.test(value)) return { units: 0n, currency: "" };
  const parentheses = value.startsWith("(") && value.endsWith(")");
  if (parentheses) value = value.slice(1, -1).trim();
  const match = /^([+-]?)([A-Z]{3}|[$€£¥])?\s*([\d.,]+)$/.exec(value);
  if (!match || (parentheses && match[1])) return null;
  const [, sign, code, digits] = match;
  const currency = symbolCodes[code] ?? code ?? "";
  const decimal = locale === "de-DE" ? "," : ".";
  const [whole, fraction = "", extra] = digits.split(decimal);
  const grouping = locale === "de-DE" ? /^\d{1,3}(?:\.\d{3})+$/ : /^\d{1,3}(?:,\d{3})+$/;
  if (extra !== undefined || digits.endsWith(decimal) || fraction.length > scale || !/^\d*$/.test(fraction) ||
      (!/^\d+$/.test(whole) && !grouping.test(whole))) return null;
  const units = BigInt(whole.replace(/[.,]/g, "") + fraction.padEnd(scale, "0"));
  return { currency, units: parentheses || sign === "-" ? -units : units };
}

/** Convenience conversion only. Verification always sums bigint minor units. */
export const parseAccountingAmount = (raw: string, format = defaultFormat): number | null => {
  const parsed = amount(raw, format);
  if (!parsed || !Number.isSafeInteger(Number(parsed.units))) return null;
  return Number(parsed.units) / 10 ** format.scale;
};

export const verifyJournalBalance = (table: ParsedTable, format = defaultFormat): ArtifactCheck | null => {
  const index = (re: RegExp) => table.headers.findIndex(h => re.test(h));
  const debit = /\bdebits?\b|^dr$|^deb(e|ito)$|^débito$/i, credit = /\bcredits?\b|^cr$|^haber$|^cr[eé]dito$/i;
  const d = index(debit), c = index(credit);
  if (d < 0 && c < 0) return null;
  const check = (passed: boolean, detail: string): ArtifactCheck => ({ kind: "journal_balance", target: table.heading, passed, detail });
  if (d < 0 || c < 0 || d === c || [debit, credit].some(re => table.headers.filter(h => re.test(h)).length !== 1))
    return check(false, "Missing or ambiguous debit/credit columns.");
  const currencyIdx = index(/^(currency|ccy|moneda)$/i), journalIdx = index(/^journal(?: (id|no\.?|number|entry))?$|^entry id$/i);
  const headerCodes = [table.headers[d], table.headers[c]].map(h => h.match(/\b[A-Z]{3}\b|[$€£¥]/)?.[0]).map(code =>
    code ? symbolCodes[code] ?? code : undefined);
  const fmt = (n: bigint) => {
    const digits = (n < 0 ? -n : n).toString().padStart(format.scale + 1, "0");
    return (n < 0 ? "-" : "") + (format.scale ? digits.slice(0, -format.scale).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + digits.slice(-format.scale) : digits);
  };
  const groups = new Map<string, { debit: bigint; credit: bigint; rows: number; total?: [bigint, bigint] }>();
  for (const [i, row] of table.rows.entries()) {
    const fail = (why: string) => check(false, `Incomplete journal verification at data row ${i + 1}. ${why}`);
    if (row.length !== table.headers.length) return fail("Column count differs from header.");
    const left = amount(row[d], format), right = amount(row[c], format);
    if (!left || !right) return fail(`Invalid amount for ${format.locale}, scale ${format.scale}.`);
    const code = currencyIdx < 0 ? "" : row[currencyIdx].trim().toUpperCase();
    if (currencyIdx >= 0 && !/^[A-Z]{3}$/.test(code)) return fail("Missing or invalid currency.");
    const codes = new Set([format.currency, ...headerCodes, code, left.currency, right.currency].filter(Boolean));
    if (codes.size > 1) return fail("Mixed currencies in one posting.");
    const journal = journalIdx < 0 ? "table" : row[journalIdx].trim();
    if (!journal) return fail("Missing journal ID.");
    const key = JSON.stringify([journal, [...codes][0] ?? "unspecified"]);
    const group = groups.get(key) ?? { debit: 0n, credit: 0n, rows: 0 };
    const summary = row.findIndex((v, k) => k !== d && k !== c && /^(?:grand )?total:?$/i.test(v.trim()));
    if (summary >= 0) {
      if (row.some((v, k) => ![d, c, summary, journalIdx, currencyIdx].includes(k) && v.trim())) return fail("Ambiguous summary row.");
      if (group.total || !group.rows) return fail("Unmatched or duplicate total.");
      group.total = [left.units, right.units];
    } else {
      if (group.total || (left.units === 0n) === (right.units === 0n))
        return fail("Expected a posting on exactly one side before totals.");
      group.debit += left.units;
      group.credit += right.units;
      group.rows++;
    }
    groups.set(key, group);
  }
  if (!groups.size) return check(false, "No journal postings.");
  for (const [key, g] of groups) {
    if (g.debit !== g.credit)
      return check(false, `Journal imbalance ${key}. Debits ${fmt(g.debit)} vs Credits ${fmt(g.credit)} (difference ${fmt(g.debit - g.credit)}).`);
    if (g.total && (g.total[0] !== g.debit || g.total[1] !== g.credit)) return check(false, `Incorrect total for ${key}.`);
  }
  return check(true, `Journal entries balance across ${groups.size} group(s), ${table.rows.length} rows reconciled (${format.locale}, scale ${format.scale}). ${[...groups].map(([key, g]) => key + " " + fmt(g.debit)).join(", ")}`);
};

export type ExpectedPosting = {
  account:string[]; side:"debit"|"credit"; minorUnits:string; currency:string; date?:string;
};

/** Match a multiset of posting legs. A balanced table alone cannot establish business correctness. */
export function matchPostings(tables:ParsedTable[],format:JournalFormat,expected:ExpectedPosting[]):boolean {
  const remaining = [...expected];
  const clean = (s:string)=>s.replace(/[*_`]/g,"").toLowerCase().trim().replace(/\s+/g," ");
  for (const table of tables) {
    const balance = verifyJournalBalance(table,format);
    if (!balance) continue;
    if (!balance.passed) return false;
    const col = (re:RegExp)=>table.headers.findIndex(s=>re.test(clean(s)));
    const account=col(/^(account|account name|cuenta|conta)$/), debit=col(/\bdebits?\b|^dr$/), credit=col(/\bcredits?\b|^cr$/);
    const date=col(/^(date|posting date)$/), currency=col(/^(currency|ccy|moneda)$/);
    if (Math.min(account,debit,credit)<0) return false;
    for (const row of table.rows) {
      if (/^total(s)?$/.test(clean(row[account]))) continue;
      const dr=amount(row[debit],format), cr=amount(row[credit],format);
      if (!dr || !cr || dr.units<0n || cr.units<0n || !!dr.units===!!cr.units) return false;
      const i=remaining.findIndex(p=>p.account.some(a=>clean(a)===clean(row[account])) &&
        p.currency===(format.currency || row[currency]?.trim() || dr.currency || cr.currency) &&
        (p.date===undefined || p.date===row[date]?.trim()) &&
        p.side===(dr.units?"debit":"credit") && p.minorUnits===(dr.units||cr.units).toString());
      if (i<0) return false;
      remaining.splice(i,1);
    }
  }
  return expected.length>0 && remaining.length===0;
}
