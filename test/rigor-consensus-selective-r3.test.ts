import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildDossier, readCase } from "../lib/intake.ts";
import { resolveRoles } from "../lib/presets.ts";
import { computeTribunalConsensus, crossExamFlaw, rebuttalFlaw } from "../lib/rigor.ts";
import { holdTribunal } from "../lib/tribunal.ts";
import type { Run, Seat, TribunalIssue } from "../lib/types.ts";
import { fill } from "./stand-in.ts";

const makeIssue = (over: Partial<TribunalIssue> = {}): TribunalIssue => ({
  issueId: "ISS-01",
  originRound: 1,
  authorSeat: "a",
  authorAlias: "Advocate A",
  title: "Test",
  severity: "MAJOR",
  anchor: "file.md L1",
  quote: "",
  quoteVerified: true,
  quoteMatch: { kind: "exact" },
  claim: "Claim",
  evidence: "Evidence",
  initialRemedy: "Original remedy",
  currentRemedy: "Original remedy",
  remedyEditedInR3: false,
  initialConfidence: 90,
  currentConfidence: 90,
  falsificationTest: "Test",
  crossExaminations: [],
  boardVotes: [],
  peerCounts: { verify: 0, strengthen: 0, challenge: 0, support: 0, amend: 0, oppose: 0, missing: 0 },
  status: "UNREVIEWED",
  minorityProof: false,
  supportScore: 0,
  disagreementScore: 0,
  ...over,
});

test("computeTribunalConsensus is monotonic (1% < 2%), excludes author self-weight, and guards edited/conceded statuses", () => {
  // 1% opposition vs 2% opposition against 50% verify -> strictly monotonic!
  const iss1 = makeIssue({
    crossExaminations: [
      { reviewerSeat: "b", reviewerAlias: "Advocate B", stance: "verify", rationale: "ok", counterEvidence: "p", counterRemedy: "", confidence: 50 },
      { reviewerSeat: "c", reviewerAlias: "Advocate C", stance: "challenge", rationale: "no", counterEvidence: "p", counterRemedy: "", confidence: 1 },
    ],
  });
  const iss2 = makeIssue({
    crossExaminations: [
      { reviewerSeat: "b", reviewerAlias: "Advocate B", stance: "verify", rationale: "ok", counterEvidence: "p", counterRemedy: "", confidence: 50 },
      { reviewerSeat: "c", reviewerAlias: "Advocate C", stance: "challenge", rationale: "no", counterEvidence: "p", counterRemedy: "", confidence: 2 },
    ],
  });
  // Author-only unreviewed issue -> UNREVIEWED (never CONSENSUS_VERIFIED!)
  const unreviewed = makeIssue({ issueId: "ISS-02" });
  // Edited remedy in R3 (even when marked maintained) -> REFINED_UNREVIEWED!
  const edited = makeIssue({
    issueId: "ISS-03",
    currentRemedy: "Brand new unseen R3 remedy",
    crossExaminations: [
      { reviewerSeat: "b", reviewerAlias: "Advocate B", stance: "strengthen", rationale: "s", counterEvidence: "p", counterRemedy: "r", confidence: 80 },
    ],
    rebuttal: { positionDelta: "maintained", rebuttalArgument: "updated", decisiveEvidence: "p", finalRemedy: "Brand new unseen R3 remedy", finalConfidence: 85 },
  });
  // Conceded issue despite 2 peer verifications -> CONCEDED_DESPITE_PEER_SUPPORT with peer counts preserved!
  const cap = makeIssue({
    issueId: "ISS-04",
    crossExaminations: [
      { reviewerSeat: "b", reviewerAlias: "Advocate B", stance: "verify", rationale: "v", counterEvidence: "p", counterRemedy: "", confidence: 95 },
      { reviewerSeat: "c", reviewerAlias: "Advocate C", stance: "verify", rationale: "v", counterEvidence: "p", counterRemedy: "", confidence: 95 },
    ],
    rebuttal: { positionDelta: "conceded", rebuttalArgument: "folded", decisiveEvidence: "p", finalRemedy: "", finalConfidence: 10 },
  });

  computeTribunalConsensus([iss1, iss2, unreviewed, edited, cap], 2);

  assert.ok(iss1.supportScore > iss2.supportScore, `expected 1% challenge (${iss1.supportScore}) > 2% challenge (${iss2.supportScore})`);
  assert.equal(unreviewed.status, "UNREVIEWED");
  assert.equal(unreviewed.supportScore, 0);
  assert.equal(edited.status, "REFINED_UNREVIEWED");
  assert.equal(edited.remedyEditedInR3, true);
  assert.equal(cap.status, "CONCEDED_DESPITE_PEER_SUPPORT");
  assert.equal(cap.peerCounts.verify, 2);
});

