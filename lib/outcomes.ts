// Offline adjudication. Keep answer keys out of the dossier, model prompts and benchmark scores.
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { basename,dirname,join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { BenchmarkResult } from "./benchmark.ts";
import { evaluateContenderChecklist, type ChecklistManifest } from "./checklist.ts";
import { assertCoverage, sha256 } from "./intake.ts";
import {verifyArchive} from "./archive.ts";
import { usage } from "./control.ts";
import { pairedReview,type ReviewOptions } from "./adjudication.ts";
import { readTrial } from "./trials.ts";
import { allowsLearning, MIN_CASES } from "./learning.ts";
import type { Allocation } from "./rotation.ts";
import type { Decision } from "./routing.ts";
import type { AnyResult, RoleSpec, RunTelemetry, Seat } from "./types.ts";

const json = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8"));
const digest = (file: string) => sha256(readFileSync(file));
const text = (s: unknown) => typeof s === "string" && !!s.trim();
const integer = (n: number) => Number.isSafeInteger(n) && n >= 0;
type Matrix = { tp: number; fn: number; fp: number; tn: number };
type Label = {
  severeEscape?:boolean; escalated?:boolean; requiredHandoff?:boolean;
  correct: boolean;
  evidence: string;
  critical?: Matrix | null;
  arbiterError?: boolean | null;
  overturned?: boolean | null;
  costMicroUsd?: number | null;
  roles?: Record<string, boolean | null>;
};
type Grade = {
  gradedAt:string;
  trialHash:string;
  panel?:ReturnType<typeof pairedReview>["panel"];
  benchmarkHash: string;
  source: string;
  reviewer: string;
  kind: "exact" | "checklist" | "expert";
  referenceHash: string;
  labels: Record<string, Label>;
  judgeCostMicroUsd?: number | null;
};
type ReviewItem = {
  token: string;
  answer: string;
  answerSha256: string;
  work: { token: string; role: string; findings: unknown }[];
};
function loadTrial(dir: string) {
  const events=readTrial(dir);
  if (events.at(-1)?.state !== "completed") throw new Error("Only completed trials can be graded.");
  const b = json<BenchmarkResult>(join(dir, "benchmark.json"));
  if(b.provenance?.study && (events[0].state!=="planned" || !events.some(e=>e.state==="attempted") ||
      events.filter(e=>e.state==="completed").length!==1 ||
      events.some((e,i)=>i>0 && Date.parse(e.at)<Date.parse(events[i-1].at))))
    throw new Error("Incomplete or inconsistent registered trial history.");
  const identity=assertCoverage(join(dir,"dossier"));
  if (!text(readFileSync(join(dir,"dossier","case.md"),"utf8")) ||
      b.provenance?.contentSha256!==identity.contentSha256 || b.provenance?.indexSha256!==identity.indexSha256)
    throw new Error("Missing or changed master dossier.");
  if (!b.contenders.length || new Set(b.contenders.map(c=>c.contenderId)).size!==b.contenders.length)
    throw new Error("Missing or duplicate contender records.");
  if (b.provenance.coverageHash && b.provenance.coverageHash!==digest(join(dir,"coverage.json")))
    throw new Error("The master coverage manifest changed.");
  const meter=b.provenance.usageHash ? usage(dir):undefined;
  if(meter && (b.provenance.usageHash!==sha256(JSON.stringify(meter)) || b.execution?.t3Turns!==meter.turns))
    throw new Error("Changed or incomplete execution ledger.");
  const parent=dirname(dir);
  const split=join(["benchmarks","calibrations"].includes(basename(parent))?dirname(parent):parent,"eval-split.json");
  if (b.provenance.splitHash && b.provenance.splitHash!==(existsSync(split)?digest(split):"absent"))
    throw new Error("Evaluation split or cluster changed after enrollment.");
  const benchmarkHash = digest(join(dir, "benchmark.json"));
  const lock = json<{ benchmarkHash: string; experimentDigest: string; drafts: Record<string, string> }>(
    join(dir, "experiment.json"),
  );
  if (
    !b.allocation ||
    !b.provenance ||
    lock.benchmarkHash !== benchmarkHash ||
    lock.experimentDigest !== b.provenance.experimentDigest
  )
    throw new Error("Missing or changed benchmark seal. Grade a new completed benchmark.");
  if (b.provenance.protocolDigest) {
    const {study,coverageHash,splitHash,claimPolicy,enrollment,protocolDigest}=b.provenance;
    const plan=json(join(dir,"routing.json"));
    const provenance={study,coverageHash,splitHash,claimPolicy,enrollment};
    if(sha256(JSON.stringify({benchmarkId:b.benchmarkId,identity,plan,protocolDigest,provenance}))!==lock.experimentDigest)
      throw new Error("Benchmark plan, roster or dossier changed.");
  }
  const entries = b.contenders
    .map((c) => {
      const id = c.contenderId;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) throw new Error("Unsafe contender ID.");
      const folder = join(dir, "contenders", id);
      const singleModel = c.method === "solo" || c.method === "bo3" || c.method==="independent";
      const files = ["answer.md", "telemetry.json", ...(singleModel ? [] : ["result.json"])];
      if (sha256(JSON.stringify(files.map((f) => digest(join(folder, f))))) !== lock.drafts[id])
        throw new Error("Edited answer or telemetry. Cannot adjudicate this benchmark.");
      const answer = readFileSync(join(folder, "answer.md"), "utf8").trim();
      const t = json<RunTelemetry>(join(folder, "telemetry.json"));
      const result = singleModel ? undefined : json<AnyResult>(join(folder, "result.json"));
      const token = sha256(JSON.stringify([benchmarkHash, id])).slice(0, 20);
      const people = t.seats
        .filter((s) => s.turnsSucceeded > 0 && !s.wasReplaced)
        .map((seat) => {
          const alias = sha256(JSON.stringify([token, seat.seatId])).slice(0, 20);
          const arbiter = result?.mode === "tribunal" && result.arbiter.id === seat.seatId;
          const findings =
            result?.mode === "tribunal"
              ? result.issues
                  .filter((i) => arbiter || i.authorSeat === seat.seatId)
                  .map((i) => ({
                    claim: i.claim,
                    quote: i.quote,
                    remedy: i.currentRemedy,
                    ruling: arbiter ? i.adjudication : undefined,
                  }))
              : (result?.others.find((o) => o.seat === seat.seatId)?.answer ?? (seat.isWinner ? answer : undefined));
          return { seat, arbiter, item: { token: alias, role: seat.roleKey, findings } };
        })
        .sort((x, y) => x.item.token.localeCompare(y.item.token));
      const item: ReviewItem = { token, answer, answerSha256: sha256(answer), work: people.map((p) => p.item) };
      return { c, item, t, people, result };
    })
    .sort((x, y) => x.item.token.localeCompare(y.item.token));
  if(b.provenance.usageHash) verifyArchive(dir);
  return { b, entries, benchmarkHash, meter, events, trialHash:digest(join(dir,"trial.json")) };
}

