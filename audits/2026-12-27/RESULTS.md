# Council remediation evidence · 27 December 2026

**Ready for offline testing. Live decision support remains unvalidated.** No result in this report establishes provider honesty, professional competence, a rate of unsafe decisions or real token savings. An isolated, metered service and independent private evaluation are still required before a live study.

The source is the local working tree based on `c5d43e0faff295e048f0f01ec4661b7ecea57d0b`. The [run record](./results.json) identifies the tested files and runtimes. [Original audit](../2026-12-26/READINESS.md) · [Study design](../2026-12-26/STUDY.md) · [Operating instructions](../../OPERATIONS.md) · [Security and retention](../../SECURITY.md)

## Local results

The clean installation passed TypeScript and all 145 tests on both Node 22.18.0 and Node 26.3.1 on macOS arm64, with no skipped or cancelled tests. Both runs met all 60 audit conditions. The workspace stress test recorded zero errors over 600 calls with separate paths and 600 with a shared path. These counts describe the same tests on two runtimes.

## What was tested

The original [recorded controls](../2026-12-26/checks.csv) reproduce 45 unmet conditions out of 60. The [new checks](./checks.csv) are byte-identical across the two local runtimes. The fixtures were designed to expose specific failures. They are correlated and were visible to the implementer. A pass count must never be reported as a model accuracy rate or a confidence bound.

| Area | Evidence | Remaining boundary |
| --- | --- | --- |
| Workspaces and input coverage | F01–F07 cover unowned files, drift, previews, missing attachments, embedded objects and failed scans. The [contention exercise](./workspace-observations.json) uses four workers, three shared and three separate batches of 200 calls. | Verify extraction against original documents. A read-only staged view needs external worker isolation. |
| Verification | V01–V05 check unanswered arithmetic, unrelated work, stale attempts, missing evidence and bound checkpoints. Named claims are recomputed independently from cited inputs. | Human reviewers must assess omissions, meaning, units and whether the chosen assertions cover material risks. |
| Grading | G01–G14 check the archive, identical deliverables, missing journals, reversed postings, incorrect recommendations and escalation. Registered grades require two independent forms and a third on disagreement. | Validate the rubric and evaluator error rate on new cases with qualified people. Grade identities and independence require external checks. |
| Promotion and statistical checks | P01–P08 address incomplete or unmarked data, blocked decisions, repeat accounting, cost and false gains. Additional tests cover enrollment, case families, deadlines, statistical bounds and missing billing. | A plan description cannot prove adequate power, independence or representative sampling. No automatic rollout. |
| Participant influence | D01–D09 cover ties, missing votes, prior contributors, minority evidence, unperformed rounds and order changes. Additional tests exercise conflicted ratings, failed synthesis, identity and receipt checks. | A conflict is a reason to withhold a decision. It cannot establish intent. Different families can share blind spots. |
| Routing | R01–R13 exercise easy but costly actions, multilingual requests, benign lookalikes, attachments and unsealed observations. Additional tests retain disqualified tiers and exclude contaminated or public development samples. | Routing still uses rules with shadow evaluation. Private calibration and under-triage testing are outstanding. |
| Spending and recovery | T01–T04 check zero-dispatch setup failures, missing billing and bounded recovery. The metered fixture tests shared budgets, role-specific views, duplicate admission, unknown responses, invalid receipts and grading. | Simulated billing validates the interface. Actual restrictions, model revisions and charges need external reconciliation. |

The old observations and control IDs remain available. The harness recognizes explicit refusals of an unowned workspace or conflicted arbiter, and treats new panel approval labels as insufficient for an unanswered accounting request. Replaying the original data still fails the original 45 conditions. The current regression suite also exercises a synthetic paired study from registration through adjudication and comparison.

## Reproduction

Use a disposable checkout on macOS or Linux with a separate home, no credentials and no user cases. Run the commands under each supported Node version. The local clean dependency installation used the existing npm cache with `npm ci --offline --ignore-scripts --no-audit --no-fund`. The remote CI matrix is configured separately. No remote CI or production isolation test is claimed here.

```sh
npm test
node audits/2026-12-26/verify.mjs > new-checks.csv
node audits/2026-12-26/workspace-check.mjs > contention.json
node audits/2026-12-26/verify.mjs --recorded > historical-checks.csv
# The historical replay should exit 1 and match the original checks.csv.
```

Inspect both exit codes and outputs. A missing observation or failed script is a failed test, never a pass. These runs used synthetic data and temporary local doubles. No live provider, campaign, payment or business action was requested.

## Before the first live pilot

1. Deploy the [gateway contract](../../OPERATIONS.md#isolation-and-accounting-contract) with an independent event store and enforced budgets. Demonstrate isolation, blocked side effects, provider-side limits, failure recovery and receipt reconciliation in a disposable environment. Full-access T3 alone cannot supply this boundary.
2. Use qualified people to prepare new private cases and independent references. Start with one synthetic case per domain and reconcile every scheduled attempt, charge, label and review minute. Stop on any unexplained gap. Keep router recommendations in shadow evaluation.
3. Register a separate powered study before making performance claims. Publish limitations, missing outcomes, severe escapes, uncertainty and measured costs. Require explicit human approval before consequential use. Keep the earlier interrupted review archived and start fresh under the new bindings.