test("stance-agnostic evidence gates allow grounded all-verify R2 and reject blank counterEvidence", () => {
  // Grounded all-verify passes on attempt 1 (no forced-objection quota!)
  assert.equal(
    crossExamFlaw({
      reviews: {
        "ISS-01": { stance: "verify", rationale: "Confirmed clause.", counterEvidence: "msa.md L4 matches verbatim.", counterRemedy: "", confidence: 90 },
        "ISS-02": { stance: "verify", rationale: "Confirmed math.", counterEvidence: "Recomputed sum = 450.", counterRemedy: "", confidence: 92 },
      },
      secondOrderConflicts: [],
      dissents: [],
    }),
    null,
  );
  // Blank counterEvidence on challenge is rejected
  assert.match(
    crossExamFlaw({
      reviews: {
        "ISS-01": { stance: "challenge", rationale: "Disagree.", counterEvidence: "   ", counterRemedy: "", confidence: 80 },
      },
      secondOrderConflicts: [],
      dissents: [],
    })!,
    /empty counterEvidence/,
  );
  // Rebuttal missing finalRemedy when refined is rejected
  assert.match(
    rebuttalFlaw({
      rebuttals: {
        "ISS-01": { positionDelta: "refined", rebuttalArgument: "Good catch.", decisiveEvidence: "L12", finalRemedy: "", finalConfidence: 85 },
      },
      votes: {},
      dissents: [],
    })!,
    /finalRemedy/,
  );
});

test("selective Phase 3 skips 0/1/2 seats cleanly without quorum crashes or false absent entries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "council-sel-r3-"));
  writeFileSync(join(dir, "case.md"), "# Selective R3\n\nAudit.\n");
  const { contextId } = await buildDossier(dir, join(dir, "dossier"));
  const seat = (id: string): Seat => ({ id, name: id, instance: id, model: id, options: {} });
  const seats = [seat("a"), seat("b"), seat("c")];

  const runCase = async (challengeFor: Set<string>) => {
    const asked: string[] = [];
    const run: Run = {
      id: "sel-r3/1",
      ...readCase("# Selective R3\n\nAudit.\n"),
      root: dir,
      dir,
      contextId,
      seats,
      arbiter: seat("arb"),
      web: false,
      mode: "tribunal",
      preset: "implementation",
      roles: resolveRoles(seats, { preset: "implementation", force: true }),
    };
    const res = await holdTribunal(run, {
      drop: () => {},
      paper: (n) => `papers/${n}.md`,
      ask: async (step, s, _brief, schema, thread) => {
        asked.push(step);
        const value = fill(schema as any, (key, path) => {
          if (key === "contextId") return run.contextId;
          if (key === "issues") {
            return [
              {
                title: `Issue from ${s.id}`,
                severity: "MAJOR",
                anchor: "case.md L1",
                quote: "",
                claim: "Claim",
                evidence: "Proof",
                remedy: "Fix",
                confidence: 80,
                falsificationTest: "Test",
              },
            ];
          }
          if (step.startsWith("2-crossexam") && key === "stance") {
            const issueId = path.split(".")[1];
            return challengeFor.has(issueId) ? "challenge" : "verify";
          }
          if (key === "counterEvidence") return "Verified against dossier.";
          if (key === "ruling" && path.startsWith("adjudications.")) return "adopted";
          if (key === "epistemicIndependence" || key === "falsificationRigor" || key === "evidenceGrounding" || key === "logicalCoherence") return 5;
          if (key === "confidence" || key === "overallConfidence" || key === "finalConfidence") return 85;
          return undefined;
        });
        return { thread: thread ?? `t-${s.id}`, value: value as any };
      },
    });
    return { res, r3Steps: asked.filter((s) => s.startsWith("3-rebut")) };
  };

  // 0 contested issues -> 0 Phase 3 calls, 0 absent!
  const zero = await runCase(new Set());
  assert.equal(zero.r3Steps.length, 0);
  assert.equal(zero.res.absent.length, 0);

  // 1 contested issue -> exactly 1 seat called in Phase 3, 0 absent!
  const one = await runCase(new Set(["ISS-01"]));
  assert.equal(one.r3Steps.length, 1);
  assert.equal(one.res.absent.length, 0);

  // 2 contested issues -> exactly 2 seats called in Phase 3, 0 absent!
  const two = await runCase(new Set(["ISS-01", "ISS-02"]));
  assert.equal(two.r3Steps.length, 2);
  assert.equal(two.res.absent.length, 0);

  rmSync(dir, { recursive: true, force: true });
});
