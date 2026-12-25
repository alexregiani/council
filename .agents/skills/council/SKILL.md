---
name: council
description: Put any question, document, spreadsheet, contract, or codebase to AIs from different companies (OpenAI, Anthropic, Google) in either classic peer-rated Council mode (best answer wins) or Adversarial Tribunal mode (orthogonal specialist roles, Shared Blackboard issue ledger, anti-sycophancy linting, decoupled Arbiter synthesis, and Human Escalation Cards).
---

# Hold a Council or Adversarial Tribunal

You set the task, choose the right mode, and start the run. You do not answer the task yourself: an answer from you would steer the others.

## Instant Help (`$council help`)

If the user typed `$council help`, `/council help`, or asked *"what can council do?"* / *"show council options"*, **do NOT start a run**. Immediately run `node bin/council.ts help` and present a crisp, readable cheat sheet of the two modes (`council` vs `tribunal`), built-in presets & assignable role keys, AI/Judge assignment, key flags (`--shard`, `--failover`, `--quick`, `--web`), and exported `deliverables/` files, then ask if they want to launch a run.

## 0. Interactive Picker (Whenever Options Aren't Already Specified)

If the user invoked `$council` / `/council` without explicitly specifying mode, preset, or flags, **do not ask them to type CLI flags**. Immediately call the interactive multiple-choice question tool (`ask_question` / `AskUserQuestion`) so they can click their selections:

1. **Mode:**
   - `(Recommended) Adversarial Tribunal` — Orthogonal specialists cross-examine each other on a Shared Blackboard + decoupled Arbiter synthesizes one deliverable + Human Escalation Cards
   - `Classic Council` — 3 independent full answers, bias-corrected peer scoring, confrontation, best answer wins
   - `Head-to-Head Benchmark (Solo vs. Council vs. Tribunal)` — Runs single AIs alone vs. Council/Tribunal on the same locked dossier + blind cross-family judges -> exports CSVs, `.xlsx`, and SVG Pareto/Win-Matrix charts (`council benchmark`)
