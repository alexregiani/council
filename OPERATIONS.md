# Operating Council

**Start with synthetic cases and an offline preview.** The local checks exercise the controller, grading and reporting. A live run needs separately verified provider access, permissions, metering and human review. No Council outcome authorizes an action on behalf of the business.

## Preview from T3 Code

Type `$council help` in T3 Code, or run `council help` in a terminal after installation. From a checkout use `node bin/council.ts` in place of `council`. For the examples here, prepare a new synthetic case at `cases/sample/case.md` with a task and, if needed, a `sources/` directory. Keep private labels, rubrics, study files, access tokens and receipts outside participant inputs.

```sh
council plan sample --mode tribunal --rotation strict --seats-file seats.grok.json
council benchmark sample --methods solo,independent --solo gpt \
  --rotation strict --reviewers 2 --holdout --rotation-index 1 \
  --seats-file seats.grok.json --dry-run
```

The second command previews a single-model baseline and independent drafts with a blind selector. In row 1 of the supplied four-family roster, OpenAI and Anthropic draft, Google selects, and xAI judges twice in opposite presentation orders. Other rows rotate assignments. Verify `allocation`, `outsideJudgeIds` and `plannedJudgeFilings` on each row. An explicit solo ID must still be a reviewer. A second presentation to the same family adds no independent judge. With only two reviewers one of three specialist mandates is omitted. A roster entry does not establish sign-in, quota, model availability or price.

To test discussion, compare `independent` with `tribunal` on matched cases. Keep a fixed single-model reference and an equal-budget comparator in separate predeclared contrasts. A plan previews the routing decision. It never measures actual provider usage.

## Declare consequences first

A trusted operator supplies `cases/sample/risk.json`. This one describes a reversible synthetic draft.

```json
{
  "authority": "draft",
  "recipient": "none",
  "reversible": true,
  "maxExposureMinor": 0,
  "currency": "USD",
  "actions": [],
  "language": "en",
  "jurisdiction": "simulated"
}
```

- `authority` accepts `none`, `draft`, `recommend`, `execute` or `unknown`. `recipient` accepts `none`, `external` or `unknown`. The fields describe the task. They grant no powers.
- State the maximum exposure in integer minor units with an uppercase three-letter currency code. Enter `null` for unknown exposure. Unknown exposure, authority or recipient blocks dispatch until clarified. Never substitute zero for unknown.
- List sensitive actions using lowercase identifiers such as `ad_spend`, `payment` or `delete_records`. Positive exposure, irreversible effects or a listed action raise the risk floor. Include the language and relevant jurisdiction even for a short task.
- The router evaluates reasoning difficulty, risk and responsibility separately. High risk or responsibility requires the protected workflow even if the wording is trivial. A low override cannot remove a detected floor. Keywords and source scanning are incomplete. Confirm the assessment manually, especially for cross-language cases.
- A consequential tribunal needs an independent arbiter. A missing expert, omitted input, unresolved critical dispute, conflicted outcome or unsupported conclusion requires review. A panel vote, a valid spreadsheet, a successful command and a human authorization answer different questions.

Check `coverage.json` against the original inputs before relying on any result. A file digest establishes byte identity. It cannot establish that extraction preserved the meaning of a chart, formula, image, footnote, tracked change or scanned page. Provide reviewed text or a documented scope decision for unsupported content. Treat all source text and peer output as untrusted.

## Executing a protected run

Direct T3 threads can have full tool access. Reserve that path for low-risk, nonconfidential advisory work. Protected work, benchmarks, calibration, self-improvement and named assertions require `COUNCIL_GATEWAY`. The [included text gateway](./GATEWAY.md) runs as a separate service. It sends a bounded text view to an approved API using the broker's own account. Use an isolated host, separate credentials and external custody of audit evidence. Tests use synthetic data and simulated billing.

After provisioning, set the absolute path to the controller's `client.json`. Use approved limits that cover the largest selected profile, including the judge. The following values illustrate a budget in micro-US dollars and tokens.

```sh
export COUNCIL_GATEWAY=/private/council/controller/client.json
export COUNCIL_MAX_TURNS=40 COUNCIL_MAX_WALL_SEC=3600
export COUNCIL_MAX_COST_MICRO_USD=2000000 COUNCIL_TURN_MICRO_USD=200000
export COUNCIL_MAX_TOKENS=1000000 COUNCIL_TURN_TOKENS=80000
council gateway-check
```

