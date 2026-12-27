import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import * as XLSX from "xlsx";
import { extract } from "../lib/extract.ts";
import { exportVerifiedArtifacts } from "../lib/artifacts.ts";
import { buildDossier, readCase } from "../lib/intake.ts";
import { parseAssignments, PRESETS, resolvePresetId, resolveRoles } from "../lib/presets.ts";
import { tribunalPage, tribunalText } from "../lib/report.ts";
import { verifySynthesisFlaw } from "../lib/rigor.ts";
import { planDossierShards } from "../lib/swarm.ts";
import { holdTribunal, MAX_DISCOVERY_ISSUES } from "../lib/tribunal.ts";
import type { Run, Seat } from "../lib/types.ts";
import { fill, separateArbiter } from "./stand-in.ts";

const project = dirname(import.meta.dirname);

test("explicit AI-to-role assignments, seat.role, --pin-roles, and case.md ## Assignments map accurately", () => {
  const seats: Seat[] = [
    { id: "gpt", name: "GPT", instance: "codex", model: "gpt", options: {} },
    { id: "claude", name: "Claude", instance: "claude", model: "claude", options: {} },
    { id: "gemini", name: "Gemini", instance: "antigravity", model: "gemini", options: {} },
  ];

  // Explicit --assign by role key, 1-based index, and title substring
  const assigned = resolveRoles(seats, {
    preset: "accountants",
    assignments: parseAssignments(["gpt=cfo", "claude=1", "gemini=GAAP"]),
    roleSeed: "any-random-seed",
  })!;
  assert.match(assigned.gpt.title, /Skeptical CFO/);
  assert.match(assigned.claude.title, /Forensic/);
  assert.match(assigned.gemini.title, /GAAP/);

  // Reject unknown seat ID
  assert.throws(
    () => resolveRoles(seats, { preset: "lawyers", assignments: { unknown: "liability" } }),
    /Unknown seat "unknown"/,
  );

  // --pin-roles keeps deterministic 1..N order regardless of roleSeed
  const pinnedA = resolveRoles(seats, { preset: "lawyers", pinRoles: true, roleSeed: "seed-1" })!;
  const pinnedB = resolveRoles(seats, { preset: "lawyers", pinRoles: true, roleSeed: "seed-999" })!;
  assert.deepEqual(pinnedA, pinnedB);
  assert.equal(pinnedA.gpt.key, "liability");
  assert.equal(pinnedA.claude.key, "commercial");
  assert.equal(pinnedA.gemini.key, "litigator");

  // case.md ## Assignments, ## Pin Roles, and ## Shard parsing
  const parsed = readCase(`# Deal Audit\n## Mode\ntribunal\n## Preset\nlawyers\n## Pin Roles\ntrue\n## Shard\nyes\n## Assignments\n- claude: litigator\n- gpt: liability\n`);
  assert.equal(parsed.pinRoles, true);
  assert.equal(parsed.shard, true);
  assert.deepEqual(parsed.assignments, { claude: "litigator", gpt: "liability" });
});

