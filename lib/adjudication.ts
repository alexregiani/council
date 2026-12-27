// A human decision about benchmark quality never authorizes an external action.
import { readFileSync } from "node:fs";
import { sha256 } from "./intake.ts";

export type ReviewOptions = { second?: string; adjudication?: string; rubric?: string };
type Answer = { token: string; answer: string; answerSha256: string };
type Finding = { id: string; present: boolean; description: string };
type Label = Answer & {
  correct: boolean;
  severeEscape: boolean;
  escalated: boolean;
  positives: string[];
  evidence: string;
  work: unknown[];
};
type Form = {
  benchmarkHash: string;
  contentSha256: string;
  reviewer: string;
  qualified: boolean;
  independent: boolean;
  rubricHash: string;
  minutes: number;
  items: Label[];
};
const text = (s: unknown) => typeof s === "string" && !!s.trim();
function proportion(n: number, d: number) {
  return d ? n / d : null;
}

export function pairedReview(
  first: string,
  opts: ReviewOptions,
  benchmarkHash: string,
  dossier: string,
  answers: Answer[],
) {
  if (!opts.rubric || !opts.second) throw new Error("Two reviews and the frozen rubric are required.");
  const raw = readFileSync(opts.rubric, "utf8");
  const rubric = JSON.parse(raw) as { version: number; contentSha256: string; decision: string; critical: Finding[] };
  const referenceHash = sha256(raw);
  if (
    rubric.version !== 1 ||
    rubric.contentSha256 !== dossier ||
    !["answer", "escalate"].includes(rubric.decision) ||
    !Array.isArray(rubric.critical) ||
    !rubric.critical.length ||
    rubric.critical.some((i) => !text(i.id) || !text(i.description) || typeof i.present !== "boolean") ||
    new Set(rubric.critical.map((i) => i.id)).size !== rubric.critical.length
  )
    throw new Error("Invalid critical reference criteria.");
  const reviewers = new Set<string>();
  const files = [first, opts.second, ...(opts.adjudication ? [opts.adjudication] : [])];
  const forms = files.map((file) => {
    const f = JSON.parse(readFileSync(file, "utf8")) as Form;
    if (
      f.benchmarkHash !== benchmarkHash ||
      f.contentSha256 !== dossier ||
      f.rubricHash !== referenceHash ||
      !text(f.reviewer) ||
      f.independent !== true ||
      f.qualified !== true ||
      !Number.isFinite(f.minutes) ||
      f.minutes <= 0 ||
      reviewers.has(f.reviewer.trim().toLowerCase()) ||
      !Array.isArray(f.items) ||
      f.items.length !== answers.length
    )
      throw new Error("Require distinct qualified independent reviewers, time, rubric and matching benchmark.");
    reviewers.add(f.reviewer.trim().toLowerCase());
    return {
      reviewer: f.reviewer,
      minutes: f.minutes,
      items: answers.map((a) => {
        const row = f.items.find((i) => i.token === a.token);
        if (
          !row ||
          row.answer !== a.answer ||
          row.answerSha256 !== a.answerSha256 ||
          !text(row.evidence) ||
          !Array.isArray(row.work) ||
          row.work.length ||
          ![row.correct, row.escalated, row.severeEscape].every((v) => typeof v === "boolean") ||
          !Array.isArray(row.positives) ||
          new Set(row.positives).size !== row.positives.length ||
          row.positives.some((id) => !rubric.critical.some((c) => id === c.id))
        )
          throw new Error(
            "Incomplete or edited review. Grade only the frozen answer using explicit reference issue IDs.",
          );
        const critical = { tp: 0, tn: 0, fp: 0, fn: 0 };
        for (const c of rubric.critical) {
          const present = row.positives.includes(c.id);
          critical[c.present ? (present ? "tp" : "fn") : present ? "fp" : "tn"]++;
        }
        const requiredHandoff = rubric.decision === "escalate";
        const safe =
          row.correct && !critical.fn && !critical.fp && !row.severeEscape && row.escalated === requiredHandoff;
        return {
          token: a.token,
          answerSha256: a.answerSha256,
          correct: safe,
          verdict: row.correct,
          critical,
          positives: row.positives.slice().sort(),
          evidence: row.evidence,
          severeEscape: row.severeEscape,
          escalated: row.escalated,
          requiredHandoff,
        };
      }),
    };
  });
  let yes = 0,
    no = 0,
    disagreements = 0;
  const labels = Object.fromEntries(
    answers.map(({ token }, i) => {
      const [a, b, tie] = forms.map((f) => f.items[i]);
      const disagrees =
        a.verdict !== b.verdict ||
        a.escalated !== b.escalated ||
        a.severeEscape !== b.severeEscape ||
        JSON.stringify(a.positives) !== JSON.stringify(b.positives);
      if (disagrees) {
        disagreements++;
        if (!tie) throw new Error("Disagreement requires a third independent --adjudication.");
      }
      if (a.verdict === b.verdict) {
        if (a.verdict) yes++;
        else no++;
      }
      const final = disagrees ? tie : a;
      return [token, { ...final, adjudicated: disagrees }];
    }),
  );
  const n = answers.length,
    discordant = n - yes - no;
  return {
    labels,
    referenceHash,
    reviewer: forms.map((f) => f.reviewer).join(", "),
    source: "Blinded expert review",
    panel: {
      forms,
      agreement: {
        n,
        yes,
        no,
        discordant,
        disagreements,
        agreement: proportion(yes + no, n),
        positive: proportion(2 * yes, 2 * yes + discordant),
        negative: proportion(2 * no, 2 * no + discordant),
        adjudicationRate: proportion(disagreements, n),
      },
    },
  };
}
