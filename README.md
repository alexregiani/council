# Council

Ask anything — or hand over a Word contract, Excel financial model, PDF, or codebase. GPT, Claude, and Gemini work from the exact same locked dossier in **T3 Code** on the subscriptions you already have, argue rigorously without knowing whose work is whose, and hand back a verified result + interactive report.

## Two Modes in One Project

### 1. Classic Council (`council` — Default, Best Answer Wins)
Best for decisions, plans, writing, or open-ended problems:
1. **Same files:** `.docx` (clause numbers + tracked changes), `.xlsx` (values + `{=formulas}`), `.pdf`, images, and code are extracted once, `chmod 0444`-locked, and SHA-256 verified (`contextId`).
2. **Alone:** Each AI does the whole task independently.
3. **Bias-corrected peer rating:** Anonymous circular reading order; strict/lenient rater bias removed mathematically (`fair()`); correctness counts for half with a `< 5/10` veto.
4. **Confrontation & improvement:** Each answers every criticism and improves.
5. **Re-rating + Fix/Confirm veto:** Serious flaws left in the winner get one targeted fix that peers can veto if it breaks anything.

### 2. Adversarial Tribunal (`--mode tribunal` — Orthogonal Specialists + Blackboard Synthesis)
Best for **3 lawyers revising a contract**, **3 accountants auditing numbers**, **3 engineers red-teaming an implementation**, or **any custom specialist panel** where combining the best surviving fixes beats picking one draft:
1. **Blind discovery under orthogonal roles:** Built-in presets (`lawyers`, `accountants`, `implementation`, `strategy`) or custom `--role "Title::Lens::Mandate"` seats so panelists hunt genuinely distinct risks instead of overlapping.
2. **Anonymized forced-falsification cross-examination:** Every peer claim is cross-examined as `challenge`, `strengthen`, or `verify` (with mandatory falsification retry gate + anti-sycophancy linter) plus a **second-order conflict hunt**.
3. **Evidence-gated rebuttal:** Authors must lock `maintained`, `refined`, or `conceded` with concrete proof (penalizing premature capitulation and dogmatic stonewalling), vote on contested issues, and file non-negotiable dissents.
4. **Decoupled Arbiter + Human Escalation Cards:** An isolated 4th judge model grades each Advocate on a **4-axis Epistemic Rigor Rubric (1–5)**, adjudicates every Blackboard issue, synthesizes one ready-to-use final deliverable (`answer.md`), and surfaces side-by-side **Option A vs. Option B Human Decision Escalation Cards** for genuine value trade-offs.

## Use It in T3 Code

Open the **Council** project in T3 Code (or run `node bin/council.ts install-global` to use `/council` from any project) and ask:

> Should we build our own billing or use Stripe? We are three people and launch in March.

> Run a tribunal with 3 lawyers on this MSA contract. We are the supplier.

> Run a tribunal with 3 accountants auditing these Q4 spreadsheets and financial package.

> Run a tribunal with 3 engineers red-teaming our payment webhook RFC.

## CLI Reference

```sh
# Classic peer-rated Council
node bin/council.ts start <case> [--web] [--failover]

# Adversarial Tribunal with domain preset or custom roles
node bin/council.ts start <case> --mode tribunal --preset lawyers --perspective "Supplier" --failover
node bin/council.ts start <case> --mode tribunal --preset accountants --failover
node bin/council.ts start <case> --mode tribunal --role "FDA Counsel::Regulatory approval::Reject unsupported claims" --role "Biostatistician::Trial power::Attack sample size"

# Recursive self-improvement audit (snapshots Council's own code + searches online for SOTA upgrades)
node bin/council.ts self-improve --failover [--focus "..."] [--no-web]

# Resume an interrupted or stopped run (works for both modes, zero repeated work)
node bin/council.ts resume <case>

# List built-in role presets
node bin/council.ts presets

# Install /council skill globally into ~/.agents/skills/council and ~/.claude/skills/council
node bin/council.ts install-global
```

## Good to Know

- **Quota failover (`--failover`):** If a primary seat in `seats.json` (like Codex) hits its usage limit in Round 1, `--failover` automatically swaps in a configured backup seat from `fallbacks` in `seats.json` to keep a full 3-AI panel running. Without `--failover`, Council continues cleanly with the remaining 2 seats.
- **Self-audits:** You can audit Council itself by copying a snapshot of `lib/`, `bin/`, and `seats.json` into `cases/self-audit/sources/` and running `node bin/council.ts start self-audit --mode tribunal --preset implementation`.
- **Tests:** Run `npm test` after any change.