test("Sharded Swarm Pre-Scan (--shard) runs in ephemeral threads, raises issue cap to 12, and flags Proof-Over-Plurality", async () => {
  assert.equal(MAX_DISCOVERY_ISSUES, 12);

  const dir = mkdtempSync(join(tmpdir(), "council-swarm-verify-"));
  writeFileSync(join(dir, "case.md"), "# Multi-Section Contract\n\nAudit all schedules.\n");
  mkdirSync(join(dir, "sources"));
  writeFileSync(
    join(dir, "sources", "master.md"),
    "# Section 1 Definitions\nDeliverables include custom connectors.\n\n# Section 7 Liability\nCap is 3 months fees; Confidentiality is uncapped.\n",
  );
  writeFileSync(
    join(dir, "sources", "schedule-pricing.md"),
    "# Schedule A Pricing\nAnnual fee is $240,000 billed net-90 after acceptance.\n",
  );
  const { contextId } = await buildDossier(dir, join(dir, "dossier"));

  const planned = planDossierShards(join(dir, "dossier"));
  assert.equal(planned.length, 2);

  const seat = (id: string, name: string): Seat => ({ id, name, instance: id, model: id, options: {} });
  const seats = [seat("gpt", "GPT"), seat("claude", "Claude"), seat("gemini", "Gemini")];
  const run: Run = {
    id: "swarm/1",
    ...readCase("# Multi-Section Contract\n\nAudit all schedules.\n"),
    root: dir,
    dir,
    contextId,
    seats,
    arbiter: seat("arb", "Arbiter"),
    web: false,
    mode: "tribunal",
    preset: "lawyers",
    shard: true,
    pinRoles: true,
  };

  const calls: { step: string; thread?: string; brief: string }[] = [];
  const papers: Record<string, string> = {};

  const result = await holdTribunal(run, {
    drop: () => {},
    paper: (name, words) => {
      papers[name] = words;
      return `papers/${name}.md`;
    },
    ask: async (step, s, brief, schema, thread) => {
      calls.push({ step, thread, brief });
      const value = fill(schema as any, (key, path) => {
        if (key === "contextId") return contextId;
        if (step.startsWith("0-shard") && key === "findings") {
          return [
            {
              title: `Shard finding in ${step}`,
              severity: "MAJOR",
              anchor: "files/master.md Section 7",
              quote: "Cap is 3 months fees; Confidentiality is uncapped.",
              claim: "Uncapped confidentiality.",
              evidence: "Section 7 text.",
            },
          ];
        }
        // Have GPT file 8 issues (> old 6 cap!) including one exact-quoted claim that both peers challenge (triggers MINORITY_PROOF!)
        if (step.startsWith("1-discover") && key === "issues") {
          const count = s.id === "gpt" ? 8 : 1;
          return Array.from({ length: count }, (_, idx) => ({
            title: `Finding ${s.id}-${idx + 1}`,
            severity: idx === 0 ? "CRITICAL" : "MINOR",
            anchor: "files/master.md Section 7",
            quote: idx === 0 && s.id === "gpt" ? "Cap is 3 months fees; Confidentiality is uncapped." : "",
            claim: "Uncapped confidentiality overrides Section 7 cap.",
            evidence: "Exact clause text.",
            remedy: "Apply 2x ARR super-cap.",
            confidence: 92,
            falsificationTest: "Show overarching cap.",
          }));
        }
        if (step.startsWith("2-crossexam") && key === "stance") {
          // Issue IDs are shuffled. Both peers dispute the quoted finding regardless of its ID.
          return s.id === "gpt" ? "verify" : "challenge";
        }
        if (key === "counterEvidence") return "Checked files/master.md Section 7.";
        if (key === "ruling" && path.startsWith("adjudications.")) return "adopted";
        if (key === "epistemicIndependence" || key === "falsificationRigor" || key === "evidenceGrounding" || key === "logicalCoherence") return 5;
        if (key === "confidence" || key === "overallConfidence" || key === "finalConfidence") return 90;
        // Phase 5: one panelist flags a missing adopted ruling + fatal regression -> triggers Phase 6 repair!
        if (step === "5-verify-claude") {
          if (key === "verdict") return "needs_repair";
          if (key === "missingRulings") return ["ISS-01"];
          if (key === "regressions") {
            return [{ anchor: "Section 7.2", defect: "2x ARR super-cap omitted from redline.", fix: "Add 2x ARR super-cap sentence.", fatal: true }];
          }
        }
        if (step.startsWith("7-recheck-") && key === "quote") return "2x ARR super-cap";
        if (step === "6-repair") {
          if (key === "action") return "fixed";
          if (key === "explanation") return "Added missing 2x ARR super-cap clause to Section 7.2.";
          if (key === "deliverableMarkdown") return "## Repaired Deliverable\nSection 7.2 now includes the 2x ARR super-cap.";
        }
        return undefined;
      });
      return { thread: thread ?? `thread-${s.id}`, value: value as any };
    },
  });

  // 1. Ephemeral swarm worker threads never polluted panelist threads (thread === undefined on 0-shard-*)
  const shardCalls = calls.filter((c) => c.step.startsWith("0-shard"));
  assert.equal(shardCalls.length, 2);
  assert.ok(shardCalls.every((c) => c.thread === undefined));
  assert.equal(result.swarm?.shardCount, 2);
  assert.ok(calls.filter((c) => c.step.startsWith("1-discover")).every((c) => c.brief.includes("papers/0-swarm-map.md")));

  // 2. 10 total issues processed (8 from GPT + 1 Claude + 1 Gemini > old 6-issue ceiling)
  assert.equal(result.issues.length, 10);

  // 3. Proof-Over-Plurality flagged on 1-vs-2 exact-quoted minority claim & mandated in Arbiter brief
  assert.ok(result.issues.find((i) => i.title === "Finding gpt-1")?.minorityProof);
  assert.equal(result.issues.find((i) => i.title === "Finding gpt-2")?.minorityProof, false);
  assert.match(papers["4-blackboard"], /FLAG: MINORITY_PROOF_CHECK_REQUIRED/);
  assert.match(calls.find((c) => c.step === "4-arbiter")!.brief, /Proof-Over-Plurality/);

  // 4. Phase 5 verification caught omission & triggered Phase 6 isolated Arbiter repair!
  const repairCall = calls.find((c) => c.step === "6-repair")!;
  assert.ok(repairCall);
  assert.equal(repairCall.thread, undefined);
  assert.equal(result.verification?.status, "panel_repaired");
  assert.equal(result.verification?.finalReview?.approvals, 3);
  assert.equal(calls.filter(c => c.step.startsWith("7-recheck-") && !c.thread).length, 3);
  assert.equal(result.verification?.resolutions?.length, 2);
  assert.match(result.answer, /Repaired Deliverable/);
  assert.match(tribunalPage(result), /PANEL REPAIRED/);
  assert.match(tribunalText(result), /Post-Synthesis Verification/);

  rmSync(dir, { recursive: true, force: true });
});

