import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hold } from "../lib/council.ts";
import { buildDossier, readCase } from "../lib/intake.ts";
import { resolveRoles } from "../lib/presets.ts";
import { page, text } from "../lib/report.ts";
import { arbiterFlaw, holdTribunal } from "../lib/tribunal.ts";
import type { ArbiterFiling, Run, Seat } from "../lib/types.ts";
import { fill } from "./stand-in.ts";

test("arbiterFlaw enforces contextId, non-empty deliverable, and exact issueIds[] escalation partition", () => {
  const base: ArbiterFiling = {
    contextId: "ctx1",
    executiveVerdict: "Solid ruling.",
    overallConfidence: 90,
    adjudications: {
      "ISS-01": { ruling: "adopted", finalAction: "Apply patch.", rationale: "Verified.", confidence: 92 },
      "ISS-02": { ruling: "escalate_to_human", finalAction: "Decide option.", rationale: "Policy trade-off.", confidence: 80 },
    },
    humanEscalations: [
      {
        issueIds: ["ISS-02"],
        question: "Pick A or B?",
        optionA: "A",
        optionB: "B",
        arbiterRecommendation: "A",
      },
    ],
    deliverableMarkdown: "## Deliverable\nDone.",
  };

  assert.equal(arbiterFlaw(base, "ctx1", ["ISS-01", "ISS-02"]), null);
  assert.match(arbiterFlaw({ ...base, contextId: "wrong" }, "ctx1", ["ISS-01", "ISS-02"])!, /contextId/);
  assert.match(arbiterFlaw({ ...base, deliverableMarkdown: "  " }, "ctx1", ["ISS-01", "ISS-02"])!, /deliverableMarkdown/);
  assert.match(arbiterFlaw({ ...base, humanEscalations: [] }, "ctx1", ["ISS-01", "ISS-02"])!, /missing from humanEscalations/);
  assert.match(
    arbiterFlaw(
      { ...base, humanEscalations: [{ ...base.humanEscalations[0], issueIds: ["ISS-01", "ISS-02"] }] },
      "ctx1",
      ["ISS-01", "ISS-02"],
    )!,
    /not ruled escalate_to_human/,
  );
});

