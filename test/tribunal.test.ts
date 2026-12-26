import { separateArbiter } from "./stand-in.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hold } from "../lib/council.ts";
import { buildDossier, readCase } from "../lib/intake.ts";
import { resolveRoles } from "../lib/presets.ts";
import { blackboardText, page, tribunalPage, tribunalText } from "../lib/report.ts";
import { holdTribunal } from "../lib/tribunal.ts";
import type { Run } from "../lib/types.ts";
import { fill } from "./stand-in.ts";

const project = dirname(import.meta.dirname);

const CONTRACT_CASE = `# SaaS MSA Revision

## Mode
tribunal

## Preset
lawyers

## Perspective
Representing the SaaS Provider

## Task
Redline the draft Master Services Agreement and close uncapped liability and IP traps.
`;

const openTribunalRun = async (extra: Partial<Run> = {}): Promise<Run> => {
  const dir = mkdtempSync(join(tmpdir(), "council-tribunal-"));
  writeFileSync(join(dir, "case.md"), CONTRACT_CASE);
  mkdirSync(join(dir, "sources"));
  writeFileSync(
    join(dir, "sources", "msa.md"),
    "Section 4.1 Customer owns all Deliverables and Derivative Works.\nSection 7.1 General cap is 3 months fees.\nSection 7.2 Carve-outs leave Confidentiality and IP uncapped.\n",
  );
  const { contextId } = await buildDossier(dir, join(dir, "dossier"));
  const parsed = readCase(CONTRACT_CASE);
  const seat = (id: string, name: string) => ({ id, name, instance: id, model: id, options: {} });
  const seats = [seat("gpt", "GPT-6.3 Astra"), seat("claude", "Claude Opus 5.6"), seat("gemini", "Gemini Neon")];
  return {
    id: "msa/1",
    title: parsed.title,
    criteria: parsed.criteria,
    root: dir,
    dir,
    contextId,
    seats,
    web: false,
    mode: "tribunal",
    preset: "lawyers",
    perspective: parsed.perspective,
    roles: resolveRoles(seats, { preset: "lawyers", force: true }),
    arbiter: seat("arbiter", "Gemini Carbon (Arbiter)"),
    ...extra,
  };
};

test("readCase parses optional Mode, Preset, Perspective, and custom Roles", () => {
  const md = `# Custom Audit
## Mode
tribunal
## Preset
accountants
## Perspective
Series B Audit Committee
## Roles
- Forensic Lead: Tie-outs & formulas | Catch every math plug
- Tax Counsel: Deferred tax & ASC 740 | Expose under-accrued tax
`;
  const parsed = readCase(md);
  assert.equal(parsed.mode, "tribunal");
  assert.equal(parsed.preset, "accountants");
  assert.equal(parsed.perspective, "Series B Audit Committee");
  assert.equal(parsed.customRoles.length, 2);
  assert.equal(parsed.customRoles[0].title, "Forensic Lead");
  assert.equal(parsed.customRoles[0].falsificationMandate, "Catch every math plug");
});