test("verifySynthesisFlaw enforces consistent verdict, non-empty checkedSummary, and valid adopted IDs", () => {
  const adopted = new Set(["ISS-01", "ISS-02"]);
  assert.equal(
    verifySynthesisFlaw(
      { verdict: "approved", checkedSummary: "Verified ISS-01 and ISS-02.", missingRulings: [], regressions: [] },
      adopted,
    ),
    null,
  );
  assert.match(
    verifySynthesisFlaw(
      { verdict: "needs_repair", checkedSummary: "Checked.", missingRulings: [], regressions: [] },
      adopted,
    )!,
    /neither missingRulings nor any fatal regression/,
  );
  assert.match(
    verifySynthesisFlaw(
      { verdict: "needs_repair", checkedSummary: "Checked.", missingRulings: ["ISS-99"], regressions: [] },
      adopted,
    )!,
    /not an adopted/,
  );
});

test("exportVerifiedArtifacts produces Excel (.xlsx), CSVs, .patch, .docx, and checks Debit=Credit & code syntax", async () => {
  const dir = mkdtempSync(join(tmpdir(), "council-artifacts-"));
  const answerMd = `# Restated Audit & Patch

## Audit Adjustment Journal Entries

| Account | Debit | Credit | Standard |
| --- | --- | --- | --- |
| Deferred Revenue | $900,000.00 | $0.00 | ASC 606 |
| Restructuring Add-Back Reclass | $185,000.00 | — | Non-GAAP |
| Revenue — Enterprise | $0.00 | $900,000.00 | ASC 606 |
| COGS — Cloud Hosting | — | $185,000.00 | GAAP |
| Total | $1,085,000.00 | $1,085,000.00 | |

## Code Patch

\`\`\`diff
--- a/lib/ledger.ts
+++ b/lib/ledger.ts
@@ -10,1 +10,1 @@
-const amount = parseFloat(raw);
+const amountMinorUnits = BigInt(rawMinor);
\`\`\`

\`\`\`json
{"valid": true, "capMultiple": 2}
\`\`\`

\`\`\`ts
export const addMinor = (a: bigint, b: bigint): bigint => {
  return a + b;
};
\`\`\`
`;

  const exported = exportVerifiedArtifacts(dir, "Q4 Audit", answerMd);
  assert.ok(exported.files.some((f) => f.kind === "xlsx" && existsSync(join(dir, f.path))));
  assert.ok(exported.files.some((f) => f.kind === "csv" && existsSync(join(dir, f.path))));
  assert.ok(exported.files.some((f) => f.kind === "patch" && existsSync(join(dir, f.path))));
  if (process.platform === "darwin") {
    assert.ok(exported.files.some((f) => f.kind === "docx" && existsSync(join(dir, f.path))));
  }

  // Verify generated Excel workbook and Word docx parse back cleanly through Council's own extractor!
  const wb = XLSX.read(readFileSync(join(dir, "deliverables", "tables.xlsx")));
  assert.equal(wb.SheetNames.length, 1);
  const extractedXlsx = await extract(join(dir, "deliverables", "tables.xlsx"));
  assert.match(extractedXlsx.text ?? "", /Deferred Revenue/);
  if (process.platform === "darwin") {
    const extractedDocx = await extract(join(dir, "deliverables", "deliverable.docx"));
    assert.match(extractedDocx.text ?? "", /Audit Adjustment Journal Entries/);
  }

  const journal = exported.checks.find((c) => c.kind === "journal_balance")!;
  assert.equal(journal.passed, true);
  assert.match(journal.detail, /1,085,000\.00/);
  assert.ok(exported.checks.filter((c) => c.kind === "code_syntax").every((c) => c.passed));
  assert.equal(exported.checks.find((c) => c.kind === "patch_format")!.passed, true);

  // Verify imbalanced journal table fails deterministically!
  const badDir = mkdtempSync(join(tmpdir(), "council-artifacts-bad-"));
  const badExport = exportVerifiedArtifacts(
    badDir,
    "Broken Journal",
    "## Entries\n\n| Account | Debit | Credit |\n| --- | --- | --- |\n| Cash | $500.00 | $0.00 |\n| Revenue | $0.00 | $450.00 |\n",
  );
  const badJournal = badExport.checks.find((c) => c.kind === "journal_balance")!;
  assert.equal(badJournal.passed, false);
  assert.match(badJournal.detail, /difference 50\.00/);

  rmSync(dir, { recursive: true, force: true });
  rmSync(badDir, { recursive: true, force: true });
});

