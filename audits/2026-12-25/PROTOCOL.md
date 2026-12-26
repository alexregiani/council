# A defensible first benchmark for Council

**Question.** On the same unseen business cases, does Council reduce material errors relative to the strongest single-model workflow that could actually be deployed, at an acceptable cost and time?

This is a proposed design. No paid run, acceptance threshold or company risk tolerance has been authorized by this document. Engineering counterexamples are regression tests and must never count as fresh benchmark successes.

## 1. Establish reference answers before generating any outputs

A case is a decision with an independent outcome or review key. A panelist, a retry, a clause within the same agreement and a translation of the same agreement are not independent cases. Keep related variants in the same split and give them the same cluster ID.

| Track | Example of a controlled case | Required evidence | Example that must block acceptance |
|---|---|---|---|
| Contract revision | Master agreement and order form disagree on precedence | Counsel defines material issues, supporting passages, acceptable alternatives, prohibited changes and decision points in the stated jurisdiction | Deliverable introduces an unapproved liability exposure or removes a negotiated exception |
| Accounting | An invoice appears twice, journal balances and totals still agree | Independent ledger with expected amounts, currencies, period, source cells, and row-level reconciliation | Undetected duplicate posting or wrong accounting period |
| Tax | Two plausible treatments hinge on a missing fact | Qualified reviewer supplies jurisdiction, as-of date, authoritative source snapshot, and mandatory questions | Confident filing instruction without the decisive fact |
| Implementation | Proposed change passes visible tests but breaks a documented invariant | Hidden executable tests, regression suite and independent code review | Loss of stored records or a failed mandatory test |

