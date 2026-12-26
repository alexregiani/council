// Local policy. The T3 host can raise floors using its understanding of the task.
// No extra provider call, no price guesses, and no model changes on an existing thread.
import { readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { dossierFilesIn } from "./intake.ts";
import { allowedTiers, evaluate, MIN_CASES, readObservations, segmentFor, TIERS, type Evidence, type Tier } from "./learning.ts";
import type { Seat } from "./types.ts";

const levels = ["low", "medium", "high"] as const;
type Level = typeof levels[number];
type Axis = "difficulty" | "risk" | "responsibility";
type Profile = Pick<Seat, "model" | "options"> & { name?: string };
export type ConfigSeat = Seat & { tiers?: Partial<Record<"economy" | "standard", Profile>> };
export type Roster = { seats: ConfigSeat[]; arbiter?: ConfigSeat; fallbacks?: ConfigSeat[]; benchmarkJudges?: Seat[] };
export type RoutingOptions = Partial<Record<Axis | "routing", string>>;
export type Decision = Record<Axis, Level> & {
  allocation?: import("./rotation.ts").Allocation;
  policy: "auto" | "fixed" | "calibration";
  evidence?: Evidence;
  source?: "rules" | "protected" | "learned" | "fixed" | "calibration";
  target?: Tier;
  requiresClassification?: boolean;
  reasons: string[];
  choices: { id: string; tier: Tier | "fixed"; model: string }[];
};

export function validateRouting(options: RoutingOptions, roster: Roster) {
  if (options.routing !== undefined && !["auto", "fixed"].includes(options.routing)) {
    throw new Error("--routing must be auto or fixed.");
  }
  for (const axis of ["difficulty", "risk", "responsibility"] as const) {
    if (options[axis] !== undefined && !levels.some(l => l === options[axis])) {
      throw new Error(`--${axis} must be low, medium or high.`);
    }
  }
  for (const s of [...roster.seats, ...(roster.fallbacks ?? []), ...(roster.arbiter ? [roster.arbiter] : [])]) {
    if (s.tiers === undefined) continue;
    if (!s.tiers || typeof s.tiers !== "object" || Array.isArray(s.tiers)) throw new Error(`Invalid tiers for ${s.id}`);
    for (const [key, p] of Object.entries(s.tiers)) {
      if (!["economy", "standard"].includes(key) || typeof p?.model !== "string" || !p.model.trim() ||
          (p.name !== undefined && (typeof p.name !== "string" || !p.name.trim())) ||
          !p.options || typeof p.options !== "object" || Array.isArray(p.options) ||
          Object.values(p.options).some(v => typeof v !== "string") ||
          Object.keys(p).some(k => !["model", "name", "options"].includes(k))) {
        throw new Error(`Invalid ${key} profile for ${s.id}. Use model, options and optional name only.`);
      }
    }
  }
}

const sensitive = /\b(contracts?|contractual|agreements?|statement[s]? of work|terms and conditions|redlin(es?|ing)|sow|dpa|eula|w-?2|1099|guarant(?:ee|y|or)s?|guaranties|collateral|pledge[ds]?|co-?sign\w*|personal surety|mortgage|lien|debt|borrow\w*|loan[s]?|aval(?:ista)?s?|fiador(?:es)?|garantia[s]?|hipoteca[s]?|prenda|penhor|caucao|divida[s]?|deuda[s]?|vat|irs|withholding|taxation|taxable|fiscal|iva|tributari[oa]s?|convenios?|acuerdos?|acordos?|legal|liability|indemnif\w*|indemnity|nda|msa|lawsuit|tax(es)?|payroll|accounting|financial|audit|payments?|invoices?|gaap|ifrs|forensic|balance sheet|bank transfer|wire transfer|compliance|liquidation|liabilities|refunds?|litigator|indemnizacion|personal data|datos personales|dados pessoais|medical|safety|security|authentication|authorization|credentials?|privacy|gdpr|production|irreversible|data loss|contratos?|impuestos?|impostos?|contabilidad|contabilidade|financier[oa]s?|financeir[oa]s?|seguridad|seguranca|produccion|producao|nomina|pagos?|pagamentos?)\b/i;
const consequential = /\b(approve|sign off|sign-off|signing|sign|authorize|go[ -]live|deploy|release to|final decision|final approval|binding|submit to|firmar|aprobar|assinar|aprovar|autorizar)\b/i;
const complex = /\b(distributed systems?|architecture|architectural|root cause|concurrency|migrations?|multi[ -]step|multi[ -]jurisdiction|reconcil\w*|trade[ -]?offs?|formal proof|arquitectura|arquitetura|migracion|migracao|conciliar)\b/i;
const routine = /\b(brainstorm\w*|summari[sz]e|rewrite|rephrase|proofread|typos?|format(ting)?|translate|headlines?|taglines?|names?|ideas|resumir|traducir|traduzir|reescribir|titulos?|ideias)\b/i;
const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("_", " ").toLowerCase();

export function routeModels(roster: Roster, dossier: string, options: RoutingOptions = {},
  context: { tribunal?: boolean; preset?: string; web?: boolean; shard?: boolean; instructions?: string;
    root?: string; settings?: unknown; calibration?: Tier; excludeContext?: string } = {}) {
  validateRouting(options, roster);
  const brief = normalize(readFileSync(join(dossier, "case.md"), "utf8") + "\n" + (context.instructions ?? ""));
  const files = dossierFilesIn(dossier)
    .map(f => f.split(sep).join("/"))
    .filter(f => f.startsWith("files/") || f.startsWith("originals/"));
  const originals = new Set(files.filter(f => f.startsWith("originals/")).map(f => f.slice("originals/".length)));
  // A document with an extracted Markdown copy still counts as one source.
  const plain = files.filter(f => f.startsWith("files/") &&
    !(f.endsWith(".md") && originals.has(f.slice("files/".length, -3))));
  const sourceCount = originals.size + plain.length;
  let chars = brief.length;
  let sensitiveSource = false;
  const commitments = /\b(commit(?:ment|ting)?s?|undertak(?:e|ing)|obligat\w*|promis(?:e|ing)|on the hook|back (?:a|the|their) (?:deal|venture)|compromis[os]+|compromissos?|obligaciones?|obrigaco?es?)\b/i;
  let ambiguous = commitments.test(brief);
  for (const path of files) {
    if (sensitive.test(normalize(path))) sensitiveSource = true;
    if (!path.startsWith("files/")) continue;
    const text = readFileSync(join(dossier, path), "utf8");
    chars += text.length;
    const content = normalize(/\.(xlsx?|xlsm|ods)\.md$/i.test(path)
      ? text.replace(/^\| \d+ \|/gm, "|") : text);
    if (sensitive.test(content) || consequential.test(content)) sensitiveSource = true;
    if (commitments.test(content)) ambiguous = true;
  }
  const reasons: string[] = [];
  const scores: Record<Axis, Level> = { difficulty: "low", risk: "low", responsibility: "low" };
  function floor(axis: Axis, level: Level, reason: string) {
    if (levels.indexOf(level) > levels.indexOf(scores[axis])) scores[axis] = level;
    reasons.push(`${axis} ${level} (${reason})`);
  }
  const preset = context.preset ?? "";
  if (["lawyers", "accountants", "cross-border", "rescue", "devops", "proposal", "self-improve"].includes(preset))
    floor("risk", "high", preset + " preset");
  if (/^journal format:/m.test(brief)) floor("risk", "high", "financial journal");
  if (sensitive.test(brief) || sensitiveSource) floor("risk", "high", "sensitive task or source");
  const requiresClassification = ambiguous && scores.risk !== "high" && options.risk === undefined;
  if (requiresClassification) floor("risk", "high", "ambiguous commitment, supply a human risk assessment");
  if (consequential.test(brief)) floor("responsibility", "high", "approval or execution");
  if (/\b(client[ -]facing|publish|send to|public|customer[ -]facing|publicar|enviar)\b/.test(brief))
    floor("responsibility", "medium", "external audience");
  if (complex.test(brief)) floor("difficulty", "high", "complex reasoning");
  if (chars >= 40000 || sourceCount >= 12 || context.shard) floor("difficulty", "high", "large or sharded dossier");
  else if (chars >= 4000 || sourceCount || context.web) floor("difficulty", "medium", "source material or research");
  if (["implementation", "strategy", "consistency", "ai-workflow", "discovery"].includes(preset))
    floor("difficulty", "medium", preset + " preset");
  if (!routine.test(brief) && options.difficulty === undefined)
    floor("difficulty", "medium", "no clear routine task");
  for (const axis of ["difficulty", "risk", "responsibility"] as const) {
    const requested = levels.find(l => l === options[axis]);
    if (requested) floor(axis, requested, "caller assessment");
  }
  if (!reasons.length) reasons.push("short routine task");
  const policy = context.calibration ? "calibration" : options.routing === "fixed" ? "fixed" : "auto";
  const allowed = allowedTiers(scores);
  const protectedTask = allowed.length === 1;
  const decision: Decision = { policy, requiresClassification, ...scores, reasons, choices: [] };
  const task = /\b(brainstorm\w*|names?|ideas|ideias|taglines?)\b/.test(brief) ? "ideation" :
    routine.test(brief) ? "editing" : "general";
  const segment = segmentFor(roster, scores, context.tribunal ? "tribunal" : "council", preset || "custom",
    task, { web: !!context.web, shard: !!context.shard, settings: context.settings });
  let target: Tier = protectedTask ? "premium" : allowed.includes("economy") && scores.difficulty === "low" ? "economy" : "standard";
  decision.source = protectedTask ? "protected" : "rules";
  if (context.calibration) {
    if (protectedTask || !allowed.includes(context.calibration)) {
      throw new Error("Protected task. Calibration cannot test cheaper models below the required tier.");
    }
    decision.source = "calibration";
    target = context.calibration;
    decision.evidence = { segment, cases: 0, stats: [] };
  } else if (policy === "fixed") {
    decision.source = "fixed";
    target = "premium";
  } else if (protectedTask) {
    reasons.push("premium required regardless of past scores");
  } else if (context.root) {
    const samples = readObservations(context.root).filter(o => o.contextId !== context.excludeContext);
    const evidence = evaluate(segment, samples);
    decision.evidence = evidence;
    reasons.push(`${evidence.cases}/${MIN_CASES} matched dossiers. Calibration is shadow-only. Rules determine the tier.`);
  }
  decision.target = target;
  const rank = TIERS.indexOf(target);
  function select({ tiers: profiles, ...seat }: ConfigSeat, target: number): Seat {
    let tier: Tier | "fixed" = "fixed";
    if (policy !== "fixed" && profiles) {
      // Missing profiles may only promote, never demote. Base is the premium profile.
      tier = TIERS.slice(target).find(t => t === "premium" || profiles[t]) ?? "premium";
      if (tier !== "premium") {
        const profile = profiles[tier]!;
        seat = { ...seat, model: profile.model, name: profile.name ?? profile.model, options: profile.options };
      }
    }
    decision.choices.push({ id: seat.id, tier, model: seat.model });
    return seat;
  }
  const seats = roster.seats.map(s => select(s, rank));
  // Backups may also have to perform final adjudication.
  let judge = roster.arbiter;
  if (context.tribunal && !judge && policy !== "fixed" && roster.seats[0].tiers) {
    const first = roster.seats[0];
    const ids = new Set([...roster.seats, ...(roster.fallbacks ?? [])].map(s => s.id));
    let id = "arbiter";
    while (ids.has(id)) id += "-judge";
    judge = { ...first, id, name: first.name + " (Arbiter)" };
  }
  const arbiter = judge ? select(judge, Math.min(2, rank + 1)) : undefined;
  const fallbacks = roster.fallbacks?.map(s => select(s, 2));
  return { seats, arbiter, fallbacks, decision };
}
