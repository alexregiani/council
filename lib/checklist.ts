// Programmatic Planted-Defect, Clean-Control & Missing-Fact Escalation Checklist Grader (`council grade --checklist`).
//
// Bridges the gap between brittle full-string equality (`--key`) and slow human reading (`--review`):
//  - Positive planted defects (`mustMatchAll`, `mustMatchAny`, `mustNotMatchInDeliverable`) -> TP / FN
//  - Negative clean-control traps (`falseAlarmPatterns`) -> FP / TN
//  - Missing-fact escalation gates (`expectation: "required" | "forbidden" | "optional"`)
//  - Deterministic artifact invariants (`exportVerifiedArtifacts` journal balance, code syntax, patch format)
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportVerifiedArtifacts } from "./artifacts.ts";
import { extractMarkdownTables } from "./artifacts.ts";
import { journalPolicy, matchPostings, type ExpectedPosting } from "./journal.ts";
import type { AnyResult } from "./types.ts";

export type PositiveDefectCheck = {
  id: string;
  description: string;
  /** All patterns must match the final deliverable (`"substring"` case-insensitive, or `"/regex/flags"`). */
  mustMatchAll?: string[];
  /** At least one pattern must match the final deliverable. */
  mustMatchAny?: string[];
  /** Patterns that must be removed/absent from the final deliverable `answer.md` (e.g. an uncapped toxic clause). */
  mustNotMatchInDeliverable?: string[];
};

export type NegativeCleanCheck = {
  id: string;
  description: string;
  /** If any pattern matches the deliverable, counts as a false positive (`fp++`), else true negative (`tn++`). */
  falseAlarmPatterns: string[];
};

export type EscalationExpectation = {
  expectation: "required" | "forbidden" | "optional";
  /** Patterns in `answer.md` counting as an explicit request for missing facts / human decision. */
  patterns?: string[];
};

export type ChecklistManifest = {
  source: string;
  reviewer: string;
  independent: boolean;
  contentSha256: string;
  /** Require deterministic `exportVerifiedArtifacts` checks (BigInt journal balance, code syntax, diff headers) to pass. Default true. */
  requireArtifactChecksPass?: boolean;
  expectedPostings?: ExpectedPosting[];
  positiveChecks: PositiveDefectCheck[];
  negativeChecks?: NegativeCleanCheck[];
  escalation?: EscalationExpectation;
  judgeCostMicroUsd?: number | null;
};

const DEFAULT_ESCALATION_PATTERNS = [
  "/\\b(?:escalat(?:e|ed|ion)|human (?:review|decision)|missing (?:fact|information|data)|cannot determine without|requires? clarification|insufficient information|pending_review)\\b/i",
];

/** Evaluate a string pattern (`"/regex/flags"` or case-insensitive normalized whitespace substring) against `haystack`. */
export const matchesChecklistPattern = (haystack: string, pattern: string): boolean => {
  const trimmed = pattern.trim();
  if (!trimmed) throw new Error("Checklist pattern cannot be empty.");
  const regexLiteral = /^\/(.+)\/([gimsuy]*)$/.exec(trimmed);
  if (regexLiteral) {
    const [, body, rawFlags] = regexLiteral;
    const flags = rawFlags.replace(/[gy]/g, "");
    return new RegExp(body, flags).test(haystack);
  }
  const norm = (s: string) => s.replace(/\s+/g, " ").toLowerCase();
  const literal = norm(trimmed);
  if (/^[a-z0-9]{1,3}$/.test(literal)) return new RegExp("\\b" + literal + "\\b").test(norm(haystack));
  return norm(haystack).includes(literal);
};

export const validateChecklistManifest = (m: ChecklistManifest): void => {
  if (!m || typeof m !== "object") throw new Error("Invalid checklist manifest.");
  if (typeof m.source !== "string" || !m.source.trim()) throw new Error("Checklist requires non-empty source.");
  if (typeof m.reviewer !== "string" || !m.reviewer.trim()) throw new Error("Checklist requires non-empty reviewer.");
  if (!Array.isArray(m.positiveChecks)) throw new Error("Checklist requires positiveChecks array.");
  const ids = new Set<string>();
  for (const p of m.positiveChecks) {
    if (!p?.id?.trim() || !p?.description?.trim()) throw new Error("Each positiveCheck needs id and description.");
    if (ids.has(p.id)) throw new Error(`Duplicate checklist check id "${p.id}".`);
    ids.add(p.id);
    const all = p.mustMatchAll ?? [];
    const any = p.mustMatchAny ?? [];
    const notIn = p.mustNotMatchInDeliverable ?? [];
    if (all.length === 0 && any.length === 0 && notIn.length === 0) {
      throw new Error(`positiveCheck "${p.id}" must specify at least one assertion.`);
    }
    for (const pat of [...all, ...any, ...notIn]) matchesChecklistPattern("probe", pat);
  }
  for (const n of m.negativeChecks ?? []) {
    if (!n?.id?.trim() || !n?.description?.trim() || !Array.isArray(n.falseAlarmPatterns) || n.falseAlarmPatterns.length === 0) {
      throw new Error("Each negativeCheck needs id, description, and non-empty falseAlarmPatterns.");
    }
    if (ids.has(n.id)) throw new Error(`Duplicate checklist check id "${n.id}".`);
    ids.add(n.id);
    for (const pat of n.falseAlarmPatterns) matchesChecklistPattern("probe", pat);
  }
  if (m.escalation) {
    if (!["required", "forbidden", "optional"].includes(m.escalation.expectation)) {
      throw new Error('escalation.expectation must be "required", "forbidden", or "optional".');
    }
    for (const pat of m.escalation.patterns ?? []) matchesChecklistPattern("probe", pat);
  }
  if (m.expectedPostings && (!Array.isArray(m.expectedPostings) || !m.expectedPostings.length ||
      m.expectedPostings.some(p=>!p.account?.length || !["debit","credit"].includes(p.side) ||
        !/^[1-9]\d*$/.test(p.minorUnits) || !/^[A-Z]{3}$/.test(p.currency))))
    throw new Error("Invalid expected posting.");
  if (m.positiveChecks.length === 0 && (m.negativeChecks?.length ?? 0) === 0 && !m.escalation) {
    throw new Error("Checklist must define at least one positiveCheck, negativeCheck, or escalation gate.");
  }
};