test("full 4-phase tribunal preserves anonymity, verifies quotes, enforces evidence gates, and renders escalations", async () => {
  const run = await openTribunalRun();
  const papers: Record<string, string> = {};
  const asked: { step: string; seatId: string; brief: string; thread?: string }[] = [];

  const result = await holdTribunal(run, {
    drop: () => {},
    paper: (name, words) => {
      papers[name] = words;
      return `papers/${name}.md`;
    },
    ask: async (step, seat, brief, schema, thread) => {
      asked.push({ step, seatId: seat.id, brief, thread });
      const value = fill(schema as any, (key, path) => {
        if (key === "contextId") return run.contextId;
        if (key === "issues") {
          return [
            {
              title: `${seat.id === "gpt" ? "Uncapped Carve-Out" : seat.id === "claude" ? "Derivative Works IP Trap" : "Split Venue Ambiguity"}`,
              severity: seat.id === "gemini" ? "MAJOR" : "CRITICAL",
              anchor: seat.id === "gpt" ? "files/msa.md Section 7.2" : "files/msa.md Section 4.1",
              quote: seat.id === "gpt" ? "Carve-outs leave Confidentiality and IP uncapped." : "Customer owns all Deliverables and Derivative Works.",
              claim: "Substantive legal claim grounded in Section 7.2 and Section 4.1.",
              evidence: "Direct textual proof from locked dossier.",
              remedy: "Add 2x ARR super-cap and exclude background platform IP.",
              confidence: 90,
              falsificationTest: "Cite an overarching cap overriding Section 7.2.",
            },
          ];
        }
        // Make gemini submit empty counterEvidence on first R2 attempt -> must trigger stance-agnostic evidence retry!
        if (step === "2-crossexam-gemini" && key === "counterEvidence") return "";
        if (step === "2-crossexam-gemini-again" && key === "counterEvidence") return "Checked files/msa.md Section 7.2 directly.";
        if (step.startsWith("2-crossexam") && key === "stance") return seat.id === "gemini" ? "strengthen" : "challenge";
        if (step.startsWith("2-crossexam") && key === "rationale") {
          return "Section 7.2 also voids consequential damages waiver unless explicitly preserved.";
        }
        if (step.startsWith("2-crossexam") && key === "counterEvidence") {
          return "Verified files/msa.md Section 7.2 directly.";
        }
        if (step.startsWith("2-crossexam") && key === "secondOrderConflicts" && seat.id === "claude") {
          return [
            {
              title: "Survival Clause Omits Super-Cap",
              severity: "MAJOR",
              anchor: "files/msa.md Section 7.2",
              claim: "Amending Section 7.2 without updating survival leaves post-term indemnity uncapped.",
              evidence: "Dossier survival clause omits Section 7.2.",
              remedy: "Add Section 7.2 to Survival list.",
              confidence: 84,
              triggeredBy: ["ISS-01"],
            },
          ];
        }
        if (step.startsWith("3-rebut") && key === "positionDelta") {
          return seat.id === "gemini" ? "conceded" : "refined";
        }
        if (step.startsWith("3-rebut") && key === "decisiveEvidence") {
          return "Verified Section 7.2 interaction in locked dossier.";
        }
        if (key === "epistemicIndependence") return 5;
        if (key === "falsificationRigor") return 4;
        if (key === "evidenceGrounding") return 5;
        if (key === "logicalCoherence") return 5;
        if (key === "overallConfidence" || key === "confidence" || key === "finalConfidence") return 88;
        if (key === "ruling") return path.includes("ISS-02") ? "escalate_to_human" : "adopted_as_modified";
        if (key === "humanEscalations") {
          return [
            {
              issueIds: ["ISS-02"],
              question: "Hold 2x ARR super-cap or allow 3x ARR fallback for enterprise procurement?",
              optionA: "Hold 2x ARR ($480K) — tighter ceiling, longer legal redline.",
              optionB: "Approve 3x ARR ($720K) fallback — faster close, covered by E&O policy.",
              arbiterRecommendation: "Lead with 2x ARR, pre-approve 3x ARR fallback.",
            },
          ];
        }
        if (key === "deliverableMarkdown") {
          return "## Redlined Clauses\n\n<script>alert(1)</script> **Section 7.2:** 2x ARR super-cap.";
        }
        return undefined;
      });
      return { thread: thread ?? `thread-${seat.id}`, value: value as any };
    },
  });

  // Grounded evidence-gate retry triggered on Gemini's empty counterEvidence Round 2 submission
  assert.ok(asked.some((a) => a.step === "2-crossexam-gemini-again"));
  // Arbiter ran in its own isolated thread (undefined parent thread)
  const arbCall = asked.find((a) => a.step === "4-arbiter")!;
  assert.equal(arbCall.thread, undefined);
  assert.equal(arbCall.seatId, "arbiter");

  // Strict anonymity: no paper or filename ever mentions provider/model names or role titles in 4-blackboard
  for (const [name, content] of Object.entries(papers)) {
    assert.doesNotMatch(name, /gpt|claude|gemini/i);
    assert.doesNotMatch(content, /gpt|claude|gemini|astra|opus|neon/i, name);
  }
  assert.doesNotMatch(papers["4-blackboard"], /Liability, Indemnification|Commercial Mechanics|Hostile Opposing-Counsel/i);

  // Second-order conflict registered alongside Round 1 issues
  assert.equal(result.issues.length, 4);
  assert.ok(result.issues.some((i) => i.originRound === 2 && i.issueId === "ISS-201"));
  assert.ok(result.issues.filter((i) => i.originRound === 1).every((i) => i.quoteMatch.kind === "exact"));

  // Reports & XSS safety
  const html = tribunalPage(result);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Human Decisions Needed/);
  assert.match(html, /Shared Blackboard Claim &amp; Adjudication Ledger/);
  assert.match(html, /Anti-Sycophancy &amp; Epistemic Rigor Rubric/);
  assert.match(tribunalText(result), /Human Decisions Needed/);
  assert.match(blackboardText(result), /ISS-201/);
  assert.match(blackboardText(result), /Disagreement split/);

  rmSync(run.dir, { recursive: true, force: true });
});

