# Council benchmark readiness audit

**Hold the public leaderboard and high-stakes recommendations.** The benchmark can award a perfect head-to-head win rate to the one answer that every judge rejected. A high-risk accounting review can finish with a green repair badge while its own balance check fails.

25 December 2026 · [Source revision f753b34](https://github.com/alexregiani/council/commit/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22) · [Reproduction script](./reproduce.mjs) · [Recorded outputs](./observations.json) · [Pilot design](./PROTOCOL.md)

| Use | Decision | Condition for moving forward |
|---|---|---|
| Engineering tests | Start now | Use synthetic inputs to fix and retest the defects below. Keep these results outside performance data. |
| Paid comparative pilot | Hold | Correct scoring, input coverage, checkpoint integrity, measurement and trial accounting. Freeze a new measurement version. |
| Public performance claims | Hold | Run an independent, preregistered evaluation on unseen tasks with uncertainty and reproducible artifacts. |
| Client commitments, transfers, taxes or legal conclusions | Human decision only | Require evidence on the exact task, appropriate expert review, and a named human approver. Keep the system advisory. |

## What was tested

I reran strict type checking and all 99 repository tests on macOS with Node 26.3.1. Both jobs in [the commit's CI run](https://github.com/alexregiani/council/actions/runs/51850102821) passed on Node 22. The production dependency audit returned zero reported advisories. This was a targeted correctness and measurement audit, not a security certification.

The local checkout contained **zero finished benchmark or calibration experiments** and the router reported zero observations. These counts describe the checkout at audit time. No live model comparison was performed. The examples below exercise real scoring code and real CLI execution with controlled provider responses. They establish possible failures. Their frequency in ordinary use is unknown.

The useful controls already present include separate first drafts, checks against self-rating in Classic, persisted model selections, required panel coverage on recognized high-risk tasks, and a complete-judge requirement for benchmarks. Keep these controls.

### Reproduce on macOS or Linux

Use the audited revision with its dependencies installed and the four audit files present under the same directory structure. Run from the repository root.

```sh
node audits/2026-12-25/reproduce.mjs > /tmp/council-observed.json
diff -u audits/2026-12-25/observations.json /tmp/council-observed.json
```

The script copies code and the local test driver to a disposable directory, creates synthetic cases there, and deletes it on exit. It changes the provider double only in that directory for the final repair scenario. A clean diff reproduces the findings on the audited version. It does not certify a corrected version. The script uses the actual Markdown parser, workbook reader, report generator, benchmark scorer and CSV/XLSX exporters.

## Release blockers

### 1. A materially wrong answer wins despite unanimous rejection

[Weights and judge instructions](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L252-L293) · [Pairwise calculation](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L423-L448) · [Winner selection](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L540-L546) · Evidence `harm`

For 100 + 10, all three constructed judge filings passed the validator. Each ranked B first and flagged the same arithmetic defect in A.

| Entry | Result | Correctness /10 | Other three axes /10 each | Score /100 | First-place votes | Reported wins |
|---|---:|---:|---:|---:|---:|---:|
| A | 120 | 4 | 10 | 76 | 0 of 3 | 100% |
| B | 110 | 10 | 5 | 70 | 3 of 3 | 0% |

A earns 16 correctness points and 60 other points. B earns 40 and 30. The implementation compares totals first and consults the explicit ranking only on equal scores. A valid ranking is a strict permutation, so two different entries cannot have the same rank. The advertised tie branch is unreachable on valid input. Critical flags affect the overall order only after two other tie-breaks. The separate Classic scoring rule does not protect this leaderboard.

**Required change.** Separate objective correctness, preference and usefulness. A failed deterministic requirement disqualifies a candidate. Route unresolved material flags to human review without letting one unsupported accusation decide the winner. Permit no acceptable answer. Record explicit win, tie, loss or abstention separately from the weighted rubric. Test the table above and an all-unsafe panel.

### 2. The balance check can approve an imbalance

[Accounting parser and balance test](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/artifacts.ts#L116-L165) · Evidence `journal`

- A real Markdown journal containing 10.01 debit and 10.00 credit returned `passed: true`. The comparison uses a strict one-cent threshold on binary floating-point values. For N from 1 through 1,000, comparing N + 0.01 in decimal text with N, **919 of the 1,000** deliberately unbalanced pairs passed. This is a constructed boundary sweep, not an estimate of the real error rate.
- On an otherwise balanced 100/100 table, an additional debit of `USD 900` disappeared from the totals because an unparseable cell skips its entire row. The check still passed. The parser read `1.234,56` as `1.23456`.
- The equal-amount control passed and a whole-unit discrepancy failed. The problem is concentrated in parsing and boundary handling.

**Required change.** Parse according to an explicit locale, currency and scale. Sum integer minor units or exact decimals and compare exactly at the declared precision. Reconcile every input row to a parsed posting, an explicit subtotal or a reported exception. An ambiguous cell makes verification incomplete. Verify totals per currency and journal. Balanced entries can still be incorrect postings.

### 3. A repair claim can turn an unchanged, rejected draft green

[Verification and repair](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/tribunal.ts#L780-L888) · [Repair validator](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/rigor.ts#L185-L199) · [Green status](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/report.ts#L609-L628) · Evidence `repair`

A synthetic high-risk accountants run received three fatal regression reports and zero approvals. The simulated arbiter claimed it changed 120 to 110 but returned the identical draft. The last step was `6-repair`. The system displayed green `REPAIRED` even though the exported journal check returned false. The report also shows the failure separately. It does not reconcile the contradiction. With zero adopted issues or `--no-verify` the final review can be skipped.

**Required change.** Add an explicit pending-review outcome. Require checks against the exact final artifact after every material edit. Verify each claimed fix, run deterministic checks and recheck the final version independently. Bound the loop, then escalate. A failed or missing mandatory check, unresolved fatal finding or unsigned decision card must prevent a green outcome. Do not equate a successful process exit with permission to act.

### 4. Benchmark inputs can be incomplete without a warning in the benchmark

[Extraction](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/extract.ts#L413-L452) · [Dossier index](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/intake.ts#L158-L192) · [Benchmark intake](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L1065-L1077) · Evidence `input`

The test workbook had a decisive statement in filled row 2,001. The extracted text ended at 2,000. The original was retained. The plan showed a warning, but benchmark intake kept only the context ID and the index called the extract full text. The benchmark emitted no such warning. The test does not establish whether a live model would open the original. Similarly, the workbook reader uses displayed or cached values and does not recalculate formulas.

**Required change.** Persist an input coverage manifest per sheet, page and attachment and require explicit handling of partial extraction, scans, missing values and stale calculations. Reject incomplete high-stakes trials before dispatch. Reconcile relevant cells against an independently recalculated reference and verify the answer cites the actual cells or clauses.

### 5. The same benchmark can grade two versions of an answer

[Answer reuse](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L1164-L1182) · [Checkpoint reuse](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/runner.ts#L239-L252) · [Judging](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L1322-L1356) · Evidence `resume`

One synthetic judge failed after two finished. During the interruption I replaced a completed solo answer in a disposable case. Resume regenerated the entry papers with the edit, kept both prior judge filings unchanged and completed with three judgments. The recorded benchmark start time also moved past the first contender's end. This test deliberately changed a file to test consistency. There is no evidence of such an edit in a real case.

**Required change.** Store immutable input, draft, rubric, prompt, judge assignment and configuration identities for each dependent step. On disagreement, refuse resume or start a versioned regrade of every affected cell. Preserve original start and subsequent attempt timestamps. [The context ID](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/intake.ts#L107-L114) is an eight-character display prefix. Retain the full content digest in provenance and version the index separately.

## Measurement and inference defects

### 6. Family exclusion is contaminated and does not drive selection

[Pool](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L1110-L1120) · [Centering](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L381-L395) · [Fallback](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L456-L464) · Evidence `family`, `dispersion`

The judge pool reuses the primary model families. Filtering uses the final prose author's family, so it can retain contributors. The cross-family score subtracts the judge's mean and adds a grand mean computed **before** excluding relatives. Holding the other family's scores at 60, changing only the excluded family's scores from 50 to 90 moved the reported cross-family result from 55 to 75. With no outside judge, the code still reported 80. The main leaderboard ranks by the all-judge score.

On complete balanced data without clipping or rounding, averaging the centered scores yields the original entrant mean. The average judge offset is zero by construction. Centering can still erase between-judge disagreement. Two judges giving every entry 50 and 100 produced an adjusted standard deviation of zero, while the raw sample deviation was 35.36. Neither quantity is an uncertainty interval across cases.

**Required change.** Record every contributing family and judge. Filter before computing any transformation. Use the same independent judge pool for both sides of each comparison, or mark unavailable. Separate raw and transformed dispersion and report family sensitivity. Measure selection quality against human or executable references. Do not describe fresh threads as independent evidence.

### 7. Several displayed measurements have no valid denominator

[Flaw matching](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L295-L299) · [Reductions, lift and efficiency](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L467-L525) · Evidence `emptyQuoteAndTies`, `harm`

Three blank quotes became three verified critical flaws. A quote match establishes text presence only. An omitted obligation requires independent evidence of the requirement and its absence. Multiple flags on the same defect are separate allegations. A zero-defect baseline produced −100% reduction and a benchmark with no solo produced zero lift. The efficiency denominator floors silently turned 76 points in 2 seconds into 760 points/minute instead of 2,280, and 76 points over 500 estimated tokens into 760 per 10,000 instead of 1,520.

**Required change.** Keep allegation, quote match, adjudicated defect and distinct defect ID separate. Use null with a reason for missing baselines or undefined ratios. Report absolute differences as well. For valid positive denominators calculate exact ratios before display rounding. Prefer cost per successful task.

### 8. Call counts, elapsed time and costs measure different things

[Hidden continuations](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/t3.ts#L127-L137) · [Recorder](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/telemetry.ts#L289-L345) · [Rollup](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/telemetry.ts#L523-L569) · [Benchmark exports](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L957-L977) · [Gantt](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/report.ts#L413-L451)

- `callCount` logged three steps and three attempts for five simulated T3 start/send operations. T3 may issue further provider requests within a turn. A step count cannot establish billed calls.
- `benchmarkCost` recorded six T3 operations across contenders and judges. The exported Steps sheet contained two contender rows. Four judge records existed separately. Candidate-only cost is useful if clearly scoped. The end-to-end bill is missing.
- `timeline` represented two one-second calls separated by three hours. The active union correctly measured two seconds and calendar span was 10,802. The Gantt used a calendar offset with the two-second denominator, placing the second bar at x = 2,322,405 in a 740-unit view. Cumulative step duration divided by active time describes overlap. Speedup needs a measured serial baseline.
- The token heuristic divides estimated characters by four. Requested models and effort are recorded. Executed versions, provider token usage, cached and reasoning tokens, tool costs and actual charges remain unestablished.

**Required change.** Write one event per dispatch and outcome including judge work, continuation, failure, resumption and failover. Reconcile with provider records where available. Report logical steps, T3 turns and provider requests separately. Keep unknown usage null. Use aligned calendar or compressed active coordinates. Label latency from the user's perspective separately from time busy.

### 9. Historical rollups manufacture precision and omit failed trials

[Backfill](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L1423-L1479) · [Aggregation](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L1512-L1580) · Evidence `history`

After removing telemetry from a synthetic legacy result, all 12 steps in the master workbook showed 2,400 prompt characters and 1,500 estimated input tokens each. The loader assigns 6,000 effective characters and infers duration from file metadata. The export provided no provenance flag. Of two ordinary runs attempted, only the completed one entered the summary. Failed and malformed data can disappear from comparisons.

**Required change.** Never mix fabricated defaults with observations. Keep missing values null and mark legacy rows. Persist a trial ledger before the first operation. Reconcile planned, attempted, completed, failed, cancelled, expired, invalid and excluded trials. Publish inclusion rules, attrition and denominators. Quarantine malformed records with a reason.

### 10. Risk recognition and model calibration are separate reliability problems

[Routing](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/routing.ts#L49-L115) · [Calibration](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/learning.ts#L83-L109) · [Training labels](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L1370-L1385) · Evidence `routing`

A direct CLI task to proofread a personal guarantee before pledging a house routed to low risk and economy. Explicit high risk selected premium. The T3 host can raise the classification, so this demonstrates the local fallback's limitation. A neutral sheet of repeated x values moved from standard to premium when a new row was labeled 1099, which matched the tax keyword.

Eight synthetic dossiers with identical qualifying scores enabled economy. Seven did not. This is a policy threshold. Even if eight independent, representative cases had **zero true failures** under perfect observation, the one-sided exact 95% upper failure bound would still be 31.2%, from `1 − 0.05^(1/8)`. Reaching a bound below 1% with no failures takes 299 independent cases under those assumptions. These are illustrations, not Council's measured risk or a universally required sample size. [NIST exact binomial limits](https://www.itl.nist.gov/div898/software/dataplot/refman2/auxillar/exacbino.htm)

**Required change.** Keep explicit high-risk floors. For ambiguous commitments require human classification and block automatic downgrades. Test multilingual and indirect phrasing, metadata-only numbers, attachments and negations. Keep routing in shadow mode until independently labeled holdouts validate the actual policy, including false negatives by severity. Preserve prior failures when a case is rerun.

## Additional release checks

- [Classic choice](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/rating.ts#L65-L84) and [two-seat handling](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/council.ts#L210-L218) convert equal votes into a tied output even when one answer is rated 3/10 for correctness and the other 9/10. The first-stage eligibility check does not survive the tie branch. Keep disqualified options out of a tie. Add a no-winner outcome when every candidate is unacceptable. See `twoSeats`.
- [T3 launch](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/t3.ts#L121-L125) uses the project root. [Temporary staging](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/runner.ts#L119-L131) and prompt instructions reduce accidental leaks but do not themselves enforce file or network isolation. No unauthorized access was attempted. Verify effective tool permissions, isolate answer keys from the operating environment, disable unrelated connectors and keep private cases, thread IDs, raw remarks and absolute paths out of public exports.
- [CSV writers](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/telemetry.ts#L577-L584) and [artifact exports](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/artifacts.ts#L111-L114) handle separators but do not enforce spreadsheet-safe text types. Provide safe typed exports for untrusted fields, a separate lossless machine format and regression tests. See [OWASP CSV guidance](https://community.owasp.org/attacks/CSV_Injection).
- Replace absolute claims in [the README](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/README.md#L119-L132) and dashboard with tested scope. In [RESEARCH.md](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/RESEARCH.md#L5-L10), the cited 81% is a study-specific adjusted preference result. [Table 2 of the same paper](https://arxiv.org/html/2603.20324v1) reports 61.1% for the same treatment with a different independent two-judge panel. Neither estimate measures this repository's reliability.

**Bottom line.** The strongest public claim currently supported is that the project implements a testable multi-provider review protocol. Better business decisions, fewer critical errors and lower cost remain hypotheses.