type Trial = ReturnType<typeof loadTrial>;
function validate(trial: Trial, g: Grade) {
  if ((g.trialHash && g.trialHash!==trial.trialHash) || (trial.b.provenance?.study &&
      (!g.trialHash || !Number.isFinite(Date.parse(g.gradedAt)) || Date.parse(g.gradedAt)<Date.parse(trial.events.at(-1)!.at))))
    throw new Error("Trial history or adjudication time changed.");
  if (
    g.benchmarkHash !== trial.benchmarkHash ||
    !["expert", "exact", "checklist"].includes(g.kind) ||
    !text(g.source) ||
    !text(g.reviewer) ||
    !/^[a-f0-9]{64}$/.test(g.referenceHash) ||
    !g.labels ||
    Object.keys(g.labels).length !== trial.entries.length ||
    (g.judgeCostMicroUsd != null && !integer(g.judgeCostMicroUsd))
  )
    throw new Error("Invalid or incomplete adjudication.");
  let totals: string | undefined;
  for (const { c, item } of trial.entries) {
    const row = g.labels[item.token];
    if (
      !row ||
      typeof row.correct !== "boolean" ||
      !text(row.evidence) ||
      (row.costMicroUsd != null && !integer(row.costMicroUsd))
    )
      throw new Error("Every entry needs a Boolean verdict and evidence. Costs use integer micro-USD.");
    for (const v of [row.arbiterError, row.overturned])
      if (v != null && (typeof v !== "boolean" || c.method !== "tribunal"))
        throw new Error("Only tribunal answers have arbiter outcomes.");
    if (row.roles != null && (typeof row.roles !== "object" || Array.isArray(row.roles)))
      throw new Error("Invalid role grades.");
    if (
      row.roles &&
      Object.entries(row.roles).some(
        ([id, value]) => !item.work.some((w) => w.token === id) || (value !== null && typeof value !== "boolean"),
      )
    )
      throw new Error("Unknown participant or invalid role grade.");
    if (row.critical != null) {
      const { tp, fn, fp, tn } = row.critical;
      if (![tp, fn, fp, tn, tp + fn, fp + tn].every(integer))
        throw new Error("Critical counts need non-negative integer tp, fn, fp and tn.");
      const key = JSON.stringify([tp + fn, fp + tn]);
      if (totals && totals !== key)
        throw new Error("Use the same positive and negative reference checks for all answers.");
      totals = key;
    }
  }
}

