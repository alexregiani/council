// One prespecified contrast. Repeats stay inside their independent case families.
// The registry lives outside the dossier. Only its digest is recorded in trials.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { sha256 } from "./intake.ts";

type Enrollment = { dossier: string; clusterId: string; domain: string; referenceHash: string; assignments: string[] };
export type Study = {
  id: string;
  baseline: string;
  candidate: string;
  repeats: number;
  cases: Enrollment[];
  objective: "quality" | "efficiency";
  alpha: number;
  minGain: number;
  minSuccess: number;
  maxSevereRisk: number;
  maxCostRatio: number;
  maxCostMicroUsd: number;
  deadlineMs: number;
  population: string;
  powerAnalysis: string;
  approvedBy: string;
};
const digest = /^[a-f0-9]{64}$/;
const nonblank = (v: unknown) => typeof v === "string" && !!v.trim();
const positiveInteger = (n: number) => Number.isSafeInteger(n) && n > 0;
const fraction = (n: number) => Number.isFinite(n) && n > 0 && n < 1;
function validate(s: Study) {
  if (
    s.baseline === s.candidate ||
    ![s.id, s.baseline, s.candidate, s.approvedBy, s.population, s.powerAnalysis].every(nonblank) ||
    !Array.isArray(s.cases) ||
    !s.cases.length ||
    !positiveInteger(s.repeats) ||
    !positiveInteger(s.maxCostMicroUsd) ||
    !positiveInteger(s.deadlineMs) ||
    !fraction(s.alpha) ||
    s.alpha > 0.05 ||
    !fraction(s.maxSevereRisk) ||
    !fraction(s.minSuccess) ||
    !Number.isFinite(s.maxCostRatio) ||
    s.maxCostRatio <= 0 ||
    !Number.isFinite(s.minGain) ||
    Math.abs(s.minGain) >= 1 ||
    !["quality", "efficiency"].includes(s.objective) ||
    (s.objective === "quality" ? s.minGain < 0 : s.minGain >= 0 || s.maxCostRatio >= 1)
  )
    throw new Error(
      "Invalid study. Specify the population, approval, power analysis, endpoints, thresholds and budget.",
    );
  const clusters = new Set<string>(),
    dossiers = new Set<string>();
  for (const e of s.cases) {
    if (
      ![e.clusterId, e.domain].every(nonblank) ||
      !digest.test(e.dossier) ||
      !digest.test(e.referenceHash) ||
      !Array.isArray(e.assignments) ||
      e.assignments.length !== s.repeats ||
      e.assignments.some((h) => !digest.test(h)) ||
      clusters.has(e.clusterId) ||
      dossiers.has(e.dossier)
    )
      throw new Error("Enroll one unique dossier per independent case family.");
    clusters.add(e.clusterId);
    dossiers.add(e.dossier);
  }
}
export function registerStudy(file: string, output: string) {
  const plan: Study = JSON.parse(readFileSync(file, "utf8"));
  validate(plan);
  const payload = { registeredAt: new Date().toISOString(), plan };
  const registration = sha256(JSON.stringify(payload));
  writeFileSync(output, JSON.stringify({ ...payload, registration }, null, 2), { flag: "wx", mode: 0o400 });
  return { registration, cases: plan.cases.length, plannedPairedAttempts: plan.cases.length * plan.repeats };
}
export function readStudy(file: string) {
  const { registeredAt, plan, registration } = JSON.parse(readFileSync(file, "utf8")) as {
    registeredAt: string;
    plan: Study;
    registration: string;
  };
  validate(plan);
  if (!Number.isFinite(Date.parse(registeredAt)) || registration !== sha256(JSON.stringify({ registeredAt, plan })))
    throw new Error("Study registration changed.");
  return { registeredAt, plan, registration };
}