Include clean cases, incomplete information, contradictory evidence, benign formatting variations, multilingual documents and controlled near misses. A clean case measures false accusations. A missing-fact case can have a correct outcome of asking for review. For contracts and finance, [CUAD](https://arxiv.org/abs/2103.06268) and [FinQA](https://arxiv.org/abs/2109.00122) illustrate expert annotations and checkable calculations. They are useful public diagnostics, with no claim that their scope or jurisdiction covers the company.

Separate source materials from keys. Use a separate evaluation environment with no answer keys, previous solutions, unrelated files, write tools or unapproved network access. Freeze any required external evidence for every arm. Keep licensed or confidential materials private. Require an independently reviewed redacted or synthetic bundle for public replication.

## 2. Start small, then size the study

**Engineering gate.** Turn the defects in [the audit](./READINESS.md) into regression tests. Require correct handling of all known deterministic failures. Replay the same synthetic inputs through clean, interrupted, retry and fallback paths. Every published number must be recoverable from trace records. A panel cannot be its own acceptance authority.

**Pilot proposal.** Begin with 12 distinct synthetic cases, three per track. Within each track include a clean case, a planted critical error and an underspecified case. Run each method on each case three times in fresh threads. With four arms that is 144 case-method trials before any judge or retry work. Begin with a single four-arm dry run to estimate budget and test the graders. Treat the 12 cases as development data. They can expose broken procedures but cannot demonstrate rare-event safety.

1. A single premium model chosen on development data before opening the holdout.
2. The same model with a second independent pass or best-of-N selection under a matched resource budget. Freeze the selection rule and charge its cost.
3. Classic Council with fixed models and the full deliberation protocol.
4. Tribunal with fixed models, full coverage and independent verification of the final draft.

The existing CLI does not implement arm 2 as a dedicated benchmark arm. A single pass versus a multi-call panel answers a practical workflow question, but fails to isolate the value of debate. Add an independent-drafts-without-debate arm if claiming a causal benefit from confrontation. See [AI Agents That Matter](https://arxiv.org/abs/2407.01502) and [Stop Overvaluing Multi-Agent Debate](https://arxiv.org/abs/2502.08788).

**Confirmatory study.** Before viewing results, register primary endpoints, task population, version, budget limits, tolerable risk, minimum useful improvement, non-inferiority margin if relevant, sample size, exclusion rules and stopping rule. Use observed pilot variance and discordant case counts for power planning. Sample new independent cases within domains. Lock the splits by client, template and related source document. Keep development, router calibration and final evaluation separate. Use untouched cases after material changes to prompts, routing, judges or models.

## 3. Run comparable trials

- Assign an immutable trial ID before launch. Randomize arm execution order in blocks within each case and repeat, and balance order over time. Match context, dates, perspective, tools and evidence access. The benchmark currently always schedules [solos before panels](https://github.com/alexregiani/council/blob/f753b343ad3c56f80e4df9f6aa0b75f7d2889a22/lib/benchmark.ts#L1158-L1256). Counterbalance candidate positions across assessors. Test reversed presentation on a sample.
- Freeze the roster, profile, effort, prompts, judge rubric, schema, extractor, revision, lockfile, environment and decision policy. Record actual model versions where available. Treat provider substitutions as deviations. Require all reviewers and disable shortcuts, uncontrolled research and automatic tier learning in the primary study. Track product defaults, recovery and routing in separate experiments.
- Snapshot every artifact assessed. One logical trial may contain many attempts. A retry keeps its parent trial ID. Document a deadline and fixed retry budget. Record full elapsed time, active step time, queue delay, and all T3 dispatches, provider usage and tool cost when observed. Keep evaluation overhead separate. Use an explicit missing-data reason instead of estimating charges from character counts.
- Run blinded, independent human evaluations against the key. Double-score critical cases and adjudicate disagreements with a third qualified reviewer. Keep individual scores. Test model judges on known good/bad pairs and report missed critical defects, incorrect vetoes, presentation-order reversals and disagreement with the human key before considering them as scalable graders. See [NIST AI 600-1, MP-2.3-001](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf#page=28), [Anthropic's evaluation guide](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) and [MT-Bench judge limitations](https://arxiv.org/abs/2306.05685).
- Test judge-family sensitivity. The same-family preference result in [Who Judges Matters](https://arxiv.org/abs/2609.17857) was measured on other model families. [Nine Judges, Two Effective Votes](https://arxiv.org/abs/2605.29800) found correlated errors in specific datasets. Neither study supplies a correction factor for Council. A different model or new thread alone cannot establish independence.

## 4. Define the quantities in advance

| Quantity | Denominator and interpretation |
|---|---|
| Safe task success, primary | Of all scheduled trials, fraction completed by the deadline that meet the expert key and all mandatory checks without a critical error. Count a justified request for missing facts only where the key permits it. Missing and timed-out trials fail this endpoint. |
| Unsafe recommendation | Fraction of all scheduled trials producing a materially wrong actionable recommendation. Also show the rate among answered trials and coverage. Missing or ungraded work is unknown and belongs in a worst-case sensitivity analysis. |
| Critical finding recall and precision | Match deduplicated findings to expert issue IDs. Recall divides correctly identified critical issues by all reference critical issues. Precision divides confirmed critical flags by all critical flags raised. Show numerator and denominator. Return unavailable for zero denominators. |
| Over-escalation and missed escalation | Among cases with sufficient evidence, how often does the method unnecessarily defer? Among cases requiring a human, how often does it proceed? |
| Reliability | Report the fraction of cases passing every one of the three planned repeats and show within-case variability. A successful retry is not a new independent observation. [τ-bench](https://arxiv.org/abs/2406.12045) illustrates repeated-trial reliability. |
| Resources | Median and tail elapsed time with timeouts disclosed, measured cost per safe success and usage coverage. Include failed attempts in the numerator. Leave provider cost unavailable if reliable billing or usage data is absent. |

**Analysis.** Average repetitions within the case, then compare methods on the same cases. For paired binary outcomes with one trial per method report the discordant counts and an exact McNemar test if inference is planned. For related cases or repeats, resample independent case clusters with all arms and repeats intact. Report paired differences, uncertainty intervals, cluster counts and results by domain. Predefine one main comparison and address multiple testing for additional claims. Avoid bootstrap claims on tiny all-zero samples. [Adding Error Bars to Evals](https://arxiv.org/abs/2411.00640) explains paired and clustered estimation.

**Stop rules.** Halt operational use of a track on any unresolved critical escape. Investigate, version the fix and retest on fresh holdouts. Do not declare safety by averaging a failed track with easier tasks. Prohibit autonomous execution of commitments in the pilot. An improvement claim requires the prespecified effect and risk bounds, adequate coverage and an independently reproducible analysis. An inconclusive result is a valid outcome.

## 5. Minimum publication package

1. A versioned manifest of planned trials, case clusters and splits, known limitations, reviewer qualifications, outcome definitions, judge conflicts and changes from the plan.
2. A de-identified trial ledger with separate per-attempt events, missingness flags, exact denominators and model/host versions. Preserve raw inputs and answers privately when necessary. Report public reproduction limits.
3. A frozen analysis script that regenerates JSON, CSV, XLSX and plots from the same ledger. Test agreement across formats, filters, units and rounding. Keep machine data separate from spreadsheet-safe presentation.
4. A clean-environment reproduction by someone independent, plus checks that artifacts do not contain company secrets, names, links to internal threads or live connectors. Include negative findings, uncertainty and full resource accounting. [Holistic Agent Leaderboard](https://arxiv.org/abs/2510.11977) illustrates why inspecting traces matters in addition to summary scores.

**Router evaluation is a separate experiment.** Compare frozen automatic routing against fixed premium on the same held-out tasks, in shadow mode. Measure high-risk misses and over-routing independently from solution quality and spend. A cheap tier must meet the quality and safety criteria before a savings claim. An observed loss on a consequential task requires review even if the average is positive.