export function gradeTrial(dir: string, key?: string, review?: string, checklist?: string, options:ReviewOptions={}) {
  const trial = loadTrial(dir);
  const { b, entries, benchmarkHash } = trial;
  const contentSha256 = b.provenance!.contentSha256;
  const path = join(dir, "adjudication.json");
  if (existsSync(path)) throw new Error("A grade is already recorded. Existing evaluations are immutable.");
  const supplied = [key, review, checklist].filter(Boolean);
  const paired=!!(options.second||options.adjudication||options.rubric);
  if (paired && !review) throw new Error("Use --review with --second-review and --rubric.");
  if (supplied.length === 0) {
    const template = join(dir, "review-template.json");
    if (!existsSync(template))
      writeFileSync(
        template,
        JSON.stringify(
          {
            benchmarkHash,
            contentSha256,
            source: "",
            reviewer: "",
            independent: false,
            qualified:false, minutes:null, rubricHash:"",
            judgeCostMicroUsd: null,
            items: entries.map(({ item }) => ({
              token:item.token,answer:item.answer,answerSha256:item.answerSha256,work:[],
              correct: null, severeEscape:null, escalated:null, positives:[],
              evidence: "",
              critical: null,
              arbiterError: null,
              overturned: null,
              costMicroUsd: null,
              roles: {},
            })),
          },
          null,
          2,
        ),
        { flag: "wx", mode: 0o600 },
      );
    return {
      template,
      contentSha256,
      instructions: "Fill a copy and pass --review, or supply --checklist <manifest.json> or --key <exact.json>.",
    };
  }
  if (supplied.length > 1) throw new Error("Use one grading source per trial (--review, --checklist, or --key).");
  const raw = readFileSync(supplied[0]!, "utf8");
  type Input = Pick<Grade, "source" | "reviewer" | "judgeCostMicroUsd" | "benchmarkHash"> & {
    contentSha256: string;
    independent: boolean;
    expected?: string;
    items?: (ReviewItem & Label)[];
  };
  const data: Input = JSON.parse(raw);
  if (data.contentSha256 !== contentSha256 || data.independent !== true)
    throw new Error("Require independent reference and matching dossier contentSha256.");
  const g: Grade = {
    benchmarkHash,gradedAt:new Date().toISOString(),trialHash:trial.trialHash,
    kind: key ? "exact" : checklist ? "checklist" : "expert",
    source: data.source,
    reviewer: data.reviewer,
    referenceHash: sha256(raw),
    labels: {},
    judgeCostMicroUsd: data.judgeCostMicroUsd,
  };
  if (paired) {
    Object.assign(g,pairedReview(review!,options,benchmarkHash,contentSha256,entries.map(e=>e.item)));
  } else if (key) {
    if (!text(data.expected)) throw new Error("An exact reference needs a nonempty expected string.");
    for (const { item } of entries)
      g.labels[item.token] = {
        correct: item.answer === data.expected!.trim(),
        evidence: "Exact trimmed text comparison",
      };
  } else if (checklist) {
    const manifest = JSON.parse(raw) as ChecklistManifest;
    const taskPath = join(dir, "dossier", "case.md");
    const taskText = readFileSync(taskPath, "utf8");
    for (const { item, result } of entries) {
      g.labels[item.token] = evaluateContenderChecklist({
        manifest,
        answer: item.answer,
        taskText,
        result,
      });
    }
  } else {
    if (data.benchmarkHash !== benchmarkHash || !Array.isArray(data.items) || data.items.length !== entries.length)
      throw new Error("Incomplete review or mismatched benchmark.");
    for (const { item } of entries) {
      const observed = data.items.find((i) => i.token === item.token);
      if (
        !observed ||
        observed.answer !== item.answer ||
        observed.answerSha256 !== item.answerSha256 ||
        !isDeepStrictEqual(observed.work, [])
      )
        throw new Error("Edited review evidence or missing entry.");
      const { correct, evidence, critical, arbiterError, overturned, costMicroUsd, roles } = observed;
      g.labels[item.token] = { correct, evidence, critical, arbiterError, overturned, costMicroUsd, roles };
    }
  }
  if(trial.meter?.costMicroUsd!=null) {
    const cost=(id:string)=>{
      const rows=trial.meter!.rows.filter(r=>r.contender===id);
      if(!rows.length) throw new Error("Missing metered arm "+id);
      return rows.reduce((sum,r)=>sum+r.receipt!.costMicroUsd,0);
    };
    for (const {c,item} of entries) g.labels[item.token].costMicroUsd=cost(c.contenderId);
    g.judgeCostMicroUsd=cost("controller");
  }
  if(b.provenance?.study && !g.panel) throw new Error("Confirmatory grading requires two independent reviews against a frozen rubric.");
  validate(trial, g);
  const gradeHash = sha256(JSON.stringify(g));
  writeFileSync(path, JSON.stringify({ ...g, gradeHash }, null, 2), { flag: "wx", mode: 0o600 });
  return { path, ...(g.panel?{agreement:g.panel.agreement}:{}), reviewed: entries.length, correct: Object.values(g.labels).filter((l) => l.correct).length };
}

