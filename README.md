# Council

Ask anything — or hand over a Word contract, Excel financial model, PDF, or codebase. GPT, Claude, and Gemini work from the exact same locked dossier in **T3 Code** on the subscriptions you already have, argue rigorously without knowing whose work is whose, and hand back a verified result + interactive report.

## Quick Start

### Prerequisites
- **Node.js `>= 22.18`** (uses native TypeScript stripping)
- **[T3 Code](https://github.com/pingdotgg/t3code)** installed and running (CLI at `~/.t3/bin/t3`, or set `T3CODE_CLI_PATH`)
- At least **2 AI providers** signed in inside T3 Code (3+ from different model families recommended)
- *(Optional)* macOS `textutil` for legacy `.doc` / `.rtf` / `.odt` files (`.docx`, `.xlsx`, `.xlsm`, `.xls`, `.ods`, `.pdf`, images, CSV, and code work cross-platform)

### Install & Configure
```sh
git clone https://github.com/alexregiani/council.git
cd council
npm install
npm test
```

1. **Configure `seats.json`** (see [seats.example.json](./seats.example.json)) to match your T3 Code provider instance IDs and models (2–5 primary `seats`, an optional decoupled `arbiter` for tribunal mode, and optional `fallbacks` for `--failover`), then run `node bin/council.ts doctor` to verify Node `>= 22.18`, T3 Code connectivity, and model-family diversity.
2. **Register the folder as a project in T3 Code** (or run `node bin/council.ts install-global` to install the `/council` skill globally for `~/.agents/skills/council` and `~/.claude/skills/council`).
3. **Run your first case** either by asking in a T3 Code thread inside this project, or manually from the CLI:
   ```sh
   mkdir -p cases/my-case/sources
   # Add your task in cases/my-case/case.md (starting with "# Short Title")
   # Drop any Word, Excel, PDF, CSV, image, or code files into cases/my-case/sources/
   node bin/council.ts start my-case --mode tribunal --preset lawyers --failover
   ```
   *(All user material inside `cases/` is gitignored and never leaves your machine except to your configured providers.)*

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
0. **Optional Sharded Swarm Pre-Scan (`--shard`):** Splits huge contracts, multi-sheet workbooks, or multi-file codebases along semantic boundaries into ephemeral worker threads first, preventing "lost-in-the-middle" blind spots.
1. **Blind discovery under orthogonal roles (up to 12 findings/seat):** 17 built-in presets across core domains (`lawyers`, `accountants`, `implementation`, `strategy`), product & engineering delivery (`discovery`, `rescue`, `ai-workflow`, `devops`), growth/advertising/copy/design (`agency`, `outbound`, `design`, `brand`), studio deal/ops/governance gates (`proposal`, `consistency`, `cross-border`), and meta/custom (`self-improve`, `custom`) — or bespoke `--role` seats, with optional `--assign gpt=hunter --assign claude=copywriter --assign gemini=artdirector` or `--pin-roles` to match specific models to specific strengths.
2. **Anonymized grounded cross-examination:** Every peer claim is cross-examined as `challenge`, `strengthen`, or `verify` (requiring dossier proof for every stance) plus a **second-order conflict hunt**.
3. **Selective evidence-gated rebuttal:** Authors defend, refine, or concede contested claims with concrete proof, vote on Round-2 conflicts, and file non-negotiable dissents.
4. **Proof-Over-Plurality Decoupled Arbiter + Human Escalation Cards:** An isolated 4th judge model enforces **Proof-Over-Plurality** (an unrefuted 1-seat calculation or clause proof overrides a 2-seat majority opinion), grades a **4-axis Epistemic Rigor Rubric (1–5)**, synthesizes one deliverable, and surfaces **Option A vs. Option B Human Decision Cards**.
5. **Post-Synthesis Verification (`5-verify` / `6-repair`) + Verified Office/Code Exports:** Panelists audit the final synthesis so zero adopted rulings are dropped or broken, and Council automatically exports **`deliverables/deliverable.docx`**, **`deliverables/tables.xlsx`**, **`.csv`**, and **`changes.patch`** with deterministic **Debit = Credit journal balance** and **code syntax** checks.

## Use It in T3 Code

Open the **Council** project in T3 Code (or run `node bin/council.ts install-global` to use `/council` from any project) and ask:

> Should we build our own billing or use Stripe? We are three people and launch in March.

> Run a tribunal with 3 lawyers on this MSA contract. We are the supplier.

> Run a tribunal with 3 accountants auditing these Q4 spreadsheets and financial package.

> Run a tribunal with 3 engineers red-teaming our payment webhook RFC.

## CLI Reference

```sh
# Classic peer-rated Council (add --quick for opt-in Round-2 early exit on unanimous high-confidence consensus)
council start <case> [--web] [--failover] [--quick]

# Adversarial Tribunal with any of the 17 domain presets or custom roles
council start <case> --mode tribunal --preset agency --assign gpt=hunter --assign claude=copywriter --assign gemini=artdirector --failover
council start <case> --mode tribunal --preset outbound --web --failover
council start <case> --mode tribunal --preset design --failover
council start <case> --mode tribunal --preset lawyers --perspective "Supplier" --failover
council start <case> --mode tribunal --preset proposal --perspective "Software Studio" --failover
council start <case> --mode tribunal --preset rescue --shard --failover
council start <case> --mode tribunal --preset consistency --shard --failover
council start <case> --mode tribunal --preset accountants --failover
council start <case> --mode tribunal --role "FDA Counsel::Regulatory approval::Reject unsupported claims" --role "Biostatistician::Trial power::Attack sample size"

# Head-to-Head Blind Benchmark (Solo AIs vs. Classic Council vs. Tribunal -> CSVs, benchmark.xlsx & SVG charts)
council benchmark <case> [--methods solo,council,tribunal] [--solo gpt,claude,gemini] [--preset <id>] [--failover]

# Aggregate hard telemetry across all historical runs & benchmarks into cases/_metrics/ (.csv + all-metrics.xlsx)
council stats

# Recursive self-improvement audit (snapshots Council's own code + searches online for SOTA upgrades)
council self-improve --failover [--focus "..."] [--no-web]

# Resume an interrupted or stopped run (works for both modes, zero repeated work)
council resume <case>

# Verify Node >= 22.18, T3 Code connection, seats.json diversity, and optional exporters
council doctor

# List built-in role presets
council presets

# Install /council globally (~/.agents, ~/.claude, ~/.claude_personal) + ~/.local/bin/council CLI shortcut
node bin/council.ts install-global
```

## Good to Know

- **Quota failover (`--failover`):** If a primary seat in `seats.json` (like Codex) hits its usage limit in Round 1, `--failover` automatically swaps in a configured backup seat from `fallbacks` in `seats.json` to keep a full 3-AI panel running. Without `--failover`, Council continues cleanly with the remaining 2 seats.
- **Self-audits:** Run `node bin/council.ts self-improve --failover` to snapshot Council's own codebase (excluding private `cases/`), research newer multi-agent workflows online, and hand back a Plan-Mode Evolution Blueprint without modifying files.
- **Tests:** Run `npm test` (runs strict `tsc --noEmit` + full unit & CLI integration suite) after any change.
- **License:** [MIT](./LICENSE).
