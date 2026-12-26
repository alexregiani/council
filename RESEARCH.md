# Why it works this way

What the research says about AIs that rate and challenge each other, and what this council does with it. Read in December 2026 from the papers' abstracts, and from the full text where it says so. Most are preprints, so treat the numbers as good evidence and not as settled.

## Use AIs from different companies

- In a 42-task experiment, one diverse model team with judge selection had an adjusted preference rate of 81.0% against the study baseline. A separate two-judge panel scored the same treatment at 61.1%. Judge choice affected the magnitude. Neither figure estimates Council's accuracy or financial risk. [When Agents Disagree, Table 2](https://arxiv.org/html/2603.20324v1)
- Debate between copies of a model often fails to beat that model on its own. Mixing models is what helped every debate method tested. [Stop Overvaluing Multi-Agent Debate](https://arxiv.org/abs/2502.08788)

**Here:** one AI each from OpenAI, Anthropic and Google.

## Work alone first, then confront once

- GPT, Claude and Gemini forecast better after reading each other's reasoning, when all had the same information. Copies of one model gained nothing. [The Wisdom of Deliberating AI Crowds](https://arxiv.org/abs/2512.22625)
- More rounds of discussion before a vote made results worse. [Voting or Consensus?](https://arxiv.org/abs/2502.19130)
- In debate, models often give up a right answer for a wrong one because they favour agreement. [Talk Isn't Always Cheap](https://arxiv.org/abs/2509.05396)

**Here:** the same locked files for all, a first answer nobody else sees, and one confrontation. Each criticism has to be accepted or turned down with a reason. The author gets the arguments and not the scores, so it cannot simply follow the majority. In a test with small models, a mistake by one of them spread to all three this way. So an author has to check whatever it takes over, and in the second rating the others look for right things that got lost and wrong ones that came in. In the repeat, the same mistake was caught and taken out.

## Reduce identity cues

- AIs defer to others or stick to their own answer depending on whose it is. Taking the names away reduces that. [When Identity Skews Debate](https://arxiv.org/abs/2510.07517)
- Hiding names in one place and not in another is not enough, and can look as if there were no bias. [Peer Identity Bias](https://arxiv.org/abs/2604.22971)

Council replaces author names with aliases in review materials. Writing style and content can still provide clues. Staging does not restrict the entire host filesystem.

## An AI's opinion of its own answer does not count

- All four model families tested favoured answers from their own family, by 3 to 8 points. [Who Judges Matters](https://arxiv.org/abs/2609.17857)

**Here:** each AI rates only the other two and picks the better of them. In the first council with these three, an AI could also pick its own answer. All five picks were for the AI's own, so that choice is gone. It only comes back when two AIs are left, because giving way then says more than the scores do.

## Give reasons first, then scores, then a pick

- Nice formatting sways AI judges more than anything else tested. Reasoning before the verdict was the one fix that helped everywhere. [Judging the Judges](https://arxiv.org/abs/2604.23178), full text
- Scores alone tie in 67% of comparisons. Comparing answers directly found 61% of the possible gain from choosing, and scores found 21%. [When LLM Judge Scores Look Good but Best-of-N Decisions Fail](https://arxiv.org/abs/2603.12520)
- Direct comparisons are easier to fool: details that should not matter flipped 35% of them, and 9% of scores. [Pairwise or Pointwise?](https://arxiv.org/abs/2504.14716)

**Here:** formatting is levelled before anyone rates. Each AI says what it checked, lists the problems, scores each point, compares the answers, and then picks. The scores decide, and the picks where scores are within five points. When the two disagree, the result says it was close.

## Keep correctness objections separate from writing quality

- [LLM Council Core](https://pypi.org/project/llm-council-core/), an open-source council, caps the total score of an answer that is not accurate.
- Exams correct for strict and lenient examiners with a rating model. [Correcting Human Labels for Rater Effects](https://arxiv.org/abs/2602.22585) applies one to human ratings of AI output.

**Here:** being right counts for half of the score, and an answer that one rater finds wrong goes behind those that nobody does. Scores are evened out for strict raters with a simpler version of that model. The first version capped the total instead. The council was then given its own design to improve and found that the cap could make the wrong answer win, because the AI that caught a mistake passed for a strict one. In simulated councils with made-up raters, one critic being enough let wrong answers win less often than waiting for both.

## Choose the best answer, do not blend them

- Blending three answers into one lost to a single model in 82% of comparisons. [When Agents Disagree](https://arxiv.org/abs/2603.20324), full text
- Another study found the opposite: a judge that merges the best parts beat picking one. [Making, not Taking, the Best of N](https://arxiv.org/abs/2510.00931)

**Here:** both. Each AI improves its own answer with what is good in the others, and then the best is chosen. One author, one coherent answer.

## Agreement is not proof

- In one evaluation, correlated errors reduced the effective vote count of nine AI judges from seven families to roughly two. This estimate depends on the tasks and judges. [Nine Judges, Two Effective Votes](https://arxiv.org/abs/2605.29800)

**Here:** the result says whether they agreed before they saw each other, which is worth more than agreeing afterwards. It never presents the score as proof.

## What to expect

- On 100 eye-medicine cases, councils of leading models were right in 95.0% against 90.8% for the models on their own, and gave harmful answers in 10.0% against 22.5%. They answered alone, ranked each other without names, and one of them wrote up the result. [Deliberative multi-agent LLMs in ophthalmology](https://arxiv.org/abs/2603.21447)
- On 100 research questions, a council clearly beat two of its three models and only matched the best one. [An Inspectable LLM Council](https://arxiv.org/abs/2604.02923)

So the gain is mostly fewer mistakes, and not having to know in advance which AI is best for your question. For a simple question, one AI is enough. Whether this council beats its best member on your own questions has not been measured.