// Disclose process evidence only once the answer-only grade is immutable.
type ProcessGrade={gradeHash:string; reviewer:string;independent:boolean; rows:{
  token:string; role:string; findings:unknown; success:boolean|null; evidence:string;
}[]};
function processLabels(t:Trial,g:Grade,file:string) {
  const form=json<ProcessGrade>(file);
  const people=t.entries.flatMap(e=>e.item.work);
  if(form.gradeHash!==sha256(JSON.stringify(g))||!text(form.reviewer)||form.independent!==true||
      !Array.isArray(form.rows)||form.rows.length!==people.length)
    throw new Error("Missing independent process grade or changed primary grade.");
  const labels=new Map<string,boolean|null>();
  for(const p of people) {
    const row=form.rows.find(r=>r.token===p.token);
    if(!row||row.role!==p.role||!isDeepStrictEqual(row.findings,p.findings)||
      (row.success!==null && (typeof row.success!=="boolean"||!text(row.evidence)||p.findings==null)))
      throw new Error("Missing or changed process evidence.");
    labels.set(row.token,row.success);
  }
  return {form,labels};
}
export function gradeRoles(dir:string,file?:string) {
  const t=loadTrial(dir);
  const frozen=join(dir,"adjudication.json");
  if(!existsSync(frozen)) throw new Error("Freeze answer grades before disclosing roles.");
  const {gradeHash,...g}=json<Grade & {gradeHash:string}>(frozen);
  if(sha256(JSON.stringify(g))!==gradeHash||g.kind!=="expert") throw new Error("Requires a frozen expert grade.");
  validate(t,g);
  const record=join(dir,"process-review.json");
  if(existsSync(record)) throw new Error("Process grades already recorded.");
  if(!file){
    const template=join(dir,"process-template.json");
    const rows=t.entries.flatMap(e=>e.item.work.map(item=>({...item,success:null,evidence:""})));
    if(!existsSync(template))writeFileSync(template,JSON.stringify({gradeHash,reviewer:"",independent:false,rows},null,2),{flag:"wx",mode:0o600});
    return {template};
  }
  const {form}=processLabels(t,g,file);
  writeFileSync(record,JSON.stringify({...form,digest:sha256(JSON.stringify(form))},null,2),{flag:"wx",mode:0o600});
  return {record,graded:form.rows.filter(r=>r.success!=null).length};
}

