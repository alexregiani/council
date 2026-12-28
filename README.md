# Council

Council runs a multi-provider review inside **T3 Code**. Reviewers work from a shared dossier, challenge each other's drafts and return a report with objections and checks. Use qualified human review before acting on legal, financial or other consequential recommendations.

**Live use is restricted.** Consequential work, benchmarks, calibration and self-improvement require an isolated, metered gateway. The [included text gateway](./GATEWAY.md) must be provisioned separately. A regular full-access T3 session does not supply that boundary. Start with local tests or a preview. Read [live execution and registered studies](./OPERATIONS.md) before enabling providers. Council cannot authorize a payment, contract, deployment or campaign. Read the [security and data handling policy](./SECURITY.md) before using any private materials.

## Quick Start

### Prerequisites
- **Node.js `>= 22.18`** (uses native TypeScript stripping)
- **[T3 Code](https://github.com/pingdotgg/t3code)** installed and running (CLI at `~/.t3/bin/t3`, or set `T3CODE_CLI_PATH`)
- For direct T3 runs, at least **one authenticated provider instance**. It can supply multiple seats. Each seat needs a unique ID.
- For the gateway, Node and OpenSSL on a trusted provisioning machine and separate API accounts for the approved model families
- *(Optional)* macOS `textutil` for legacy `.doc` / `.rtf` / `.odt` files (`.docx`, `.xlsx`, `.xlsm`, `.xls`, `.ods`, `.pdf`, images, CSV, and code work cross-platform)

### Install & Configure
```sh
git clone https://github.com/alexregiani/council.git
cd council
npm ci
npm test
```

1. **Configure `seats.json`** (see [seats.example.json](./seats.example.json)) to match your T3 Code provider instance IDs and models (2–5 primary `seats`, an optional decoupled `arbiter` for tribunal mode, and optional `fallbacks` for `--failover`), then run `node bin/council.ts doctor` to verify Node `>= 22.18`, T3 Code connectivity, and model-family diversity.
2. **Register the folder as a project in T3 Code** (or run `node bin/council.ts install-global` to install the `/council` skill globally for `~/.agents/skills/council` and `~/.claude/skills/council`).
3. **Run your first case** either by asking in a T3 Code thread inside this project, or manually from the CLI:
   ```sh
   mkdir -p cases/my-case/sources
   # Add your task in cases/my-case/case.md (starting with "# Short Title")
   # Add source documents and review any coverage warnings.
   node bin/council.ts plan my-case
   # Only use public, low-risk material with ordinary full-access T3 workers.
   node bin/council.ts start my-case
   ```
   Keep `cases/` private. Git ignores its contents. T3 agents may have access to other local files and connectors.

## Live terminal dashboard

[Open the Tribunal terminal walkthrough](./docs/tribunal-terminal.html) to replay setup, deliberation, recovery and benchmarks using screenshots from offline simulations.

Run `council start <case>` in an interactive terminal. Council shows each active seat, model, round and elapsed time. Benchmarks, calibration and resume also display progress. Add `--live` for plain progress in a captured terminal or `--no-live` for regular output. Status uses standard error so reports and command JSON keep their existing output streams.

From another terminal, use `council watch <case>` to follow the newest run or benchmark. Pass a run directory or `--run <stamp>` to select an older run. Add `--once` for one snapshot. Stopping the watcher does not stop the run.

- **Next action** shows the deadline and time left, the next queued seat, and any known blocker. For gateway runs, Council checks whether the next queued turn fits the last recorded run, model and funding caps. Provider admission can still change. Paused runs show the retry time, retries used and affected seat when it can be identified.
- **Result readiness** tracks reviewer coverage, pending checks and human sign-off separately from the run status. Benchmarks show completed arms, judge filings and outside judges. The gateway seal line verifies the signed manifest digest and receipts. Use `council verify-archive <run>` to also check the archived files.
- **Run usage** shows verified input, output, cached and reasoning token counts when the provider receipt includes them. Direct T3 runs can show estimated context size from completed steps. Pending and unresolved reservations both reduce headroom. A rate-card amount is usage valued at configured prices. Council has no provider invoice data.
- **Gateway allowances** show Council's actual remaining limits after reservations. This meter does not report the balance in a provider's dashboard.
- **T3 subscriptions** use T3's cached account windows on CLI versions that support `t3 usage limits`. Each window shows the provider's remaining percentage, reset time and when it was checked. When a quota reading is missing, open **Usage → Limits** in T3 Code. Council displays quota percentages only when T3 reports them. A T3 account and the gateway's account can use different credentials. The seat list shows the requested tier, configured or receipted funding, and the returned model revision when recorded. An account label appears on a seat only when T3 explicitly links one reading to that instance. [T3 usage documentation](https://github.com/pingdotgg/t3code/blob/main/docs/user/usage.md#read-usage-from-the-cli)

## Subscriptions, APIs and seat counts

For low-risk, nonconfidential reviews, Council uses the provider instances already configured in T3 when the checkout has no gateway configured. T3 handles authentication, so a signed-in subscription instance uses its subscription allowance. An API-key instance follows its API billing. Council does not require separate broker keys for these runs.

A single provider instance can fill two to five reviewer seats. Use a unique `id` for each seat in `seats.json` or a roster passed with `--seats-file`. Seats can share the same `instance` and use different available models or different roles with the same model. Preview with `council plan <case> --rotation fixed` to keep the selected lineup. Seats on the same account share its limits. Strict rotation and holdout schedules require distinct recognized model families.

## Protected runs from T3 Code

Run `npm run test:gateway` for the offline integration suite. It uses temporary identities, loopback HTTPS and simulated vendor responses. Run `node bin/council-gateway.ts help` for the administrative commands.

The [gateway guide](./GATEWAY.md) covers provisioning, model and rate approval, a paid synthetic check and evidence verification. Keep using `$council` in T3. The gateway sends staged text to approved providers using broker credentials. It supports official ChatGPT plan authorization and approved subscription-funded Claude and Gemini API accounts. Use T3 sign-ins for direct reviews. Tools and web search are disabled on the gateway. In T3, `$council gateway-check` checks the enrolled connection without spending provider quota.

## How Council chooses models

In T3 Code, ask `$council plan: brainstorm names for an internal tool` for a preview. Or try `$council review this supplier agreement before signature`. The host AI assesses reasoning difficulty, harm from an error and responsibility for the outcome. It passes those assessments into the CLI. The CLI also works alone with local rules. Neither path needs a separate model call for routing.

```sh
council plan my-case --mode tribunal --preset lawyers
council start my-case --mode tribunal --preset lawyers
council start my-case --difficulty low --risk high --responsibility high
council benchmark my-case --routing auto
```

- **Auto** is the default for normal runs. Each axis takes `low`, `medium` or `high`. The highest level sets the initial tier. Calibration runs in shadow mode. Its results do not change the selected tier. A tribunal judge goes one tier higher, up to premium. Failover seats keep their base models. Model and effort stay fixed throughout each thread.
- **Local rules** scan the case, filenames and extracted text. Sensitive domains, approval language, complex reasoning, sharding, at least 12 sources or 40,000 characters can force premium. Research, attachments, 4,000 characters or an ambiguous task normally require at least standard. Short routine tasks can use economy. Low assessments cannot erase sensitive signals. Keywords can miss context or overreact. Images are not visually classified by the CLI. Inspect the preview and flag high stakes explicitly when needed.
- **Fixed** uses the original base models. Use `--routing fixed` for a controlled run. An explicit `--arbiter` pins that seat's base model. Benchmarks default to fixed unless you request auto or supply an assessment. Benchmark judges always use the base models. Resume uses the stored roster.
- **Audit** the plan in `run.json`, `telemetry.json` or benchmark `routing.json`. Step CSVs and Excel include policy, assessments, tier and requested effort alongside the requested model. Direct T3 leaves billed usage unknown. The gateway reports provider token counts and calculates costs from the approved rate card. Reconcile against provider billing before citing savings. These are configurable relative tiers, with no claim of measured savings or quality parity. Compare fixed and auto on the same cases before trusting a cost advantage.

### Rotate specialists and arbiters

The arbiter produces a draft. A benchmark judge evaluates drafts. Once a family contributes to an answer it cannot be an outside judge for that comparison. A separate account, thread or model within one family still counts as overlap. Family checks use the requested model ID and fall back to the instance name. Inspect unfamiliar aliases before drawing conclusions.

| Role policy | Behavior |
|---|---|
| `balanced` | Default for benchmarks and routine runs. Advance one slot per new trial. A complete cycle places each family in each position when the pool contains one seat per family. |
| `strict` | Default for high risk or high responsibility in normal runs. Require distinct known families, complete review and a separate tribunal arbiter. Strict benchmarks also need outside judges and paired order. Unresolved objections require human review. |
| `fixed` | Keep the configured seating and role order. Explicit pins select this by default on ordinary tasks. Calibration always uses fixed seats. |
| `random` | Use a reproducible pseudo-random permutation. Exposure can be unequal. |
| `adaptive` | Report a proposed lineup from expert labels in shadow mode. The actual assignment follows the balanced schedule. |

`--rotation` selects roles. `--routing` separately selects cost tiers. The rotation pool uses primary seats plus a distinct configured arbiter for tribunals or holdouts. Backups never enter the pool. Default reviewer count equals the primary seat count. In a four-family tribunal with three reviewers the fourth family arbitrates, then each family moves one position per run. With only three families and three reviewers, balanced mode uses a fresh arbiter thread from a rotating reviewer family. The overlapping specialist position also changes after every three rows. The nine-row cycle does not make that arbiter independent. High-stakes overlapping drafts remain pending. The built-in self-improvement experiment explicitly uses balanced mode.

**Preview before spending quota.** The following commands work offline with an existing case.

```sh
council plan my-case --mode tribunal --preset lawyers --reviewers 2
council benchmark my-case --methods solo,council --reviewers 2 --holdout --rotation strict --dry-run
council benchmark my-case --rotation balanced --rotation-index 3 --dry-run
```

With three families, strict production can use two reviewers and a separate arbiter. This explicitly reduces specialist coverage to the first two mandates. For all three specialist roles supply a fourth family in `arbiter`. Four families can also supply two reviewers, one arbiter and a rotating outside judge with `--reviewers 2 --holdout --rotation strict`. Three reviewers, a separate arbiter and a separate judge require five families. `--holdout` removes a rotating family from **all** production methods including solo, and adds it to any separately configured `benchmarkJudges`. In strict or held-out experiments every judge must be outside the contributing families. Without `--holdout` or a separate pool the ordinary benchmark uses overlapping panel judges. Check `outsideJudgeIds` in the preview. Never silently drop an explicitly requested specialist.

Allocation counters under `cases/_metrics/rotation/` are grouped by roster, role policy, domain and run settings. They count allocated attempts even when a later check or provider fails. Keep that folder when archiving metrics. A preview reads the next row without reserving it. `--rotation-index N` selects a specific 1-based row without advancing the counter. Pinning an arbiter or specialist fixes the assignments. Resume uses the saved roster. A complete Latin square balances exposure, but case difficulty, time and carryover can still confound the results. Repeat comparable tasks across rows and inspect failures as well as completions.

### Learn from blind comparisons

```sh
council calibrate homepage-a --mode tribunal --preset design
council router
council plan homepage-b --mode tribunal --preset design
```

Calibration spends provider quota on two or three full panels and a round of blind judging. Run it explicitly on representative cases with frozen sources. Each tier gets the same dossier, role assignments and alias seed. Fixed judges from at least two recognized families see shuffled anonymous entries. Every judge must finish. A per-case report and measurements live in `cases/<case>/calibrations/<stamp>/`. Only sealed, explicitly private development trials with at least two outside judge families and no contributing judges feed the shadow router. Ordinary panel votes and unrelated solo benchmarks never count as training data.

The router groups experiments by mode, preset, task, risk, responsibility, difficulty, model profiles and settings. The first completed run for each unique dossier determines the means. Repeated trials retain critical flags, blocked outcomes and worst-case quality. `council router` exports `cases/_metrics/routing.csv`.

- High risk, responsibility or difficulty locks premium and blocks cheaper trials. Medium risk or responsibility excludes economy. An ambiguous commitment flagged by `plan` requires an explicit risk assessment. Source documents cannot reduce a risk floor.
- After eight distinct dossiers, the report can show a **shadow candidate** for validation. A tier requires no blocked results or critical flags, mean score ≥80, correctness ≥8 on each dossier, average loss ≤2 points versus premium and worst loss ≤5. If no tier qualifies, the candidate is absent. Rules still select the actual models.
- This threshold is exploratory. Test on independently labeled holdouts, report severe misses and measure charges before making safety or savings claims.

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
- **Operational requirements.** For direct runs, keep T3 signed in and reachable by the worker. For gateway runs, [enroll the controller](./GATEWAY.md#connect-the-controller) and keep the original broker available. An unresolved provider charge stops retries. Use a trusted local checkout and Node installation. The launch agent runs that checkout's code as your account. Remove the agent before moving the checkout or replacing its Node installation. Direct resumptions require the original T3 threads. If a run completes with reduced coverage, its report lists the missing reviewers and there is no outstanding pause.

#### Check the background worker

Run `council scheduler test` to queue a single diagnostic. The next worker invocation checks the registered T3 project and submits a desktop test alert without calling a model. Match the request timestamp with `lastTest.requestedAt` in `council scheduler status`. Look for `reachable: true` and a recent heartbeat. A busy worker can delay the test. Check `council notifications` for recovery events if the OS hides banners.

On macOS, `council scheduler stay-awake` enables AC-only sleep prevention for pending retries in this checkout. While waiting, the worker renews a 90-second assertion every minute. During a retry the assertion follows the worker process for up to 24 hours. Run `council scheduler allow-sleep` to stop future assertions. These settings leave the display and battery sleep policy alone. Logging out, closing the lid or turning the Mac off can still interrupt processing.

#### Running while your laptop is off

Use an always-on Linux host with a registered T3 project, working provider logins and the same local checkout for both starting and resuming reviews. Set up `council scheduler install` there. This creates a [persistent systemd user timer](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html) for that checkout. Use `council scheduler status` to check `loaded` and `linger`. To keep a user manager running after logout, the host administrator can enable [lingering](https://www.freedesktop.org/software/systemd/man/latest/loginctl.html) with `loginctl enable-linger "$USER"`. Council leaves that account-wide setting unchanged. Ensure T3 itself also stays available after logout. Test the worker before relying on it.

The scheduler does not transfer cases, credentials or existing threads between machines. Keep your active run on its original host. Removing the timer leaves lingering and running reviews unchanged.

### Configure tiers or a fourth provider

Use your T3 instance and model IDs in [seats.json](./seats.json). The base model is your premium choice. An optional `tiers` object on a seat or arbiter can provide `economy` and `standard` profiles, each with `model`, `options` and optionally `name`. Options replace the entire base options object. Missing tiers promote to the next available profile. Seats without tiers stay fixed.

### Use Grok as the fourth family

Enable and sign in to **Settings → Providers → Grok Build** on the T3 environment that runs Council. The [Grok roster](./seats.grok.json) uses T3's built-in `cursor` instance and the explicit model `grok-4.7`. Confirm that model is available to your account. If you configured a separate instance or selected another Grok model, update the roster with the IDs T3 shows. The [T3 Grok Build guide](https://t3.codes/docs/providers-grok) covers sign-in and account requirements.

Select the four-family roster using `--seats-file seats.grok.json`. The ordinary `seats.json` roster remains available for runs using the original three providers. Grok uses the provider's default model options. Council records its model family as xAI.

```sh
council doctor --seats-file seats.grok.json
council plan my-case --mode tribunal --rotation strict --seats-file seats.grok.json
council benchmark pilot-contract-trap --methods solo,bo3,council,tribunal --rotation strict --reviewers 2 --holdout --seats-file seats.grok.json --dry-run
```

The strict tribunal plan rotates three reviewers and one arbiter. The strict benchmark rotates two reviewers, an arbiter and an outside judge. For the benchmark preview, verify `outsideJudgeIds` is populated. Repeat the preview with `--rotation-index 1` through `4` to inspect every assignment. Once Grok is signed in, remove `--dry-run` for one synthetic smoke benchmark and inspect the completed filings before running the full pilot. The doctor and preview validate configuration and schedule. A completed live run verifies provider access.

## Two Modes in One Project

### 1. Classic Council
Best for decisions, plans, writing, or open-ended problems:
1. Council freezes a common dossier. Each turn receives a fresh view of the dossier and its assigned papers. The short context ID is for display. Full digests bind stored inputs and checkpoints.
2. **Alone:** Each AI does the whole task independently.
3. **Peer rating** adjusts for differences in rater severity. Correctness counts for half. A rating below 5/10 for correctness requires a serious defect (and a verbatim quote match whenever text is quoted) and puts a draft behind clean drafts—unless the top seat reached #1 solely via its own uncorroborated veto against higher-scoring rivals (`conflictedVeto` + `SABOTAGE_OR_SELF_BIAS_ALERT`), which withholds automatic victory for human review. Two eligible drafts can tie. An all-disqualified panel returns no winner.
4. **Confrontation & improvement:** Each answers every criticism and improves.
5. Peers can veto a targeted correction. An equal result, a material conflicted veto, a failed check or a consequential task can leave the decision to a human.

### 2. Adversarial Tribunal (`--mode tribunal` — Orthogonal Specialists + Blackboard Synthesis)
Best for **3 lawyers revising a contract**, **3 accountants auditing numbers**, **3 engineers red-teaming an implementation**, or **any custom specialist panel** where combining the best surviving fixes beats picking one draft:
0. **Optional Sharded Swarm Pre-Scan (`--shard`):** Splits huge contracts, multi-sheet workbooks, or multi-file codebases along semantic boundaries into ephemeral worker threads first, to help reviewers find evidence in long documents.
1. **Blind discovery under orthogonal roles (up to 12 findings/seat):** 17 built-in presets across core domains (`lawyers`, `accountants`, `implementation`, `strategy`), product & engineering delivery (`discovery`, `rescue`, `ai-workflow`, `devops`), growth/advertising/copy/design (`agency`, `outbound`, `design`, `brand`), studio deal/ops/governance gates (`proposal`, `consistency`, `cross-border`), and meta/custom (`self-improve`, `custom`) — or bespoke `--role` seats, with optional `--assign gpt=hunter --assign claude=copywriter --assign gemini=artdirector` or `--pin-roles` to match specific models to specific strengths.
2. **Anonymized grounded cross-examination:** Every peer claim is cross-examined as `challenge`, `strengthen`, or `verify` (requiring dossier proof for every stance) plus a **second-order conflict hunt**.
3. **Selective evidence-gated rebuttal:** Authors defend, refine, or concede contested claims with concrete proof, vote on Round-2 conflicts, and file non-negotiable dissents.
4. **Arbitration** asks a fresh thread to weigh evidence, identify decisions requiring a human and synthesize the draft. Consequential work requires a separate recognized arbiter family.
5. Reviewers check the synthesis in fresh conversations, with one repair allowed. `panel_approved` and `panel_repaired` record a panel judgment. `pending_review` requires human attention. Named independent assertions have separate results. No status grants business authority.

## Benchmark analysis and independent grading

Each benchmark judge sees a shuffled presentation, then its reverse in a fresh thread. **This doubles judge filings** while leaving production calls unchanged. `--judge-order single` opts out for exploratory runs. Calibration uses one presentation. Primary votes and scores remain the descriptive measurements. A changed leader or newly unsafe entry in reverse can withhold the result. A reversal also changes sampling noise, so a flip does not prove position bias.

Use `council stats` for CSV files and `all-metrics.xlsx`. The Diagnostics sheet measures pairwise agreement between judges on the original order, within-judge changes on reversal, and how often the earlier entry wins decisive comparisons. Ties count as a distinct preference and abstentions are omitted. The family gap averages the within-entry difference between same-family and outside raw scores where both exist. It can reflect grader severity. Reversed filings are separate from the main vote count.

### Score an existing benchmark without AI calls

```sh
council grade my-case --run <benchmark-stamp>
council grade my-case --run <benchmark-stamp> --checklist /private/keys/my-case.checklist.json
council grade my-case --run <benchmark-stamp> --review /private/completed-review.json
council stats
```

The first command creates an answer-only template with opaque IDs and answer digests. Keep the rubric and completed labels outside the model workspace. Supply one grading source per trial. Use the [paired review process](./OPERATIONS.md#blind-review) for confirmatory grading.

- Keep method, roles, internal findings and costs hidden while judging answers. Unknown role quality stays blank.
- For a predeclared checklist of critical errors, supply `critical` with integer `tp`, `fn`, `fp` and `tn` counts. Every scored entry must use the same set of positive and negative checks. Detection is TP / (TP + FN). False-positive rate is FP / (FP + TN).
- Optional `costMicroUsd` is each contender's actual production charge including retries, in millionths of USD. Enter `judgeCostMicroUsd` once for all judging. TrialCosts divides the full measured spend by the count independently correct. Missing bills or zero correct answers leave the ratio blank. Include charges from failed trials separately when reporting total program spend.

A checklist scores the final deliverable, including any required escalation and journal entries. Phrase matching can miss contradictions and alternate wording. Treat public fixtures and text matches as regression checks only.

For an exact full-text task, use `--key /private/key.json` instead of `--review`. The JSON object requires `reviewer`, `source`, `independent: true`, `contentSha256` from the preview and a nonempty `expected` string. Comparison trims outer whitespace only. Prepare keys before running the models and keep them outside their accessible environment. Only one grade may be imported per completed, sealed trial. Older benchmarks without seals remain descriptive.

The workbook keeps expert and exact-match results separate. Accuracy and RolePerformance report sample counts and 95% Wilson intervals for binary outcomes, using the first record per distinct dossier within each group. These intervals assume independent, representative dossiers. Related contracts can violate that assumption. Critical-check rates are descriptive totals across labeled checklists. RotationEffects compares repeated configurations on the same dossier with their first run. A panel score change alone cannot demonstrate an accuracy gain. Unlabeled runs stay visible.

The adaptive preview maximizes the sum of lower confidence bounds across eligible role assignments, requiring different recognized families and at least eight independently reviewed other dossiers per model and role in the same domain, mode and risk, responsibility and difficulty levels. It returns no proposal without sufficient evidence. This is an exploratory ranking. Validate it against an unseen holdout before any live use.

### Gate workflow upgrades on a frozen holdout

Start in a trusted Council checkout. The first two commands create public fixtures and preview the roster without calling providers.

```sh
council seed-evals --keys-dir /private/pilot-keys
council benchmark pilot-contract-trap --methods solo,bo3,council,tribunal --arm-order shuffled --dry-run
```

For a metered experiment configure the gateway first. The examples below assume archived, graded trial directories and independently reviewed candidate code.

```sh
council grade pilot-contract-trap --run <stamp> --checklist /private/pilot-keys/pilot-contract-trap.checklist.json
council compare /private/baseline-cases /private/candidate-cases --contender adversarial-tribunal --repeats 3
council evolve-check /path/to/fresh-worktree --baseline /private/baseline-cases --keys-dir /private/pilot-keys --contender adversarial-tribunal --repeats 3
```

**Study design.** All 12 synthetic cases and scoring rules are public. Use them to test procedures. Their simulated split contains two development, two validation and eight holdout cases. The case-level `eval-split.json` file stays outside the dossier. Only cases explicitly marked `{"split":"dev","public":false}` can feed calibration, role recommendations and self-improvement metrics. Use fresh independent cases with `{"split":"holdout","clusterId":"family-01","public":false}` for a private study. Keep related variants in the same family and select one representative per family before registering. Pattern matches can miss paraphrases or reward a wrong conclusion. Get independent expert labels for consequential decisions.

**Comparisons** include `bo3`, three drafts and a selection by one model, and `independent`, one draft per reviewer with a separate blind selector. Compare measured usage and matched spending limits. A turn count alone cannot establish equal cost.

- **REJECT** flags a net accuracy decline, increased total critical misses or arbiter errors, or extra false alarms or more than 15% additional tokens or latency at flat accuracy and recall.
- **SHIP** is a recommendation for human review. It requires a preregistered private paired study, complete independent labels, reconciled charges, the declared contrast, and passing safety and confidence bounds in every domain. Eight cases alone can never establish readiness.
- **INCONCLUSIVE** preserves the candidate. Check the JSON verdict in automation. Both SHIP and INCONCLUSIVE exit successfully.

**Worktree safety** requires an isolated evaluation environment and a trusted candidate. `evolve-check` runs candidate code with the caller’s permissions. Review it first and set `COUNCIL_REVIEWED_CANDIDATE` to the exact real path only in that environment.

Rejected and inconclusive worktrees are preserved. No candidate is merged or promoted automatically. Separate historical suites and public fixture runs remain exploratory.

`self-improve` stages research notes and aggregate metrics with local aliases for custom labels. It rebuilds routing metrics from eligible observations and leaves raw exports out of the snapshot.

## Benchmark and data safeguards

- **Inputs** with incomplete coverage block dispatch. Check the source inventory, text extraction, dates, formulas and expected totals independently. A digest identifies staged bytes and cannot prove the source is complete.
- **Accounting.** For a required posting table, put a line such as `Journal format: de-DE EUR 2` in `case.md`. The default uses en-US separators and two decimal places. Use explicit currency and Journal ID columns for multiple groups. Markdown tables need Debit and Credit columns. Use one nonzero posting side per row. Exact integer sums must match in each group. Ambiguous postings and inconsistent totals fail the check. A balanced journal can still use the wrong amounts or accounts.
- **Preferences.** Measurement version 2 records explicit ranking, ties and abstentions separately from rubric points. Ties earn half credit. The panel leader requires an outright majority against every rival. A deterministic failure or majority correctness veto disqualifies an entry. Other material allegations hold the result for review. A quote match only establishes text presence. Human adjudication and independent answer keys are still needed.
- **Separate judges.** To reserve an outside panel, set an optional `benchmarkJudges` array in a roster passed with `--seats-file`. Use unique IDs and fixed `name`, `instance`, `model` and `options` for each judge. Omit `tiers`. This replaces the default judging pool only for benchmarks and calibration. Calibration still requires at least two recognized judge families. For a three-family panel, a fourth provider used only for judging can supply an outside preference. Using it as the tribunal arbiter makes it a contributor.
- **Family overlap.** The raw judge mean and sample SD are descriptive. Centered scores are a sensitivity check. Each cross-family mean excludes all known contributor families. Pairwise outside comparisons use a common pool for the pair. The outside leader uses one common pool across every entry. Absent independent coverage is reported as unavailable. A panel preference cannot demonstrate objective accuracy.
- **Recovery.** The experiment manifest fixes the roster, criteria, code, input digests, draft identities and original start. Each cached filing is bound to its prompt, schema, papers and assignment. Resume checks completed filings before spending more quota. Changed or older unbound experiments need a new run. Preserve the original evidence.
- **Telemetry** separates attempted turns, estimated context, reported provider usage and rate-card costs. `council usage <directory>` shows per-turn receipts and coverage. Direct T3 leaves actual billed usage unknown. A script receipt records execution and cannot prove a conclusion.
- **History.** `council stats` writes `all-trials.json`, `all-trials.csv` and a Trials sheet covering recorded runs, benchmarks and calibrations. Inspect status, reason, provenance and inclusion before comparing results. Missing measurements stay blank. Legacy benchmark scores are excluded from version 2. Use JSON for lossless text. CSV exports protect formula-like text, and XLSX keeps strings typed.
- **Privacy** requires protecting local reports, thread access, logs, workspaces and evidence. A local digest cannot detect coordinated rewriting by a full-access actor. Use an independent gateway ledger, retain evidence of drift and never commit private cases.

Run `npm test` and `node audits/2026-12-26/verify.mjs` for offline checks. See the [scientific audit](./audits/2026-12-26/READINESS.md), [study protocol](./audits/2026-12-26/STUDY.md) and [remediation evidence](./audits/2026-12-27/RESULTS.md).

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

# Resume an interrupted or stopped run (uses saved checkpoints in both modes)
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