2. **Specialist Panel / Preset** *(put the best-matching preset first with `(Recommended)` based on the user's task/files, and offer the most relevant options from the 17 built-in presets below)*:
   - **Core Domain Panels:**
     - `Lawyers (contracts & redlines)` — `--preset lawyers` (`liability`, `commercial`, `litigator`)
     - `Accountants (GAAP/IFRS & forensic audit)` — `--preset accountants` (`forensic`, `gaap`, `cfo`)
     - `Implementation (architecture, code & security)` — `--preset implementation` (`systems`, `simplicity`, `security`)
     - `Strategy (product, GTM & investment red-team)` — `--preset strategy` (`mechanism`, `economics`, `premortem`)
   - **Product & Engineering Delivery Panels:**
     - `Discovery (MVP scope, UX states & binary acceptance specs)` — `--preset discovery` (`mvp`, `flows`, `stack`)
     - `Rescue (stalled/vibe-coded app triage, secrets & rescue-vs-rewrite)` — `--preset rescue` (`exposure`, `triage`, `product`)
     - `AI Workflow (AGENTS.md/CLAUDE.md, CI ratchets & MCP guardrails)` — `--preset ai-workflow` (`context`, `gates`, `guardrails`)
     - `DevOps & Hardening (CI/CD, cloud migration, MVSP & backup restores)` — `--preset devops` (`infra`, `hardening`, `sre`)
   - **Growth, Advertising, Copywriting & Design Panels:**
     - `Ad & Growth Agency (client hunter + direct-response copywriter + art director)` — `--preset agency` (`hunter`, `copywriter`, `artdirector`)
     - `Client Outbound & Sales (prospecting triggers, cold DMs/emails & triage close)` — `--preset outbound` (`prospecting`, `outreach`, `closer`)
     - `Design & UI/UX (editorial/product art direction, UX states, tokens & accessibility)` — `--preset design` (`visual`, `interaction`, `accessibility`)
     - `Brand & Case-Study Proof (plain voice, metric provenance & forbidden claims)` — `--preset brand` (`voice`, `evidence`, `claims`)
   - **Studio Deal, Operations & Governance Panels:**
     - `Proposal & SOW Gate (fixed-price margin floors, refund cash gap & scope)` — `--preset proposal` (`margin`, `scope`, `promises`)
     - `Cross-Doc Consistency (multi-file numbers, hold flags & promise drift)` — `--preset consistency` (`numbers`, `policy`, `buyer`)
     - `Cross-Border Ops (multi-country tax, contractor IP, GDPR & Tech E&O)` — `--preset cross-border` (`tax`, `workforce`, `coverage`)
   - **Meta & Custom Panels:**
     - `Self-Improve (audit & upgrade Council itself)` — runs `council self-improve` (`research`, `systems`, `antibloat`)
     - `Custom / General` — Classic Council default or bespoke `--role "Title::Lens::Mandate"`
3. **Options** *(multi-select)*:
   - `Quota failover (Recommended)` — `--failover`
   - `Sharded Swarm Pre-Scan (for large contracts/workbooks/repos)` — `--shard`
   - `Web search` — `--web`
   - `Quick early exit (Classic mode only)` — `--quick`
   - `Skip 4-axis rubric (Tribunal mode only)` — `--no-rubric`
4. **Model Roster & Who Does What** *(ask only if the user hasn't mentioned models/assignments)*:
   - `Default: GPT-6.3 + CL Personal + Gemini, randomized roles (Recommended)` — uses default `seats.json`
   - `Pin specific AI to specific role / Judge` — ask who takes which role (pass `--assign <seatId>=<roleKey>` and/or `--arbiter <seatId>`)
   - `Single provider / 3 different models` — ask which provider, write a temp `cases/<name>/seats.json`, pass `--seats-file`
   - `Same model ×3` — ask which model, write a temp `cases/<name>/seats.json`, pass `--seats-file`
   - `Custom cross-provider mix` — ask which models, write a temp `cases/<name>/seats.json`, pass `--seats-file`

Once the user clicks their choices, proceed straight to Step 1 (or straight to `node bin/council.ts self-improve` if they picked **Self-Improve**).

## Choose the Right Mode

- **`council` (default — Best Answer Wins):** Best for open decisions, writing, strategic recommendations, or architecture proposals where you want 3 independent complete answers, bias-corrected peer scoring, confrontation, and one crisp winner (plus optional `--preset` / `## Roles`).
- **`tribunal` (`--mode tribunal` — Adversarial Blackboard & Synthesis):** Best for **contract revision (`--preset lawyers`)**, **accounting / financial audits (`--preset accountants`)**, **implementation / security RFC red-teaming (`--preset implementation`)**, **strategy stress-testing (`--preset strategy`)**, or **any custom multi-specialist panel (`--role "Title::Lens::Mandate"`)** where orthogonal specialists should hunt distinct flaws, cross-examine each other's claims on a Shared Blackboard, and have a decoupled Arbiter synthesize all surviving fixes + escalate genuine human value trade-offs.

## 1. Write the case

Make `cases/<short-name>/case.md` in the user's language:

```markdown
# A short title

## Task

What to do or decide, in the user's words, and what they want to get back.

## Facts

What they told you that matters: the situation, the limits, what they have tried.

## What a good answer does

- Name: what it means here
```

Optional sections in `case.md` (or pass as CLI flags):
- `## Mode`: `council` or `tribunal`
- `## Preset`: `lawyers`, `accountants`, `implementation`, `strategy`, `discovery`, `rescue`, `ai-workflow`, `devops`, `agency`, `outbound`, `design`, `brand`, `proposal`, `consistency`, `cross-border`, `self-improve`, or `custom`
- `## Perspective`: e.g., `Representing the SaaS supplier`
- `## Roles`: custom orthogonal seats (`- Role Title: Analytical lens | Falsification mandate`)

Copy every file that matters into `cases/<short-name>/sources/`. Word (`.docx`, `.doc` with clause numbering & tracked changes), Excel (`.xlsx`, `.xls` with values & formulas), PDF, images, CSV, and code all work automatically.
- **Self-improvement mode:** Whenever the user asks Council to audit, upgrade, or evolve itself against newer research or find bugs we missed, run the built-in command in the background:
  ```sh
  node bin/council.ts self-improve --failover
  ```
  It automatically snapshots `bin/`, `lib/`, `seats.json`, and `SKILL.md` (excluding private `cases/`), enables `--web` so the panelists research the latest multi-agent techniques online, pits a Research Scout vs. Systems Auditor vs. Anti-Bloat Skeptic, and hands back an Evolution Blueprint + Human Escalations for approval before any edits are made. (Pass `--focus "..."` for targeted audits or `--no-web` for offline code-only audits.)

## 2. Start it

It takes 10 to 30 minutes, so run it in the background as a standalone command:

```sh
# Classic peer-rated Council
node bin/council.ts start <short-name>

# Head-to-Head Blind Benchmark (Solo AIs vs. Classic Council vs. Adversarial Tribunal -> CSVs + .xlsx + SVG charts)
node bin/council.ts benchmark <short-name> --preset lawyers --failover

# Longitudinal Cross-Case Hard Telemetry Aggregator (-> cases/_metrics/all-metrics.xlsx & CSVs)
node bin/council.ts stats
```

Useful flags:
- `--mode tribunal` — Use 5-phase Adversarial Blackboard + Proof-Over-Plurality Arbiter + Post-Synthesis Verification (`5-verify`).
- `--preset <id>` — Assign orthogonal specialist lenses (`lawyers`, `accountants`, `implementation`, `strategy`, `discovery`, `rescue`, `ai-workflow`, `devops`, `agency`, `outbound`, `design`, `brand`, `proposal`, `consistency`, `cross-border`, `self-improve`, `custom`; run `node bin/council.ts presets` or `help` to inspect role keys).
- `--assign <seatId>=<roleKey>` — Explicitly assign which AI plays which specialist role (e.g. `--assign gpt=forensic --assign claude=gaap --assign gemini=cfo`), or `--pin-roles` to pin preset roles in `seats.json` order.
- `--arbiter <seatId>` — Choose which AI acts as the Decoupled Arbiter (e.g. `--arbiter claude`).
- `--shard` — Run a Sharded Swarm Pre-Scan (`0-shard-*`) across semantic sections/sheets/files in ephemeral worker threads before Phase 1 on large dossiers.
- `--perspective "..."` — Lock stakeholder perspective.
- `--role "Title::Lens::Mandate"` — Repeatable bespoke role definitions for any domain.
- `--failover` — Automatically swap in backup providers from `seats.json` if a primary seat or Arbiter fails.
- `--quick` — (Classic `council` mode) Opt-in early stop after Round 2 only when all 6 strict consensus floors pass.
- `--no-rubric` / `--no-verify` — (Tribunal mode) Omit the 4-axis rubric or skip Phase 5 post-synthesis check on oversized budget runs.
- `--web` — Allow web search when current external facts are required.

Tell the user which mode and seats started, about how long it takes, and that they can watch the live threads in T3 Code. End your turn and wait for completion wakeup; its last lines tell you how to publish `result.html` via `html_preview` -> `html_render`.

## 3. Afterwards (Plan-Mode Approval Checkpoint)

- **For `self-improve` or any `tribunal` run:** Treat the finished report like **Plan Mode** — do **not** edit any source files yet. After rendering `result.html` inline, read `result.json` (`humanEscalations`, `issues`, `answer`) and walk the user through any **Human Escalation Cards** (Option A / Option B / Modify) plus the proposed changes. Wait for the user to approve, cherry-pick, or modify the plan before applying edits and running `npm test`.
- Answer follow-ups from `result.json`, `blackboard.md` (in tribunal mode), and `papers/`. `answer.md` is the final answer/deliverable verbatim.
- If the user has a new fact or disagrees with something, add it to `case.md` and start again. Prior runs stay archived in `cases/<short-name>/runs/`.
- If stopped or interrupted, run `node bin/council.ts resume <short-name>` in the background — completed steps in `steps/` are never repeated.
- Check progress anytime via `log.txt` in the run folder.