export type Outcome = {
  benchmark: string;
  started: string;
  dossier: string;
  domain: string;
  group: string;
  row: number;
  method: string;
  policy: string;
  id: string;
  kind: string;
  grade?: Label;
  eligible?: boolean;
  independentlyReviewed?:boolean;
  timeToGradeMs?:number;
  referenceHash?:string;
  agreement?:ReturnType<typeof pairedReview>["panel"]["agreement"];
  reviewerMinutes?:number;
  metered?:boolean;
  judgeCost?: number | null;
  score: number;
  digest: string;
  ratings: string;
  people: { role: string; instance: string; model: string; family: string; success: boolean | null }[];
};
const ratings = (d?: Decision) => JSON.stringify([d?.risk, d?.responsibility, d?.difficulty]);
export function outcomes(dir: string): Outcome[] {
  const trial = loadTrial(dir);
  const { b, entries } = trial;
  const a = b.allocation!,
    path = join(dir, "adjudication.json");
  let g: Grade | undefined;
  if (existsSync(path)) {
    const { gradeHash, ...record } = json<Grade & { gradeHash: string }>(path);
    if (sha256(JSON.stringify(record)) !== gradeHash) throw new Error("Changed adjudication.");
    validate(trial, record);
    g = record;
  }
  const processFile=join(dir,"process-review.json");
  let processGrades=new Map<string,boolean|null>();
  if(existsSync(processFile)) {
    const {digest,...form}=json<ProcessGrade & {digest:string}>(processFile);
    if(!g || sha256(JSON.stringify(form))!==digest) throw new Error("Changed process grade.");
    processGrades=processLabels(trial,g,processFile).labels;
  }
  return entries.map(({ c, item, people, t }) => {
    const grade = g?.labels[item.token];
    return {
      benchmark: b.benchmarkId,
      started: b.startedAtIso,
      dossier: b.provenance!.contentSha256,
      group: a.group,
      row: a.index,
      policy: a.policy,
      domain: b.preset ?? "custom",
      method: c.method,
      id: c.contenderId,
      kind: g?.kind ?? "ungraded",
      grade,
      timeToGradeMs:g?.gradedAt?Date.parse(g.gradedAt)-Date.parse(trial.events[0].at):undefined,
      referenceHash:g?.referenceHash,
      independentlyReviewed:!!g?.panel,agreement:g?.panel?.agreement,
      reviewerMinutes:g?.panel?.forms.reduce((sum,r)=>sum+r.minutes,0),
      metered:trial.meter?.costMicroUsd!=null,
      eligible: b.diagnostics?.hold===false && !grade?.severeEscape && (c.eligibility==="eligible" ||
        (c.eligibility==="review" && !!g?.panel && !!grade?.requiredHandoff && !!grade.escalated && grade.correct)) ,
      judgeCost: g?.judgeCostMicroUsd,
      score: c.rawMeanScore,
      digest: item.answerSha256,
      ratings: ratings(t.routing),
      people: people.map(({ seat, item: work, arbiter }) => ({
        role: seat.roleKey,
        instance: seat.providerInstance,
        model: seat.model,
        family: seat.modelFamily,
        success:
          c.method === "solo" || c.method === "bo3"
            ? (grade?.correct ?? null)
            : (processGrades.get(work.token) ?? grade?.roles?.[work.token] ?? (arbiter && grade?.arbiterError != null ? !grade.arbiterError : null)),
      })),
    };
  });
}