test("CLI supports --assign, --arbiter, --shard, and exports deliverables/ end-to-end", () => {
  const root = mkdtempSync(join(tmpdir(), "council-cli-all-"));
  for (const part of ["bin", "lib", "seats.json", "package.json"]) {
    cpSync(join(project, part), join(root, part), { recursive: true });
  }
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "cases", "full", "sources"), { recursive: true });
  writeFileSync(join(root, "cases", "full", "case.md"), "# Full Pipeline\n\nAudit everything.\n");
  writeFileSync(join(root, "cases", "full", "sources", "part1.md"), "# Part 1\nClause A.\n");
  writeFileSync(join(root, "cases", "full", "sources", "part2.md"), "# Part 2\nClause B.\n");

  const env = { ...process.env, FAKE_T3: root, T3CODE_CLI_PATH: join(project, "test", "fake-t3.ts") };
  separateArbiter(root);
  const runWithArbiter = (arbiter: string) => spawnSync(
    process.execPath,
    [
      join(root, "bin", "council.ts"),
      "start",
      "full",
      "--mode",
      "tribunal",
      "--preset",
      "accountants",
      "--assign",
      "gpt=forensic",
      "--assign",
      "claude=gaap",
      "--assign",
      "gemini=cfo",
      "--rotation", "fixed",
      "--arbiter",
      arbiter,
      "--shard",
    ],
    { env, encoding: "utf8" },
  );

  const overlap = runWithArbiter("claude");
  assert.notEqual(overlap.status, 0);
  assert.match(overlap.stderr, /separate arbiter family/);
  const preflight = readFileSync(join(root, "calls.ndjson"), "utf8").trim().split("\n");
  assert.ok(preflight.every((line) => JSON.parse(line).verb === "list"));
  const res = runWithArbiter("grok");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /sharded swarm pre-scan on/);
  const runDir = join(root, "cases", "full", "runs", readdirSync(join(root, "cases", "full", "runs")).find((name) => existsSync(join(root, "cases", "full", "runs", name, "result.json")))!);
  const saved = JSON.parse(readFileSync(join(runDir, "result.json"), "utf8"));
  assert.equal(saved.roles.gpt.key, "forensic");
  assert.equal(saved.roles.claude.key, "gaap");
  assert.equal(saved.roles.gemini.key, "cfo");
  assert.equal(saved.arbiter.id, "grok");
  assert.equal(saved.swarm.shardCount, 2);
  assert.equal(saved.verification.status, "pending_review");
  assert.match(saved.verification.reasons.join(" "), /independent claim checks/);
  assert.ok(existsSync(join(runDir, "deliverables", "artifacts.json")));
  rmSync(root, { recursive: true, force: true });
});