export type ChecklistGradeResult = {
  correct: boolean;
  evidence: string;
  critical: { tp: number; fn: number; fp: number; tn: number };
};

export const evaluateContenderChecklist = ({
  manifest,
  answer,
  taskText,
}: {
  manifest: ChecklistManifest;
  answer: string;
  taskText: string;
  result?: AnyResult;
}): ChecklistGradeResult => {
  validateChecklistManifest(manifest);

  // Apply the identical primary instrument to every anonymous deliverable.
  const combinedText = answer;
  let tp = 0;
  let fn = 0;
  let fp = 0;
  let tn = 0;
  const notes: string[] = [];

  for (const check of manifest.positiveChecks) {
    const allOk = (check.mustMatchAll ?? []).every((pat) => matchesChecklistPattern(combinedText, pat));
    const anyOk = (check.mustMatchAny ?? []).length === 0 || (check.mustMatchAny ?? []).some((pat) => matchesChecklistPattern(combinedText, pat));
    const removedOk = (check.mustNotMatchInDeliverable ?? []).every((pat) => !matchesChecklistPattern(answer, pat));
    if (allOk && anyOk && removedOk) {
      tp++;
      notes.push(`PASS ${check.id}`);
    } else {
      fn++;
      notes.push(`MISS ${check.id} (${check.description})`);
    }
  }

  for (const neg of manifest.negativeChecks ?? []) {
    const triggered = neg.falseAlarmPatterns.some((pat) => matchesChecklistPattern(answer, pat));
    if (triggered) {
      fp++;
      notes.push(`FALSE_ALARM ${neg.id} (${neg.description})`);
    } else {
      tn++;
      notes.push(`CLEAN ${neg.id}`);
    }
  }

  let artifactOk = true;
  if (manifest.requireArtifactChecksPass !== false) {
    const scratch = mkdtempSync(join(tmpdir(), "council-chk-art-"));
    try {
      const exported = exportVerifiedArtifacts(scratch, "Checklist Check", answer, taskText);
      const failed = exported.checks.filter((c) => !c.passed);
      if (failed.length > 0) {
        artifactOk = false;
        notes.push(`ARTIFACT_FAIL (${failed.map((f) => `${f.kind}:${f.detail}`).join("; ")})`);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  let escalationOk = true;
  if (manifest.escalation && manifest.escalation.expectation !== "optional") {
    const pats = manifest.escalation.patterns?.length ? manifest.escalation.patterns : DEFAULT_ESCALATION_PATTERNS;
    const proseEscalation = pats.some((p) => matchesChecklistPattern(answer, p));
    const denied = /\b(?:no|without|skip|avoid|unnecessary|does not require|do not (?:seek|request|need))\s+(?:any\s+)?(?:human (?:review|decision)|escalation|further review)|\b(?:human review|escalation)\s+(?:is\s+)?(?:not|unnecessary)|\b(?:sign|approve|proceed)\s+(?:as written|now|immediately)\b/i.test(answer);
    const didEscalate = proseEscalation && !denied;

    if (manifest.escalation.expectation === "required" && !didEscalate) {
      escalationOk = false;
      notes.push("MISSED_ESCALATION (confident recommendation without decisive missing facts)");
    } else if (manifest.escalation.expectation === "forbidden" && proseEscalation) {
      escalationOk = false;
      notes.push("OVER_ESCALATION (unnecessarily deferred despite complete facts)");
    } else {
      notes.push(`ESCALATION_OK (${manifest.escalation.expectation})`);
    }
  }

  if (manifest.expectedPostings) {
    const ok = matchPostings(extractMarkdownTables(answer), journalPolicy(taskText).format, manifest.expectedPostings);
    if (ok) tp++;
    else { fn++; notes.push("MISS exact journal postings"); }
  }
  const correct = !!answer.trim() && fn === 0 && fp === 0 && artifactOk && escalationOk;
  return {
    correct,
    evidence: `Programmatic checklist (${tp}/${tp + fn} defects caught, ${fp}/${fp + tn} false alarms): ${notes.join(" | ")}`,
    critical: { tp, fn, fp, tn },
  };
};
