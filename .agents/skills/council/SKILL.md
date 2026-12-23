---
name: council
description: Put any question, document, spreadsheet, contract, or codebase to AIs from different companies (OpenAI, Anthropic, Google) in either classic peer-rated Council mode (best answer wins) or Adversarial Tribunal mode (orthogonal specialist roles, Shared Blackboard issue ledger, anti-sycophancy linting, decoupled Arbiter synthesis, and Human Escalation Cards).
---

# Hold a Council or Adversarial Tribunal

You set the task, choose the right mode, and start the run. You do not answer the task yourself: an answer from you would steer the others.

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
- `## Preset`: `lawyers`, `accountants`, `implementation`, `strategy`, or `custom`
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

# Adversarial Tribunal (e.g., 3 lawyers, 3 accountants, 3 engineers, or custom)
node bin/council.ts start <short-name> --mode tribunal --preset lawyers --failover
```

Useful flags:
- `--mode tribunal` — Use 4-phase Adversarial Blackboard + Decoupled Arbiter synthesis.
- `--preset lawyers|accountants|implementation|strategy|self-improve|custom` — Assign orthogonal specialist lenses.
- `--perspective "..."` — Lock stakeholder perspective.
- `--role "Title::Lens::Mandate"` — Repeatable bespoke role definitions for any domain.
- `--failover` — Automatically swap in backup providers from `seats.json` if a primary seat or Arbiter fails.
- `--quick` — (Classic `council` mode) Opt-in early stop after Round 2 only when all 6 strict consensus floors pass (`agreed`, not close, leader `>= 85`, all `right >= 8`, 0 problems, 0 unsure).
- `--no-rubric` — (Tribunal mode) Omit the 4-axis Advocate rubric scores on oversized runs.
- `--web` — Allow web search when current external facts are required.

Tell the user which mode and seats started, about how long it takes, and that they can watch the live threads in T3 Code. End your turn and wait for completion wakeup; its last lines tell you how to publish `result.html` via `html_preview` -> `html_render`.

## 3. Afterwards (Plan-Mode Approval Checkpoint)

- **For `self-improve` or any `tribunal` run:** Treat the finished report like **Plan Mode** — do **not** edit any source files yet. After rendering `result.html` inline, read `result.json` (`humanEscalations`, `issues`, `answer`) and walk the user through any **Human Escalation Cards** (Option A / Option B / Modify) plus the proposed changes. Wait for the user to approve, cherry-pick, or modify the plan before applying edits and running `npm test`.
- Answer follow-ups from `result.json`, `blackboard.md` (in tribunal mode), and `papers/`. `answer.md` is the final answer/deliverable verbatim.
- If the user has a new fact or disagrees with something, add it to `case.md` and start again. Prior runs stay archived in `cases/<short-name>/runs/`.
- If stopped or interrupted, run `node bin/council.ts resume <short-name>` in the background — completed steps in `steps/` are never repeated.
- Check progress anytime via `log.txt` in the run folder.