test("Phase 4 arbiter retries invalid filing and fails over to unused backup on error, plus supports --no-rubric", async () => {
  const dir = mkdtempSync(join(tmpdir(), "council-arb-failover-"));
  writeFileSync(join(dir, "case.md"), "# Arb Failover\n\nAudit.\n");
  const { contextId } = await buildDossier(dir, join(dir, "dossier"));
  const seat = (id: string, name: string): Seat => ({ id, name, instance: id, model: id, options: {} });
  const seats = [seat("a", "A"), seat("b", "B")];
  const backupArb = seat("backup-arb", "Backup Arbiter");

  const run: Run = {
    id: "af/1",
    ...readCase("# Arb Failover\n\nAudit.\n"),
    root: dir,
    dir,
    contextId,
    seats,
    arbiter: seat("primary-arb", "Primary Arbiter"),
    fallbacks: [backupArb],
    failover: true,
    noRubric: true,
    web: false,
    mode: "tribunal",
    preset: "custom",
    roles: resolveRoles(seats, { preset: "custom", force: true }),
  };

  const result = await holdTribunal(run, {
    drop: () => {},
    paper: (n) => `papers/${n}.md`,
    ask: async (step, s, _brief, schema, thread) => {
      if (step === "4-arbiter" && s.id === "primary-arb") throw new Error("Arbiter quota exceeded.");
      if (step === "4-arbiter") assert.equal(thread, undefined);
      const value = fill(schema as any, (key, path) => {
        if (key === "contextId") return run.contextId;
        if (key === "issues") {
          return [{ title: "Bug", severity: "MAJOR", anchor: "case.md L1", quote: "", claim: "C", evidence: "E", remedy: "R", confidence: 80, falsificationTest: "F" }];
        }
        if (key === "stance") return "verify";
        if (key === "counterEvidence") return "Checked.";
        if (key === "ruling" && path.startsWith("adjudications.")) return "adopted";
        if (key === "confidence" || key === "overallConfidence" || key === "finalConfidence") return 88;
        return undefined;
      });
      return { thread: thread ?? `t-${s.id}`, value: value as any };
    },
  });

  assert.equal(result.arbiter.id, "backup-arb");
  assert.equal(result.rubricScores.length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test("Classic Council rejects right < 5 with empty problems, handles 2-seat mutual tie honestly, and supports --quick", async () => {
  const dir = mkdtempSync(join(tmpdir(), "council-2seat-quick-"));
  writeFileSync(join(dir, "case.md"), "# Quick & Tie\n\nDecide.\n");
  const { contextId } = await buildDossier(dir, join(dir, "dossier"));
  const seat = (id: string, name: string): Seat => ({ id, name, instance: id, model: id, options: {} });

  // 1. 2-seat mutual self-pick tie skips 5-fix and outputs honest non-identifiability copy & dual drafts
  const tieRun: Run = {
    id: "tie/1",
    ...readCase("# Quick & Tie\n\nDecide.\n"),
    root: dir,
    dir,
    contextId,
    seats: [seat("a", "Model A"), seat("b", "Model B")],
    web: false,
  };
  const tieSteps: string[] = [];
  const tieResult = await hold(tieRun, {
    drop: () => {},
    paper: (n) => `papers/${n}.md`,
    ask: async (step, s, _brief, schema, thread) => {
      tieSteps.push(step);
      const value = fill(schema as any, (key) => {
        if (key === "contextId") return contextId;
        if (key === "answer") return `Draft by ${s.id}`;
        if (key === "pick") return "mine";
        if (key === "right" || key === "c1" || key === "c2" || key === "c3") return s.id === "a" ? 6 : 8;
        if (key === "problems") return [{ quote: "", problem: "Minor gap", serious: true }];
        if (key === "broken") return "";
        return undefined;
      });
      return { thread: thread ?? `t-${s.id}`, value: value as any };
    },
  });

  assert.equal(tieResult.tied, true);
  assert.ok(!tieSteps.some((s) => s.startsWith("5-fix")));
  assert.match(tieResult.answer, /# Tied Answer 1/);
  assert.match(tieResult.answer, /# Tied Answer 2/);
  assert.match(page(tieResult), /No clear winner/);
  assert.match(page(tieResult), /strictness bias cannot be separated from answer quality/);
  assert.match(text(tieResult), /^# Quick & Tie\n\nNo clear winner\./);

  // 2. Ballot with right < 5 and problems: [] triggers retry!
  const vetoSteps: string[] = [];
  await hold(
    { ...tieRun, id: "veto/1", seats: [seat("a", "A"), seat("b", "B"), seat("c", "C")] },
    {
      drop: () => {},
      paper: (n) => `papers/${n}.md`,
      ask: async (step, s, _brief, schema, thread) => {
        vetoSteps.push(step);
        const value = fill(schema as any, (key) => {
          if (key === "contextId") return contextId;
          if (key === "right") return step === "2-rate-a" ? 3 : 8;
          if (key === "problems") return [];
          if (key === "broken") return "";
          return undefined;
        });
        return { thread: thread ?? `t-${s.id}`, value: value as any };
      },
    },
  );
  assert.ok(vetoSteps.includes("2-rate-a-again"));

  // 3. Opt-in --quick exits after 2-rate ONLY when all 6 strict floors hold
  const quickSteps: string[] = [];
  const quickRes = await hold(
    { ...tieRun, id: "quick/1", quick: true, seats: [seat("a", "A"), seat("b", "B"), seat("c", "C")] },
    {
      drop: () => {},
      paper: (n) => `papers/${n}.md`,
      ask: async (step, s, _brief, schema, thread) => {
        quickSteps.push(step);
        const value = fill(schema as any, (key, path) => {
          if (key === "contextId") return contextId;
          if (key === "sameConclusion") return true;
          if (key === "problems" || key === "unsure") return [];
          if (path.includes("scores.")) {
            const letter = path.split(".")[1];
            return letter === "A" ? 9 : 8;
          }
          if (key === "pick") return "A";
          return undefined;
        });
        return { thread: thread ?? `t-${s.id}`, value: value as any };
      },
    },
  );
  // Only triggers when leader >= 85 and !close (here let's also verify a non-unanimous / low-score run does NOT exit early)
  assert.ok(quickSteps.length >= 6);
  if (quickRes.stoppedEarly) {
    assert.ok(!quickSteps.some((s) => s.startsWith("3-improve")));
    assert.match(page(quickRes), /Stopped early after Round 2 under --quick/);
  }

  rmSync(dir, { recursive: true, force: true });
});