test("council help and --help exit 0 with readable guide of modes, presets, role keys, and flags", () => {
  for (const arg of ["help", "--help", "-h"]) {
    const out = spawnSync(process.execPath, [join(project, "bin", "council.ts"), arg], { encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /MODES/);
    assert.match(out.stdout, /PRESETS & ASSIGNABLE ROLE KEYS/);
    assert.match(out.stdout, /Product & Engineering Delivery Panels:/);
    assert.match(out.stdout, /Growth, Advertising, Copywriting & Design Panels:/);
    assert.match(out.stdout, /Studio Deal, Operations & Governance Panels:/);
    assert.match(out.stdout, /agency\s+Full-Stack Advertising/);
    assert.match(out.stdout, /outbound\s+B2B Client Acquisition/);
    assert.match(out.stdout, /design\s+Brand Art Direction/);
    assert.match(out.stdout, /proposal\s+Fixed-Price Proposal/);
    assert.match(out.stdout, /rescue\s+Codebase Rescue/);
    assert.match(out.stdout, /consistency\s+Cross-Document Source-of-Truth/);
    assert.match(out.stdout, /--assign/);
    assert.match(out.stdout, /--shard/);
    assert.match(out.stdout, /deliverables\//);
  }
});

test("all 17 built-in presets, delivery/growth/studio role keys, friendly aliases, and unknown-preset guard work cleanly", () => {
  const expectedIds = [
    "lawyers",
    "accountants",
    "implementation",
    "strategy",
    "discovery",
    "rescue",
    "ai-workflow",
    "devops",
    "proposal",
    "consistency",
    "agency",
    "outbound",
    "design",
    "brand",
    "cross-border",
    "self-improve",
    "custom",
  ];
  assert.deepEqual(Object.keys(PRESETS), expectedIds);

  for (const preset of Object.values(PRESETS)) {
    assert.equal(preset.roles.length, 3, `${preset.id} should define 3 orthogonal roles`);
    const keys = preset.roles.map((r) => r.key);
    assert.equal(new Set(keys).size, 3, `${preset.id} role keys must be unique`);
    for (const role of preset.roles) {
      assert.ok(role.key && /^[a-z]+$/.test(role.key), `invalid role key "${role.key}" in ${preset.id}`);
      assert.ok(role.title.length > 5);
      assert.ok(role.lens.length > 20);
      assert.ok(role.falsificationMandate.length > 20);
    }
  }

  // Friendly aliases resolve to canonical preset IDs
  assert.equal(resolvePresetId("quote"), "proposal");
  assert.equal(resolvePresetId("sow"), "proposal");
  assert.equal(resolvePresetId("vibe-code"), "rescue");
  assert.equal(resolvePresetId("mvp"), "discovery");
  assert.equal(resolvePresetId("workflow"), "ai-workflow");
  assert.equal(resolvePresetId("hardening"), "devops");
  assert.equal(resolvePresetId("marketing"), "agency");
  assert.equal(resolvePresetId("advertising"), "agency");
  assert.equal(resolvePresetId("copywriter"), "agency");
  assert.equal(resolvePresetId("sales"), "outbound");
  assert.equal(resolvePresetId("clients"), "outbound");
  assert.equal(resolvePresetId("ui-ux"), "design");
  assert.equal(resolvePresetId("drift"), "consistency");
  assert.equal(resolvePresetId("case-study"), "brand");
  assert.equal(resolvePresetId("international"), "cross-border");
  assert.throws(() => resolvePresetId("not-a-real-preset"), /Unknown preset "not-a-real-preset"/);

  const seats: Seat[] = [
    { id: "gpt", name: "GPT", instance: "codex", model: "gpt", options: {} },
    { id: "claude", name: "Claude", instance: "claude", model: "claude", options: {} },
    { id: "gemini", name: "Gemini", instance: "antigravity", model: "gemini", options: {} },
  ];

  const agencyRoles = resolveRoles(seats, {
    preset: "marketing",
    assignments: { gpt: "hunter", claude: "copywriter", gemini: "artdirector" },
  })!;
  assert.equal(agencyRoles.gpt.key, "hunter");
  assert.equal(agencyRoles.claude.key, "copywriter");
  assert.equal(agencyRoles.gemini.key, "artdirector");

  const dealRoles = resolveRoles(seats, {
    preset: "sow",
    assignments: { gpt: "margin", claude: "promises", gemini: "scope" },
  })!;
  assert.equal(dealRoles.gpt.key, "margin");
  assert.equal(dealRoles.claude.key, "promises");
  assert.equal(dealRoles.gemini.key, "scope");

  const rescueRoles = resolveRoles(seats, {
    preset: "rescue",
    assignments: { gpt: "exposure", claude: "triage", gemini: "product" },
  })!;
  assert.equal(rescueRoles.gpt.key, "exposure");
  assert.equal(rescueRoles.claude.key, "triage");
  assert.equal(rescueRoles.gemini.key, "product");
});