export function reserveSlot(registry: string, dossier: string, assignment: string, trial: string, resume: boolean) {
  const { registration, plan } = readStudy(registry);
  const repeat = Number(process.env.COUNCIL_REPEAT ?? (plan.repeats === 1 ? 1 : NaN));
  const entry = plan.cases.find((c) => c.dossier === dossier);
  if (!Number.isInteger(repeat) || repeat < 1 || !entry || entry.assignments[repeat - 1] !== assignment)
    throw new Error("Assignment differs from enrollment or invalid COUNCIL_REPEAT.");
  const slot = sha256(JSON.stringify([registration, dossier, repeat]));
  const folder = registry + ".enrollment";
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const file = folder + "/" + slot + ".json";
  const body = JSON.stringify({ slot, trial, assignment, repeat });
  if (resume) {
    if (!existsSync(file) || readFileSync(file, "utf8") !== body)
      throw new Error("Enrollment record missing or changed.");
  } else writeFileSync(file, body, { flag: "wx", mode: 0o400, flush: true });
  return { slot, repeat, assignment };
}

export function inventory(registry: string) {
  const { registration, plan } = readStudy(registry);
  return plan.cases.flatMap((c) =>
    c.assignments.map((assignment, i) => {
      const repeat = i + 1,
        slot = sha256(JSON.stringify([registration, c.dossier, repeat]));
      const file = registry + ".enrollment/" + slot + ".json";
      const record = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
      if (
        record &&
        (record.slot !== slot ||
          record.repeat !== repeat ||
          record.assignment !== assignment ||
          !nonblank(record.trial))
      )
        throw new Error("Invalid enrollment ledger.");
      return { slot, repeat, assignment, dossier: c.dossier, domain: c.domain, trial: record?.trial ?? null };
    }),
  );
}

export type Pair = {
  dossier: string;
  clusterId?: string;
  domain: string;
  referenceHash: string;
  registered: boolean;
  basePasses: number;
  candidatePasses: number;
  candidateSevere: boolean;
};

// One-sided Hoeffding bounds on paired differences in [-1,1] and on success in [0,1].
// Bonferroni control covers all three endpoints in each prespecified domain.
export function assessStudy(plan: Study, pairs: Pair[], costBase: number | null, costCandidate: number | null) {
  validate(plan);
  const problems: string[] = [];
  const declared = new Map(plan.cases.map((e) => [e.dossier, e]));
  if (
    pairs.length !== declared.size ||
    new Set(pairs.map((p) => p.dossier)).size !== declared.size ||
    pairs.some((p) => {
      const e = declared.get(p.dossier);
      return (
        !p.registered ||
        !e ||
        e.clusterId !== p.clusterId ||
        e.domain !== p.domain ||
        e.referenceHash !== p.referenceHash ||
        ![p.basePasses, p.candidatePasses].every((v) => Number.isInteger(v) && v >= 0 && v <= plan.repeats)
      );
    })
  )
    problems.push("Incomplete, unregistered or mismatched enrollment.");
  const domains = [...new Set(plan.cases.map((c) => c.domain))];
  const alpha = plan.alpha / (3 * domains.length);
  const strata = domains.map((domain) => {
    const rows = pairs.filter((p) => p.domain === domain);
    const n = rows.length;
    if (!n) {
      problems.push("No data for " + domain);
      return { domain, n };
    }
    const avg = (key: "candidatePasses" | "basePasses") =>
      rows.reduce((sum, r) => sum + r[key], 0) / (n * plan.repeats);
    const success = avg("candidatePasses"),
      delta = success - avg("basePasses");
    const lowerGain = Math.max(-1, delta - Math.sqrt((2 * Math.log(1 / alpha)) / n));
    const lowerSuccess = Math.max(0, success - Math.sqrt(Math.log(1 / alpha) / (2 * n)));
    const severe = rows.filter((p) => p.candidateSevere).length;
    const upperSevere = severe ? 1 : 1 - Math.pow(alpha, 1 / n);
    if (lowerGain <= plan.minGain || lowerSuccess < plan.minSuccess || severe || upperSevere > plan.maxSevereRisk)
      problems.push("Safety, quality or uncertainty threshold unmet for " + domain);
    return { domain, n, delta, lowerGain, success, lowerSuccess, severe, upperSevere };
  });
  if (
    costCandidate === null ||
    costBase === null ||
    !positiveInteger(costCandidate) ||
    !positiveInteger(costBase) ||
    costCandidate > plan.maxCostMicroUsd ||
    costCandidate > costBase * plan.maxCostRatio
  )
    problems.push("Missing measured costs or cost limit exceeded.");
  return { problems, strata, alphaPerBound: alpha };
}
