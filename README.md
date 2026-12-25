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

## How Council chooses models

In T3 Code, ask `$council plan: brainstorm names for an internal tool` for a preview. Or try `$council review this supplier agreement before signature`. The host AI assesses reasoning difficulty, harm from an error and responsibility for the outcome. It passes those assessments into the CLI. The CLI also works alone with local rules. Neither path needs a separate model call for routing.

```sh
council plan my-case --mode tribunal --preset lawyers
council start my-case --mode tribunal --preset lawyers
council start my-case --difficulty low --risk high --responsibility high
council benchmark my-case --routing auto
```

- **Auto** is the default for normal runs. Each axis takes `low`, `medium` or `high`. The highest level sets the initial tier. Calibration can adjust eligible choices as described below. A tribunal judge goes one tier higher, up to premium. Failover seats keep their base models. Model and effort stay fixed throughout each thread.
- **Local rules** scan the case, filenames and extracted text. Sensitive domains, approval language, complex reasoning, sharding, at least 12 sources or 40,000 characters can force premium. Research, attachments, 4,000 characters or an ambiguous task normally require at least standard. Short routine tasks can use economy. Low assessments cannot erase sensitive signals. Keywords can miss context or overreact. Images are not visually classified by the CLI. Inspect the preview and flag high stakes explicitly when needed.
- **Fixed** uses the original base models. Use `--routing fixed` for a controlled run. An explicit `--arbiter` pins that seat's base model. Benchmarks default to fixed unless you request auto or supply an assessment. Benchmark judges always use the base models. Resume uses the stored roster.
- **Audit** the plan in `run.json`, `telemetry.json` or benchmark `routing.json`. Step CSVs and Excel include policy, assessments, tier and requested effort alongside the requested model. Prices and effective token charges are unknown. These are configurable relative tiers, with no claim of measured savings or quality parity. Compare fixed and auto on the same cases before trusting a cost advantage.

### Learn from blind comparisons

```sh
council calibrate homepage-a --mode tribunal --preset design
council router
council plan homepage-b --mode tribunal --preset design
```

Calibration spends provider quota on two or three full panels and a round of blind judging. Run it explicitly on representative cases with frozen sources. Each tier gets the same dossier, role assignments and alias seed. Fixed judges from at least two recognized families see shuffled anonymous entries. Every judge must finish. A per-case report and measurements live in `cases/<case>/calibrations/<stamp>/`. Ordinary panel votes and unrelated solo benchmarks never count as training data.

The router matches mode, preset, broad task category, assessments, model profiles and review settings. For a repeated dossier fingerprint only the most recent completed calibration counts. `council router` lists the groups and writes `cases/_metrics/routing.csv`. Normal runs consult these records automatically. Auto benchmarks exclude the target dossier from learning. Changing models or effort creates a new group.

- High risk, high decision responsibility or high difficulty locks the premium tier and blocks lower-tier trials. A client contract or tax task belongs here even for a trivial edit. Medium risk or responsibility excludes economy.
- Until a group has **8 distinct dossiers**, the initial rules apply. After that the router picks the lowest configured tier with a mean blind score of at least 80/100, mean correctness of at least 8/10 on every dossier, zero critical flags, a mean loss of at most 2 points against premium and no individual loss above 5. If all tiers fail it selects premium and recommends human review.
- These thresholds are engineering defaults. Judge ratings can be wrong, and eight cases do not establish statistical equivalence. The objective is the lowest eligible configured tier. Token estimates and wall time are reported separately. Validate on held-out cases and compare actual provider charges before claiming savings.

### When a provider stops

For high risk or high decision responsibility, Council requires the full scheduled review. With `--failover` it can use an explicitly configured backup on another account with the identical model and options during initial discovery or adjudication. Later rounds retain their original reviewers. A missing required response pauses the run after the other responses have checkpointed. A failed final check never counts as approval.

On ordinary work, `--failover` allows the configured backups at initial review and adjudication. The panel may otherwise continue with at least two survivors and reports missing coverage. Use `--require-all` to require all scheduled responses. Benchmarks require all scheduled participants and judges. Calibration also forbids substitutions.

```sh
council resume my-case                         # latest run
council resume my-case --run <stamp>           # exact run from pause.json
council benchmark my-case --resume
council calibrate my-case --resume
```

### Automatic resumption and notifications

Install the scheduler once for your checkout. On macOS this registers a per-user LaunchAgent that checks for due work every minute while logged in. An overdue job runs on the next check after wake or login. The worker processes jobs serially. Linux with systemd can use the same commands. On other systems run `council retry-due` every minute with a user scheduler. Without a worker, queued runs remain paused until you resume them.

```sh
council scheduler install
council scheduler test
council scheduler status
council notifications
council retries
council cancel-retry my-case --run 2026-12-25-185500-991
council scheduler remove
```