test("failover hot-swaps a quota-limited primary seat to a backup seat with its role preserved", async () => {
  const backup = { id: "gpt-backup", name: "GPT Backup", instance: "codexBackup", model: "gpt", options: {} };
  const run = await openTribunalRun({ failover: true, fallbacks: [backup] });

  const result = await holdTribunal(run, {
    drop: () => {},
    paper: (name) => `papers/${name}.md`,
    ask: async (step, seat, _brief, schema, thread) => {
      if (step === "1-discover-gpt") throw new Error("Usage limit reached.");
      const value = fill(schema as any, (key, path) => {
        if (key === "contextId") return run.contextId;
        if (key === "issues") {
          return [
            {
              title: `Finding by slot`,
              severity: "MAJOR",
              anchor: "files/msa.md Section 7.1",
              quote: "",
              claim: "Claim",
              evidence: "Proof",
              remedy: "Fix",
              confidence: 80,
              falsificationTest: "Test",
            },
          ];
        }
        if (key === "stance") return "challenge";
        if (key === "rationale") return "Substantive counter-argument grounded in Section 7.";
        if (key === "counterEvidence") return "Verified files/msa.md Section 7.1.";
        if (key === "ruling" && path.startsWith("adjudications.")) return "adopted";
        if (key === "epistemicIndependence" || key === "falsificationRigor" || key === "evidenceGrounding" || key === "logicalCoherence") return 4;
        if (key === "confidence" || key === "overallConfidence" || key === "finalConfidence") return 82;
        return undefined;
      });
      return { thread: thread ?? `thread-${seat.id}`, value: value as any };
    },
  });

  assert.equal(Object.keys(result.aliases).length, 3);
  assert.ok("gpt-backup" in result.aliases);
  assert.equal(result.roles["gpt-backup"].title, run.roles!.gpt.title);
  assert.equal(result.replaced?.length, 1);
  assert.equal(result.replaced![0].originalSeat, "gpt");
  assert.equal(result.replaced![0].replacementSeat, "gpt-backup");

  rmSync(run.dir, { recursive: true, force: true });
});

test("classic council mode records anti-sycophancy alerts and optional specialist roles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "council-rigor-"));
  writeFileSync(join(dir, "case.md"), "# Pricing\n\nRaise prices?\n");
  const { contextId } = await buildDossier(dir, join(dir, "dossier"));
  const seat = (id: string, name: string) => ({ id, name, instance: id, model: id, options: {} });
  const seats = [seat("gpt", "GPT"), seat("claude", "Claude"), seat("gemini", "Gemini")];
  const run: Run = {
    id: "pricing/rigor",
    ...readCase("# Pricing\n\nRaise prices?\n"),
    root: dir,
    dir,
    contextId,
    seats,
    web: false,
    roles: resolveRoles(seats, { preset: "strategy", force: true }),
  };

  const result = await hold(run, {
    drop: () => {},
    paper: (name) => `papers/${name}.md`,
    ask: async (step, _seat, _brief, schema, thread) => {
      const value = fill(schema as any, (key) => {
        if (key === "contextId") return run.contextId;
        if (key === "checked") return "Checked calculations and facts against case.md.";
        if (key === "right" || key === "c1" || key === "c2" || key === "c3") return 9;
        if (key === "problems") return [];
        if (key === "broken") return "";
        return undefined;
      });
      return { thread: thread ?? `t-${step}`, value: value as any };
    },
  });

  assert.ok(result.rigor!.alerts.some((a) => a.code === "SYCOPHANCY_ALERT"));
  assert.match(page(result), /Anti-sycophancy alerts/);
  rmSync(dir, { recursive: true, force: true });
});