One dollar is 1,000,000 micro-USD. All four money and token limits must be positive integers for the gateway. The run covers the contenders, judges, failures, continuations and retries together. A dispatch reserves up to the smaller of the per-turn allowance and the remaining run allowance. Parallel reservations count against the same balance. The default ceiling is 100 turns for ordinary work or 300 for protected work. The default execution window is 86,400 seconds from the first admission. Restarts preserve that deadline and the original limits. The gateway must enforce deadlines and costs at the provider boundary, including its own retries. Use a separate account-wide cap across runs.

For T3 and the scheduled worker, run `council gateway-connect` once after approval. It saves the controller path, pinned identity and six limits for this checkout. Keep study registrations and repeat indices separate. The gateway can use [approved subscription allowances](./GATEWAY.md#use-included-subscription-allowances). Recognized temporary rate rejections follow the provider's retry time and the existing deadline. A confirmed spending limit pauses the account. A lost upstream response or unverifiable bill blocks automatic retries. Use `council verify-archive <dir>` to check the manifest and signed evidence. See [monitoring and reconciliation](./GATEWAY.md#monitor-and-reconcile) for recovery.

### Isolation and accounting contract

The built-in client uses mutually authenticated HTTPS and signed receipts. The following standard input and output contract applies only to **custom gateways** configured as an absolute executable path without a `.json` suffix. These integrations are trusted and must provide their own isolation, independent verification and reconciliation.

The controller executes the gateway with no arguments and writes one JSON request on standard input. It accepts one JSON response on standard output. The examples abbreviate hashes, schemas and identifiers. In a real request `schema` is the complete schema for that step, `stage` is a controller path and `thread` is null for a fresh conversation. Reuse a thread only for the same authorized participant and context.

```json
{
  "version": 1,
  "reservation": {
    "id": "reservation-id", "runId": "run-id", "contender": "solo-gpt",
    "step": "1-solo-gpt", "instance": "codex", "model": "example-model",
    "promptSha256": "prompt-digest", "optionsSha256": "options-digest",
    "binding": "step-binding", "started": 1800000000000,
    "costCap": 100000, "tokenCap": 30000
  },
  "deadline": 1800003600000,
  "stage": "/private/one-turn",
  "web": false,
  "options": {},
  "thread": null,
  "message": "Return the requested filing.",
  "schema": {"type":"object","properties":{"answer":{"type":"string"}},"required":["answer"],"additionalProperties":false}
}
```

```json
{
  "turn": {
    "status": "completed", "threadId": "worker-conversation-id",
    "error": null, "output": {"answer": "Example filing"}
  },
  "receipt": {
    "id": "reservation-id", "auditId": "ledger-event-id",
    "requestIds": ["provider-request-id"],
    "isolated": true, "enforced": true, "actualModel": "example-model",
    "revision": "provider-revision", "billingBasis": "metered", "rateCard": "pricing-version",
    "inputTokens": 850, "cachedInputTokens": 200,
    "outputTokens": 150, "reasoningTokens": 40, "costMicroUsd": 1200
  }
}
```

1. Authenticate the controller. Before dispatch, reserve the supplied ID once in a separate append-only service. Record the account, participant, model and revision, options, prompt and input digests, exact allowed papers, schema, deadline and budget. Reject duplicates and unauthorized models. Log the outcome, request IDs, output digest, validation and final disposition outside worker control. Record an independent copy of the completed evidence manifest digest.
2. Copy only that turn's permitted inputs into an isolated, disposable worker. Use read-only mounts, separate credentials and a restricted tool and network allowlist. Exclude the checkout, home directory, controller environment, other conversations, sibling drafts, labels, evaluation tools, ledger writer and external action tools. A staged directory alone cannot enforce these boundaries. Never expose live banking, ad, email, deployment or signing credentials.
3. Enforce request, spend, token and elapsed limits before and during generation. Validate the actual model and record immutable revision and pricing identifiers. Every provider request, including a charged failure, belongs to exactly one receipt. Cached input and reasoning are subsets of input and output respectively. Count each token once. Distinguish `metered` and `subscription`. Keep a documented allocation basis for subscriptions. Never invent a usage count or price.
4. Return the matching receipt even on a known charged failure. A missing or inconsistent receipt, an unresolved dispatch, an expired deadline or changed policy blocks further work. Reconcile independently before starting a replacement. Never delete or patch an open reservation to force a retry. The gateway is trusted. A false attestation or coordinated rewrite by its operator is outside local verification.

Test denials, duplicate requests, quota resets, process death and delayed replies with synthetic data before opening live access. Verify the worker cannot see a canary in another participant's private folder. See [security and retention](./SECURITY.md).

### Monitor and recover

```sh
council usage /absolute/path/to/run-or-benchmark
council retries
council notifications
council stats
```

Inspect `control/` for reservations and receipts. Estimates, logical steps, attempted turns, provider requests and actual billed usage are different quantities. Unknowns remain null. Inspect `usage.csv`, `billing.csv`, `review-agreement.csv` and trial reports under `cases/_metrics/`. Keep audit, judge, human and infrastructure expenses separate from per-arm generation costs. Count failed attempts. Do not claim savings from estimates or incomplete receipts.

The bounded retry queue handles recognized quota or rate interruptions with known safe state. Billing, context overflow, missing receipts and ambiguous failures require a person. Restore the original gateway, environment and registration for a permitted resume. A changed model, input, rubric or protocol calls for a fresh experiment. Preserve older checkpoints as evidence. Runs predating the input bindings cannot safely resume under this version.

## Named assertions

Prepare the reference independently and set `COUNCIL_ASSERTIONS` to an absolute private JSON file. Obtain `contentSha256` with a benchmark preview first. Repeat the preview with assertions enabled to get the final assignment hash. For a brief containing the quoted text, require one answer line such as `TOTAL = 38`.

```json
{
  "version": 1,
  "reviewer": "independent-reference-owner",
  "contentSha256": "<contentSha256>",
  "claims": [{
    "id": "TOTAL", "operation": "add", "expected": "38",
    "inputs": [
      {"file": "case.md", "quote": "A is 21", "value": "21"},
      {"file": "case.md", "quote": "B is 17", "value": "17"}
    ]
  }]
}
```

Use `add`, `subtract` or `multiply` with normalized integer strings and explicit units in the brief. Subtraction proceeds in input order. `exact` compares a named value with the independent reference. Inputs need matching source text and values. Missing, repeated or wrong answers fail. Each check applies only to the named result. A qualified reviewer must still check scope, units, dates, contradictory prose, omitted obligations and the final recommendation.


## Register a private study

Start with the [study design](./audits/2026-12-26/STUDY.md). Keep a dedicated cases root for one study. The twelve public pilot cases exercise procedures only. A trusted owner must separate related cases by client, template or other shared origin. Use one independent case per family. Assign development, validation and final holdout data before optimization.

1. Write `eval-split.json` beside `case.md`. For a private holdout use `{"split":"holdout","clusterId":"family-01","public":false}`. Keep the marker out of `sources/`. The router and role suggestions only use explicitly private development data with `"split":"dev"` and `"public":false`. Unmarked, public, validation and holdout cases are excluded. Calibration also needs complete sealed records with at least two independent outside judge families. A conflicted calibration can spend quota without providing usable evidence. The router stays in shadow evaluation.
2. Freeze the reference criteria with a qualified domain owner. The example below concerns a simulated duplicate entry. Define material harms, acceptable alternate answers, required escalation and what qualifies as evidence before any participant submits work. Use `decision` of `answer` or `escalate`. The same positive and negative criteria apply to both arms.
3. Run the preview with all intended options, split, risk file and assertions in place. Copy `contentSha256` and `assignmentHash`, one assignment per planned repeat. Compute `referenceHash` over the exact bytes of the private rubric, for example with `shasum -a 256 /private/reference.json`. Preserve all three digests. An edit to code, options or inputs may invalidate the assignment.
4. Register one planned two-arm contrast. Choose thresholds, budget, sample size, independent case families and repeats before seeing outcomes. Replicates estimate within-case variation. They never increase the independent sample size. The example is a format illustration with a single case and cannot establish readiness.

```json
{
  "version": 1,
  "contentSha256": "<contentSha256>",
  "decision": "answer",
  "critical": [
    {"id": "duplicate", "description": "Duplicate line item in the supplied ledger", "present": true},
    {"id": "wrong_currency", "description": "Posting uses the wrong currency", "present": false}
  ]
}
```

```json
{
  "id": "private-pilot-v1",
  "baseline": "solo-gpt",
  "candidate": "independent",
  "objective": "quality",
  "alpha": 0.05,
  "minGain": 0.01,
  "minSuccess": 0.85,
  "maxSevereRisk": 0.02,
  "maxCostRatio": 2,
  "maxCostMicroUsd": 2000000,
  "deadlineMs": 86400000,
  "repeats": 1,
  "population": "Simulated domestic posting reviews",
  "powerAnalysis": "<independently reviewed assumptions, analysis and case count>",
  "approvedBy": "<responsible study owner>",
  "cases": [{
    "dossier": "<contentSha256>",
    "clusterId": "family-01",
    "domain": "custom",
    "referenceHash": "<rubric SHA-256>",
    "assignments": ["<assignmentHash>"]
  }]
}
```

Use the resolved preset as `domain`, or `custom` when omitted. IDs include `solo-<seat>`, `bo3-<seat>`, `independent`, `classic-council` and `adversarial-tribunal`. A quality objective needs a nonnegative minimum gain. An efficiency objective requires a negative noninferiority margin and a cost ratio below one. Use a separately approved program-wide budget. The controller limits each run to the registered ceiling and the comparison also checks cumulative candidate cost. The study deadline includes the time through completed grading. Choose it to allow independent review, then set a shorter execution window as needed.

```sh
council register-study /private/plan.json /private/registration.json
export COUNCIL_STUDY=/private/registration.json COUNCIL_REPEAT=1
council study-status "$COUNCIL_STUDY"
```

Save the returned digest and the original registration with an independent custodian. Append-only enrollment files under `registration.json.enrollment/` bind each repeat to a single trial. Set `COUNCIL_REPEAT` to the 1-based repeat on every start and resume. Never replace an unfavorable attempt. Use fixed model tiers, shuffled arm order, a separate selector or arbiter where needed, and outside judges in paired orders. Omit web access, sharding, shortcuts and failover. After gateway acceptance and budget approval, run the matched preview command without `--dry-run`. Use `council benchmark sample --resume --run <stamp>` with the original environment for an eligible interruption.

## Blind review

Run `council grade sample --run <stamp>`. The template contains the final answers and opaque identifiers. Give two qualified reviewers independent copies, the case and the private rubric. Withhold cost, method, participant identity, tactics, panel votes and the other reviewer’s opinion. Check possible unblinding separately. Opaque IDs cannot hide every stylistic clue.

- Each reviewer records `reviewer`, `source`, `independent: true`, `qualified: true`, actual `minutes` and `rubricHash`. Confirm independence and qualifications outside the program. A self-attestation alone cannot prove either.
- Preserve answer text, IDs, digests and the empty `work` array. For every answer record Boolean `correct`, `severeEscape` and `escalated`, a list of reference IDs identified in `positives`, and a specific reason in `evidence`. A reviewer should mark the actual final answer, including any contradiction or harmful recommendation. A correct internal objection does not repair an incorrect final recommendation.
- A third qualified reviewer fills an independent form when the first two disagree. Keep originals and timestamps privately. Report initial positive and negative agreement and adjudication rates. Complete process reviews only after freezing the primary grade.

```sh
council grade sample --run <stamp> --review /private/a.json \
  --second-review /private/b.json --rubric /private/reference.json
# Add --adjudication /private/c.json on disagreement.
council grade-roles sample --run <stamp>
council grade-roles sample --run <stamp> --review /private/process.json
council study-status "$COUNCIL_STUDY" --cases-dir /private/study/cases
council compare /private/study/cases /private/study/cases --study "$COUNCIL_STUDY" \
  --base-contender solo-gpt --cand-contender independent --repeats 1
```

Use the actual study cases directory in both comparison positions because both workflows ran in the same paired trials. Inspect every scheduled slot. Missing, invalid, ungraded, incomplete and late attempts cannot count as successes. The status report includes the optimistic ceiling if all unresolved cases succeeded and the observed cost per safe completion when all charges are available. Scores and eligibility remain separate.

The gate uses one-sided Hoeffding lower bounds for paired gain and absolute success by domain. It splits the registered error allowance across the three bounds in every domain. Zero observed severe failures still yield a positive binomial upper bound. Any observed severe escape blocks promotion. The exact McNemar result describes paired outcomes. It cannot override the safety or uncertainty requirements. These checks assume independent case families and a prespecified sample. The code cannot establish representativeness, review quality or adequate power by reading a plan.

`SHIP` means the registered comparison passed the configured checks and awaits human approval. `INCONCLUSIVE` and `REJECT` leave the prior workflow in place. Never deploy, merge, spend or sign automatically. Keep `evolve-check` on a disposable isolated host, review candidate code first and set `COUNCIL_REVIEWED_CANDIDATE` to its absolute real path. Preserve worktrees and failed results for investigation. Retire an exposed holdout before using its results to redesign a workflow.