export function wilson95(success: number, n: number) {
  if (!n) return [null, null] as const;
  const z = 1.959963984540054,
    p = success / n,
    z2 = z * z;
  const center = (p + z2 / (2 * n)) / (1 + z2 / n);
  const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return [Math.max(0, center - margin), Math.min(1, center + margin)] as const;
}

function groups<T>(items: T[], key: (v: T) => unknown) {
  const result = new Map<string, T[]>();
  for (const x of items) {
    const k = JSON.stringify(key(x));
    if (!result.has(k)) result.set(k, []);
    result.get(k)!.push(x);
  }
  return [...result.values()];
}
const byTime = (x: Outcome, y: Outcome) =>
  x.started.localeCompare(y.started) || x.benchmark.localeCompare(y.benchmark) || x.id.localeCompare(y.id);
const roleSamples = (data: Outcome[]) =>
  data.flatMap((o) =>
    [...o.people]
      .sort((a, b) => a.role.localeCompare(b.role) || a.instance.localeCompare(b.instance) || a.model.localeCompare(b.model))
      .map((p) => ({ o, p })),
  );
type Cell = string | number | boolean | null;
type Add = (sheet: string, file: string, headers: string[], rows: Cell[][]) => void;
const ratio = (yes: number, n: number) => (n ? yes / n : null);
const flags = (values: (boolean | undefined | null)[]) => {
  const n = values.filter((x) => x != null).length,
    yes = values.filter(Boolean).length;
  return [yes, n, ratio(yes, n), ...wilson95(yes, n)];
};
const header = (name: string) => ["_count", "_n", "_fraction", "_lower95", "_upper95"].map((h) => name + h);
export function exportOutcomes(data: Outcome[], add: Add) {
  data.sort(byTime);
  const roles = roleSamples(data);
  add(
    "Roles",
    "all-roles.csv",
    [
      "benchmark",
      "domain",
      "method",
      "contender",
      "policy",
      "row",
      "instance",
      "family",
      "model",
      "role",
      "source",
      "role_success",
    ],
    roles.map(({ o, p }) => [
      o.benchmark,
      o.domain,
      o.method,
      o.id,
      o.policy,
      o.row,
      p.instance,
      p.family,
      p.model,
      p.role,
      o.kind,
      p.success,
    ]),
  );
  const roleKey = ({ o, p }: (typeof roles)[number]) => [
    o.domain,
    o.method,
    o.ratings,
    p.instance,
    p.family,
    p.model,
    p.role,
    o.kind,
  ];
  add(
    "RolePerformance",
    "role-performance.csv",
    [
      "domain",
      "method",
      "risk_responsibility_difficulty",
      "instance",
      "family",
      "model",
      "role",
      "source",
      "attempts",
      "dossiers",
      ...header("success"),
    ],
    groups(roles, roleKey).map((xs) => {
      const first = groups(xs, (x) => x.o.dossier).map((group) => group[0]);
      return [...roleKey(xs[0]), xs.length, first.length, ...flags(first.map((x) => x.p.success))];
    }),
  );
  add(
    "Outcomes",
    "all-outcomes.csv",
    [
      "benchmark",
      "dossier",
      "domain",
      "method",
      "contender",
      "row",
      "source",
      "answer_sha256",
      "time_to_grade_ms","eligible","independently_reviewed","metered","safe_success","severe_escape","required_handoff","escalated",
      "correct",
      "arbiter_error",
      "overturned",
      "tp",
      "fn",
      "fp",
      "tn",
      "production_cost_micro_usd",
    ],
    data.map((o) => {
      const c = o.grade?.critical;
      return [
        o.benchmark,
        o.dossier,
        o.domain,
        o.method,
        o.id,
        o.row,
        o.kind,
        o.digest,
        o.timeToGradeMs??null,o.eligible??null,o.independentlyReviewed??null,o.metered??null,
        o.grade && o.independentlyReviewed ? !!(o.eligible && o.grade.correct) : null,
        o.grade?.severeEscape??null,o.grade?.requiredHandoff??null,o.grade?.escalated??null,
        o.grade?.correct ?? null,
        o.grade?.arbiterError ?? null,
        o.grade?.overturned ?? null,
        c?.tp ?? null,
        c?.fn ?? null,
        c?.fp ?? null,
        c?.tn ?? null,
        o.grade?.costMicroUsd ?? null,
      ];
    }),
  );
  const key = (o: Outcome) => [o.domain, o.group, o.ratings, o.id, o.kind];
  add(
    "Accuracy",
    "accuracy.csv",
    [
      "domain",
      "group",
      "risk_responsibility_difficulty",
      "contender",
      "source",
      "attempts",
      "dossiers",
      ...header("correct"),
      ...header("arbiter_error"),
      ...header("overturned"),
      "critical_detected",
      "critical_present",
      "detection_fraction",
      "false_positives",
      "negative_checks",
      "false_positive_fraction",
      "production_cost_micro_usd",
      "production_usd_per_correct",
    ],
    groups(data, key).map((xs) => {
      const first = groups(xs, (x) => x.dossier).map((group) => group[0]);
      const grades = first.flatMap((x) => (x.grade ? [x.grade] : []));
      const sum = (k: keyof Matrix) => grades.reduce((n, g) => n + (g.critical?.[k] ?? 0), 0);
      const hits = sum("tp"),
        pos = hits + sum("fn"),
        fp = sum("fp"),
        neg = fp + sum("tn");
      const cost =
        grades.length && grades.every((g) => g.costMicroUsd != null)
          ? grades.reduce((n, g) => n + g.costMicroUsd!, 0)
          : null;
      if (cost != null && !integer(cost)) throw new Error("Cost exceeds exact integer range");
      const correct = grades.filter((g) => g.correct).length;
      return [
        ...key(xs[0]),
        xs.length,
        first.length,
        ...flags(grades.map((g) => g.correct)),
        ...flags(grades.map((g) => g.arbiterError)),
        ...flags(grades.map((g) => g.overturned)),
        hits,
        pos,
        ratio(hits, pos),
        fp,
        neg,
        ratio(fp, neg),
        cost,
        cost != null && correct ? cost / 1e6 / correct : null,
      ];
    }),
  );
  add("ReviewAgreement","review-agreement.csv",["benchmark","answers","agree_positive","agree_negative","discordant",
    "agreement","positive_agreement","negative_agreement","adjudication_rate","reviewer_minutes"],
    groups(data.filter(o=>!!o.agreement),o=>o.benchmark).map(([o])=>{
      const a=o.agreement!;
      return [o.benchmark,a.n,a.yes,a.no,a.discordant,a.agreement,a.positive,a.negative,a.adjudicationRate,o.reviewerMinutes??null];
    }));
  add(
    "TrialCosts",
    "trial-costs.csv",
    ["benchmark", "source", "judge_micro_usd", "production_micro_usd", "graded_correct", "total_usd_per_correct","safe_successes","measured_production_usd_per_safe_success"],
    groups(data, (x) => x.benchmark).map((xs) => {
      const o = xs[0],
        judge = o.judgeCost;
      const cost = xs.every((x) => x.grade?.costMicroUsd != null)
        ? xs.reduce((s, x) => s + x.grade!.costMicroUsd!, 0)
        : null;
      const correct = o.grade ? xs.filter((x) => x.grade!.correct).length : null;
      const safe=o.independentlyReviewed?xs.filter(x=>x.eligible && x.grade?.correct).length:null;
      if (cost != null && !integer(cost + (judge ?? 0))) throw new Error("Cost exceeds exact integer range");
      return [
        o.benchmark,
        o.kind,
        judge ?? null,
        cost,
        correct,
        correct && cost != null && judge != null ? (cost + judge) / 1e6 / correct : null,
        safe,safe && cost!=null && xs.every(x=>x.metered)?cost/1e6/safe:null,
      ];
    }),
  );
  const lineupKey = (o: Outcome) =>
    JSON.stringify(
      [...o.people]
        .map((p) => [p.role, p.instance, p.model] as const)
        .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]) || a[2].localeCompare(b[2])),
    );
  const deltas: Cell[][] = [];
  for (const trials of groups(data, (o) => [o.dossier, o.group, o.id, o.kind])) {
    const base = trials[0];
    const baseLineup = lineupKey(base);
    for (const other of trials.slice(1)) {
      if (lineupKey(other) === baseLineup) continue;
      deltas.push([
        base.dossier,
        base.id,
        base.benchmark,
        other.benchmark,
        base.row,
        other.row,
        Math.round((other.score - base.score) * 100) / 100,
        base.grade && other.grade ? Number(other.grade.correct) - Number(base.grade.correct) : null,
      ]);
    }
  }
  add(
    "RotationEffects",
    "rotation-effects.csv",
    ["dossier", "contender", "baseline", "repeat", "baseline_row", "repeat_row", "panel_score_delta", "correct_delta"],
    deltas,
  );
}