test("CLI runs tribunal mode start, failover, crash-safe resume, and presets end-to-end", () => {
  const root = mkdtempSync(join(tmpdir(), "council-cli-tribunal-"));
  for (const part of ["bin", "lib", "seats.json", "package.json"]) {
    cpSync(join(project, part), join(root, part), { recursive: true });
  }
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "cases", "audit"), { recursive: true });
  writeFileSync(join(root, "cases", "audit", "case.md"), "# Q4 Audit\n\nAudit Q4 numbers.\n");
  const env = { ...process.env, FAKE_T3: root, T3CODE_CLI_PATH: join(project, "test", "fake-t3.ts") };
  const runCli = (...args: string[]) =>
    spawnSync(process.execPath, [join(root, "bin", "council.ts"), ...args], { env, encoding: "utf8" });

  separateArbiter(root);
  const presetsOut = runCli("presets");
  assert.equal(presetsOut.status, 0);
  assert.match(presetsOut.stdout, /"id": "lawyers"/);
  assert.match(presetsOut.stdout, /"id": "accountants"/);

  writeFileSync(join(root, "down"), '"rubricScores"');
  const firstTry = runCli("start", "audit", "--mode", "tribunal", "--preset", "accountants");
  assert.equal(firstTry.status, 1);
  assert.match(firstTry.stderr, /council\.ts resume audit/);

  rmSync(join(root, "down"));
  const resumed = runCli("resume", "audit");
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /The adversarial tribunal has finished "Q4 Audit"/);

  const runDir = join(root, "cases", "audit", "runs", readdirSync(join(root, "cases", "audit", "runs"))[0]);
  for (const f of ["result.html", "result.md", "result.json", "answer.md", "blackboard.md"]) {
    assert.ok(existsSync(join(runDir, f)), f);
  }
  const saved = JSON.parse(readFileSync(join(runDir, "result.json"), "utf8"));
  assert.equal(saved.mode, "tribunal");
  assert.equal(saved.preset, "accountants");
  rmSync(root, { recursive: true, force: true });
});

test("self-improve snapshots Council codebase safely (including SKILL.md, excluding private cases) and runs end-to-end", () => {
  const root = mkdtempSync(join(tmpdir(), "council-self-improve-"));
  for (const part of ["bin", "lib", "test", "seats.json", "package.json", "AGENTS.md", "README.md", ".agents"]) {
    cpSync(join(project, part), join(root, part), { recursive: true });
  }
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "cases", "secret-client"), { recursive: true });
  writeFileSync(join(root, "cases", "secret-client", "case.md"), "# Secret Client Deal\nTop secret terms.\n");

  const env = { ...process.env, FAKE_T3: root, T3CODE_CLI_PATH: join(project, "test", "fake-t3.ts") };
  const runCli = (...args: string[]) =>
    spawnSync(process.execPath, [join(root, "bin", "council.ts"), ...args], { env, encoding: "utf8" });

  const dry = runCli("self-improve", "--dry-run", "--focus", "Reduce token spend by 30%");
  assert.equal(dry.status, 0, dry.stderr);
  const dryJson = JSON.parse(dry.stdout);
  assert.equal(dryJson.web, true);
  assert.match(dryJson.nextCommand, /--rotation balanced/);
  const planFromNext = runCli("plan", "self-improve", "--mode", "tribunal", "--preset", "self-improve", "--rotation", "balanced", "--web");
  assert.equal(planFromNext.status, 0, planFromNext.stderr);
  assert.ok(existsSync(join(root, "cases", "self-improve", "sources", "lib", "council.ts")));
  assert.ok(existsSync(join(root, "cases", "self-improve", "sources", "SKILL.md")));
  assert.ok(!existsSync(join(root, "cases", "self-improve", "sources", "cases")));
  assert.match(readFileSync(join(root, "cases", "self-improve", "case.md"), "utf8"), /Reduce token spend by 30%/);

  const live = runCli("self-improve", "--failover");
  assert.equal(live.status, 0, live.stderr);
  assert.match(live.stdout, /The adversarial tribunal has finished "Council Self-Improvement & Protocol Evolution Audit"/);
  const runDir = join(root, "cases", "self-improve", "runs", readdirSync(join(root, "cases", "self-improve", "runs"))[0]);
  const indexMd = readFileSync(join(runDir, "dossier", "INDEX.md"), "utf8");
  assert.match(indexMd, /files\/SKILL\.md/);
  const saved = JSON.parse(readFileSync(join(runDir, "result.json"), "utf8"));
  assert.equal(saved.preset, "self-improve");
  assert.ok(Object.values(saved.roles).some((r: any) => /SOTA Multi-Agent Research/.test(r.title)));
  assert.ok(Object.values(saved.roles).some((r: any) => /Anti-Bloat Skeptic/.test(r.title)));
  rmSync(root, { recursive: true, force: true });
});