- **Timing.** The CLI saves its checkpoint and exits. Quota and rate errors schedule a retry after the latest recognized provider reset plus one minute. Supported hints include relative durations, local or UTC clocks, ISO timestamps and Retry-After. Without a recognized hint, the backoff is 1, 2 and 4 hours for quota, or 2, 4 and 8 minutes for rate limits. When T3 reports a generic quota error, Council also checks the failed turn for a provider warning with a reset time. It ignores warnings from other turns and user messages.
- **Limits.** Up to three automatic attempts per checkpoint within 24 hours of the first pause, with each attempt reserved before starting provider work. A read-only T3 connection check times out after 15 seconds. While offline, Council checks again after 10 minutes, then 20, then every 40. These checks use no provider retries and stop at 36 consecutive failures or the original 24-hour deadline, whichever comes first. Jobs beyond that window need manual attention. Oversized contexts, billing problems and unrelated failures stay manual. Detection depends on the provider error text. The timer cannot revive a stopped host chat or a run killed before saving a pause.
- **Control.** `--no-auto-resume` leaves a pause for manual attention. Cancelling a queued retry preserves completed work. `scheduler remove` stops the worker for this checkout and leaves the queue intact. An explicit manual resume can still retry and will use the remaining automatic budget unless you pass `--no-auto-resume`. Use `--run <stamp>` on resume, benchmark --resume or calibrate --resume to choose an exact checkpoint.
- **Notifications.** Council emits local desktop notifications on pause, retry, completion, cancellation and exhaustion. Use `council notifications` or `$council notifications` in T3 to find the 50 most recent recovery events, including completed runs and report paths. Desktop delivery depends on notification permissions. A status of `submitted` only confirms the system command succeeded. Alerts use a run timestamp without client names or provider text. The durable history is in `notifications.jsonl` next to the report. The current `pause.json` includes the error and recovery command. On Linux, desktop alerts require a graphical session and notify-send. No email, chat or webhook credentials are needed.
- **Operational requirements.** Keep T3 signed in and reachable by the worker. Use a trusted local checkout and Node installation. The launch agent runs that checkout's code as your account. Remove the agent before moving the checkout or replacing its Node installation. T3 threads must remain available for resumed conversations. If a run completes with reduced coverage, its report lists the missing reviewers and there is no outstanding pause.

#### Check the background worker

Run `council scheduler test` to queue a single diagnostic. The next worker invocation checks the registered T3 project and submits a desktop test alert without calling a model. Match the request timestamp with `lastTest.requestedAt` in `council scheduler status`. Look for `reachable: true` and a recent heartbeat. A busy worker can delay the test. Check `council notifications` for recovery events if the OS hides banners.

On macOS, `council scheduler stay-awake` enables AC-only sleep prevention for pending retries in this checkout. While waiting, the worker renews a 90-second assertion every minute. During a retry the assertion follows the worker process for up to 24 hours. Run `council scheduler allow-sleep` to stop future assertions. These settings leave the display and battery sleep policy alone. Logging out, closing the lid or turning the Mac off can still interrupt processing.

#### Running while your laptop is off

Use an always-on Linux host with a registered T3 project, working provider logins and the same local checkout for both starting and resuming reviews. Set up `council scheduler install` there. This creates a [persistent systemd user timer](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html) for that checkout. Use `council scheduler status` to check `loaded` and `linger`. To keep a user manager running after logout, the host administrator can enable [lingering](https://www.freedesktop.org/software/systemd/man/latest/loginctl.html) with `loginctl enable-linger "$USER"`. Council leaves that account-wide setting unchanged. Ensure T3 itself also stays available after logout. Test the worker before relying on it.

The scheduler does not transfer cases, credentials or existing threads between machines. Keep your active run on its original host. Removing the timer leaves lingering and running reviews unchanged.

### Configure tiers or a fourth provider

Use your T3 instance and model IDs in [seats.json](./seats.json). The base model is your premium choice. An optional `tiers` object on a seat or arbiter can provide `economy` and `standard` profiles, each with `model`, `options` and optionally `name`. Options replace the entire base options object. Missing tiers promote to the next available profile. Seats without tiers stay fixed.

For four families, a practical tribunal starts with three reviewers and a fourth family as the judge. To try Grok, use a T3 provider that exposes it and supports structured output. In a copy of the roster, replace `arbiter` with that provider's actual instance and model, unique ID, name and options. Remove the previous arbiter's tiers. Alternatively add Grok to `seats` for four debating reviewers. Preview with `council plan my-case --mode tribunal --seats-file path/to/roster.json`. The preview works offline and cannot confirm provider availability. The xAI family is tracked separately in telemetry.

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

- **Self-audits:** Run `node bin/council.ts self-improve --failover` to snapshot Council's own codebase (excluding private `cases/`), research newer multi-agent workflows online, and hand back a Plan-Mode Evolution Blueprint without modifying files.
- **Tests:** Run `npm test` (runs strict `tsc --noEmit` + full unit & CLI integration suite) after any change.
- **License:** [MIT](./LICENSE).