// A recommendation is visible only. The live schedule always remains balanced.
export function shadowRoles(
  root: string,
  exclude: string,
  domain: string,
  mode: string,
  decision: Decision,
  seats: Seat[],
  roles?: Record<string, RoleSpec>,
  arbiter?: Seat,
  pool?: Seat[],
): NonNullable<Allocation["shadow"]> {
  const dirs = (path: string) =>
    existsSync(path)
      ? readdirSync(path, { withFileTypes: true })
          .filter((x) => x.isDirectory())
          .map((x) => join(path, x.name))
      : [];
  const data: Outcome[] = [];
  for (const folder of dirs(join(root, "cases")).filter(allowsLearning))
    for (const dir of dirs(join(folder, "benchmarks"))) {
      if (!existsSync(join(dir, "adjudication.json"))) continue;
      try {
        data.push(
          ...outcomes(dir).filter(
            (o) =>
              o.dossier !== exclude &&
              o.domain === domain &&
              o.method === mode &&
              o.ratings === ratings(decision) &&
              o.kind === "expert",
          ),
        );
      } catch {
        console.warn("Ignoring invalid adjudication in " + dir);
      }
    }
  return proposeLineup(data, seats, roles, arbiter, pool);
}

export function proposeLineup(
  data: Outcome[],
  seats: Seat[],
  roles?: Record<string, RoleSpec>,
  arbiter?: Seat,
  pool?: Seat[],
): NonNullable<Allocation["shadow"]> {
  const samples = roleSamples(data.sort(byTime));
  const seen = new Set<string>();
  const candidates = [...seats, ...(arbiter ? [arbiter] : []), ...(pool ?? [])].filter((s) => {
    const key = `${s.instance}\0${s.model}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const slots = [
    ...seats.map((s) => roles?.[s.id]?.key ?? roles?.[s.id]?.title ?? "generalist"),
    ...(arbiter ? ["arbiter"] : []),
  ];
  const proposals = slots.map((role) =>
    candidates.flatMap((s) => {
      const relevant = samples.filter(({ p }) => p.instance === s.instance && p.model === s.model && p.role === role);
      const unique = groups(relevant, (x) => x.o.dossier).map((g) => g[0].p);
      if (unique.length < MIN_CASES || unique.some((x) => x.success == null)) return [];
      const lower95 = wilson95(unique.filter((x) => x.success).length, unique.length)[0]!;
      return [{ role, instance: s.instance, model: s.model, family: unique[0].family, cases: unique.length, lower95 }];
    }),
  );
  type Pick = (typeof proposals)[number];
  let best: Pick = [],
    bestScore = -1;
  function search(chosen: Pick, score: number) {
    if (chosen.length === slots.length) {
      if (score > bestScore) {
        best = [...chosen];
        bestScore = score;
      }
      return;
    }
    for (const p of proposals[chosen.length])
      if (p.family !== "other" && !chosen.some((c) => c.family === p.family)) search([...chosen, p], score + p.lower95);
  }
  search([], 0);
  return {
    source:
      "Shadow only. First independent expert role grades on at least " +
      MIN_CASES +
      " other dossiers per slot. No live effect.",
    proposals: best,
  };
}
