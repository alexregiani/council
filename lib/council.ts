// The classic council, from the task to the result.
//
// 1. answer    each AI does the task alone (optionally under orthogonal specialist roles)
// 2. rate      each rates the others' answers, without knowing whose they are
// 3. improve   each answers its critics and writes a better version (unless --quick meets strict exit floor)
// 4. rate      again, on the new versions; the best one wins
// 5. fix       only if the winner still has serious problems (and not a 2-seat tie): its author gets a last go
// 6. confirm   the others say whether that settled it, and can turn the fix down
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as briefs from "./briefs.ts";
import * as papers from "./papers.ts";
import { agreed, decide, doubters, total } from "./rating.ts";
import { auditCouncilRigor, auditVerificationTraces, isQuantitativeTask, type TraceClaim } from "./rigor.ts";
import { createSessionRunner, requireAll, type Tools } from "./runner.ts";
import { each, list, object, oneOf, TEXT, YES } from "./schema.ts";
import type { Schema } from "./t3.ts";
import { says, shuffle } from "./text.ts";
import type { Answer, Ballot, Exchange, Improved, Problem, Reply, Result, Round, Run, Verdict } from "./types.ts";

export type { Tools } from "./runner.ts";

const ANSWER = object({ contextId: TEXT, answer: TEXT, unsure: list(TEXT, 3) });
const ballot = (run: Run, letters: string[]): Schema =>
  object({
    answers: each(
      letters,
      object({
        checked: TEXT,
        problems: list(object({ quote: TEXT, problem: TEXT, serious: YES }), 6),
        best: TEXT,
        sameConclusion: YES,
        scores: each(run.criteria.map(({ id }) => id), { type: "integer", minimum: 0, maximum: 10 }),
      }),
    ),
    why: TEXT,
    // An AI nearly always picks its own answer when it may, and that says nothing about the others.
    pick: oneOf(...letters, ...(letters.length === 1 ? ["mine"] : [])),
  });
const numbers = (problems: Problem[]): string[] => problems.map((_, at) => `P${at + 1}`);
const improved = (problems: Problem[]): Schema =>
  object({
    ...(problems.length === 0 ? {} : { replies: each(numbers(problems), object({ criticism: oneOf("right", "partly right", "wrong"), reply: TEXT })) }),
    answer: TEXT,
    changes: list(TEXT, 5),
    unsure: list(TEXT, 3),
  });
const verdict = (problems: Problem[]): Schema =>
  object({ problems: each(numbers(problems), object({ settled: YES, why: TEXT })), broken: TEXT, send: oneOf("new", "earlier") });

/** Why an improved answer cannot be used, if it cannot. */
const unfit = ({ answer, replies = {} }: Improved): string | null => {
  const words = Object.values(replies).map(({ reply }) => reply.trim());
  if (answer.trim() === "") return "the answer is empty.";
  return words.some((one) => one === "" || words.filter((other) => other === one).length > 2)
    ? "it gives several criticisms the same reply, or none, instead of dealing with each."
    : null;
};

type Raised = Problem & { from: string };

export const hold = async (run: Run, tools: Tools): Promise<Result> => {
  const runner = createSessionRunner(run, tools, run.roles);
  const rightId = run.criteria[0].id;

  const alone = await runner.runRound<Answer>({
    name: "1-answer",
    question: (seat) => ({ brief: briefs.answer(run, runner.roles?.[seat.id]), schema: ANSWER }),
    flaw: ({ contextId, answer }) =>
      contextId.trim() !== run.contextId
        ? "it does not give the context ID in INDEX.md, so the shared files were not read."
        : answer.trim() === ""
          ? "the answer is empty."
          : null,
    allowFailover: true,
    minQuorumReason: "rate each other",
  });

  // The authors sit in a circle seeded by private aliasSeed so every answer is read first as often as last.
  const circle = shuffle(runner.activeSeats().map(({ id }) => id), runner.state.aliasSeed);
  const seen = Object.fromEntries(
    circle.map((id, at) => [id, [...circle.slice(at + 1), ...circle.slice(0, at)].map((author, n) => ({ letter: "ABCD"[n], author }))]),
  );

  const ratePaperPaths: Record<string, string> = {};
  const rate = async (
    name: string,
    brief: (run: Run, file: string, many: boolean) => string,
    show: (author: string) => Omit<papers.Shown, "letter">,
  ): Promise<Round> => {
    const ballots = await runner.runRound<Ballot>({
      name,
      question: ({ id }) => {
        const file = tools.paper(`${name}-for-${id}`, papers.answers(seen[id].map(({ letter, author }) => ({ letter, ...show(author) }))));
        if (name === "2-rate") ratePaperPaths[id] = file;
        return { brief: brief(run, file, seen[id].length > 1), schema: ballot(run, seen[id].map(({ letter }) => letter)) };
      },
      flaw: ({ answers }, seat) => {
        const values = Object.values(answers);
        if (values.some(({ checked }) => checked.trim() === "")) {
          return "it scores answers without checking them.";
        }
        if (values.some((rating) => rating.scores[rightId] < 5 && rating.problems.length === 0)) {
          return "it gives less than 5 for being right without listing any problem.";
        }
        for (const { letter, author } of seen[seat.id] ?? []) {
          const rating = answers[letter];
          if (!rating || rating.scores[rightId] >= 5) continue;
          if (!rating.problems.some((p) => p.serious)) {
            return `it gives less than 5 for being right on Answer ${letter} without marking any problem as serious.`;
          }
          const peerText = show(author).answer;
          const badQuote = rating.problems.find((p) => p.quote.trim() !== "" && !says(peerText, p.quote));
          if (badQuote) {
            return `it gives less than 5 for being right on Answer ${letter} using a quote that does not appear in Answer ${letter}.`;
          }
        }
        return null;
      },
    });
    const authorOf = (rater: string, mark: string) => seen[rater].find(({ letter }) => letter === mark)?.author ?? rater;
    return {
      given: Object.entries(ballots).flatMap(([rater, { answers }]) =>
        Object.entries(answers).map(([letter, rating]) => ({
          ...rating,
          rater,
          author: authorOf(rater, letter),
          total: total(rating.scores, run.criteria),
        })),
      ),
      picks: Object.entries(ballots).map(([rater, { pick, why }]) => ({ rater, pick: authorOf(rater, pick), why })),
    };
  };

  /** Everything the others hold against one answer, the serious first, mixed so that no order gives a critic away. */
  const against = (author: string, { given }: Round): Raised[] =>
    shuffle(
      given.filter((rating) => rating.author === author).flatMap(({ rater, problems }) => problems.map((problem) => ({ ...problem, from: rater }))),
      `${runner.state.aliasSeed}/${author}`,
    ).sort((one, other) => Number(other.serious) - Number(one.serious));
  const answered = (problems: Raised[], replies: Record<string, Reply> = {}): Exchange[] =>
    problems.map((problem, at) => ({ ...problem, ...replies[`P${at + 1}`] }));

  const firstRound = await rate("2-rate", briefs.rate, (author) => alone[author]);
  const firstDecision = decide(firstRound, run.criteria);

  // Opt-in --quick (ISS-08 Option B): exit after 2-rate ONLY when all 6 strict consensus floors pass.
  const fullRound = (round:Round) => round.picks.length === run.seats.length &&
    round.given.length === run.seats.length * (run.seats.length - 1);
  const canExitEarly =
    run.quick === true &&
    fullRound(firstRound) && agreed(firstRound) &&
    !firstDecision.close && !firstDecision.sensitiveToBallot &&
    firstDecision.scores[firstDecision.order[0]] >= 85 &&
    firstRound.given.every((g) => g.scores[rightId] >= 8) &&
    firstRound.given.every((g) => g.problems.length === 0) &&
    alone[firstDecision.order[0]].unsure.length === 0;

  const taskPath = join(run.dir, "dossier", "case.md");
  const quantitative = isQuantitativeTask(run.preset, existsSync(taskPath) ? readFileSync(taskPath, "utf8") : "");
  const hasHarnessProbe = Boolean(run.stageDir && tools.telemetry);
  const attachTraceAlerts = (
    rigor: ReturnType<typeof auditCouncilRigor>,
    claims: TraceClaim[],
  ): ReturnType<typeof auditCouncilRigor> => {
    const traceAlerts = auditVerificationTraces({
      steps: tools.telemetry?.snapshot().steps ?? [],
      claims,
      quantitative,
      hasHarnessProbe,
    });
    for (const a of traceAlerts) {
      rigor.alerts.push(a);
      if (rigor.perSeat[a.seat]) rigor.perSeat[a.seat].alerts++;
    }
    return rigor;
  };

  if (canExitEarly && !quantitative && !requireAll(run)) {
    const [winner] = firstDecision.order;
    const rigor = attachTraceAlerts(
      auditCouncilRigor([...runner.allSeatsById.keys()], { first: firstRound, final: {given:[],picks:[]} }, []),
      [
        ...Object.entries(alone).map(([seat, a]) => ({
          round: "1-answer",
          step: `1-answer-${seat}`,
          seat,
          text: a.answer,
          requireScriptIfQuantitative: true,
        })),
        ...firstRound.given.map((g) => ({
          round: "2-rate",
          step: `2-rate-${g.rater}`,
          seat: g.rater,
          text: g.checked,
          requireScriptIfQuantitative: true,
        })),
      ],
    );
    return {
      title: run.title,
      answer: alone[winner].answer,
      unsure: alone[winner].unsure,
      winner,
      close: false,
      stoppedEarly: true,
      standings: firstDecision.order.map((seat) => ({
        seat,
        first: firstDecision.scores[seat],
        final: firstDecision.scores[seat],
        pickedBy: firstRound.picks.filter(({ rater, pick }) => pick === seat && rater !== seat).map(({ rater }) => rater),
        wrongFor: doubters(firstRound, seat, run.criteria),
      })),
      agreed: { first: true, final: null },
      rounds: { first: firstRound, final: {given:[],picks:[]} },
      confrontation: [],
      disputed: [],
      others: firstDecision.order.slice(1).map((seat) => ({ seat, answer: alone[seat].answer })),
      names: Object.fromEntries([...runner.allSeatsById.entries()].map(([id, s]) => [id, s.name])),
      criteria: run.criteria,
      absent: runner.absent,
      ...(runner.replaced.length > 0 ? { replaced: runner.replaced } : {}),
      contextId: run.contextId,
      ...(runner.roles ? { roles: runner.roles } : {}),
      rigor,
    };
  }

  const raised = Object.fromEntries(circle.map((id) => [id, against(id, firstRound)]));
  const better = await runner.runRound<Improved>({
    name: "3-improve",
    question: ({ id }) => {
      const others = seen[id].map(({ letter, author }) => ({
        letter,
        answer: alone[author].answer,
        liked: firstRound.given.filter((rating) => rating.author === author).map(({ best }) => best),
        flaws: raised[author].filter(({ serious, from }) => serious && from !== id),
      }));
      const file = tools.paper(
        `3-improve-for-${id}`,
        papers.review(raised[id], alone[id].answer, others, Boolean(ratePaperPaths[id])),
      );
      return { brief: briefs.improve(file, ratePaperPaths[id]), schema: improved(raised[id]) };
    },
    flaw: unfit,
  });

  // An AI that had to stop is out as a rater, but what it wrote can still be the best answer.
  const latest: Record<string, { answer: string; unsure: string[] }> = { ...alone, ...better };
  const exchanges = Object.fromEntries(Object.entries(better).map(([id, { replies }]) => [id, answered(raised[id], replies)]));
  const finalRound = await rate("4-rate", briefs.rateAgain, (author) => ({
    answer: latest[author].answer,
    before: alone[author].answer,
    exchanges: exchanges[author],
    unchanged: !(author in better),
  }));
  const { order, scores, close, noWinner, conflictedVeto, tied, sensitiveToBallot } = decide(finalRound, run.criteria);
  const [winner] = order;

  const isTwoSeatTie = order.length === 2 && close;
  let { answer, unsure } = latest[winner];
  let disputed: Result["disputed"] = [];

  if (noWinner) {
    answer = "No eligible answer. Every draft received a correctness objection. Human review required.";
    unsure = [answer];
  } else if (isTwoSeatTie) {
    // ISS-06: With 2 raters in a mutual self-pick tie, strictness bias cannot be separated from quality.
    // Skip winner-only 5-fix and present both tied final drafts neutrally.
    answer = `# Tied Answer 1\n\n${latest[order[0]].answer.trim()}\n\n---\n\n# Tied Answer 2\n\n${latest[order[1]].answer.trim()}`;
    unsure = [...new Set([...latest[order[0]].unsure, ...latest[order[1]].unsure])];
  } else if (tied) {
    answer = "Equally ranked drafts require a human decision.";
    unsure = [answer];
  } else if (sensitiveToBallot) {
    answer=`# Draft under review\n\n${latest[sensitiveToBallot.alternative].answer.trim()}\n\n---\n\n# Alternative draft\n\n${latest[winner].answer.trim()}`;
    unsure=["Removing the leading author's ratings changes the leader by at least five points. Human review required."];
  } else if (conflictedVeto) {
    const displacedLead = conflictedVeto.displaced[0];
    answer = `# Draft under review\n\n${latest[displacedLead].answer.trim()}\n\n---\n\n# Alternative draft\n\n${latest[winner].answer.trim()}`;
    unsure = [
      ...new Set([
        ...latest[displacedLead].unsure,
        ...latest[winner].unsure,
        "Conflicted unilateral veto: the top-ranked seat reached first place only via its own uncorroborated correctness veto against a rival. Human review required.",
      ]),
    ];
  } else {
    const serious = against(winner, finalRound).filter((problem) => problem.serious);
    if (serious.length > 0) {
      let checked = false;
      try {
        const author = runner.allSeatsById.get(winner)!;
        const fixed = await runner.get<Improved>(
          "5-fix",
          author,
          briefs.fix(tools.paper("5-fix", papers.open(serious, answer))),
          improved(serious),
          unfit,
        );
        const dealt = answered(serious, fixed.replies);
        const check = tools.paper("6-confirm", papers.last(fixed.answer, dealt, answer));
        const failures: string[] = [];
        const said = await Promise.all(
          runner
            .activeSeats()
            .filter(({ id }) => id !== winner)
            .map(async (seat) => {
              try {
                return [{ from: seat.id, ...(await runner.get<Verdict>(`6-confirm-${seat.id}`, seat, briefs.confirm(check), verdict(serious))) }];
              } catch (error) {
                failures.push(seat.id + " — " + (error as Error).message);
                runner.absent.push({ seat: seat.id, reason: (error as Error).message });
                return [];
              }
            }),
        );
        if (failures.length && requireAll(run)) throw new Error("Confirmation incomplete. " + failures.join(" | "));
        const verdicts = said.flat();
        const broken = verdicts.filter((each) => each.broken.trim() !== "");
        if (verdicts.length === 0) throw new Error("nobody was left to check the correction.");
        checked = true;
        if (verdicts.filter(({ send }) => send === "earlier").length > verdicts.length / 2) {
          throw new Error(["the correction did more harm than good.", ...broken.map((each) => each.broken)].join(" "));
        }
        disputed = [
          ...dealt.flatMap(({ problem, reply }, at) =>
            verdicts.flatMap(({ from, problems: { [`P${at + 1}`]: one } }) => (one.settled ? [] : [{ from, problem, reply, why: one.why }])),
          ),
          ...broken.map((each) => ({ from: each.from, problem: each.broken, reply: "", why: "The last correction brought this in." })),
        ];
        ({ answer, unsure } = fixed);
      } catch (error) {
        if (!checked && requireAll(run)) throw error;
        // The answer goes out as it was rated, together with what is still wrong with it.
        disputed = serious.map(({ from, problem }) => ({ from, problem, reply: "", why: `This was not corrected: ${(error as Error).message}` }));
      }
    }
  }

  const strictHold = run.routing?.allocation?.policy === "strict" && disputed.length > 0;
  if (strictHold) unsure = [...unsure, "Unresolved objections require human review."];
  const before = firstDecision.scores;
  const confrontation = order
    .filter((author) => author in better)
    .map((author) => ({ author, exchanges: exchanges[author], changes: better[author].changes }));
  const rigor = attachTraceAlerts(
    auditCouncilRigor(
      [...runner.allSeatsById.keys()],
      { first: firstRound, final: finalRound },
      confrontation,
      { rightId, conflictedVeto },
    ),
    [
      ...Object.entries(alone).map(([seat, a]) => ({
        round: "1-answer",
        step: `1-answer-${seat}`,
        seat,
        text: a.answer,
        requireScriptIfQuantitative: true,
      })),
      ...firstRound.given.map((g) => ({
        round: "2-rate",
        step: `2-rate-${g.rater}`,
        seat: g.rater,
        text: g.checked,
        requireScriptIfQuantitative: true,
      })),
      ...finalRound.given.map((g) => ({
        round: "4-rate",
        step: `4-rate-${g.rater}`,
        seat: g.rater,
        text: g.checked,
      })),
    ],
  );

  return {
    title: run.title,
    answer,
    unsure,
    ...(sensitiveToBallot?{sensitiveToBallot}:{}),
    winner: noWinner || tied || strictHold || sensitiveToBallot || conflictedVeto || rigor.alerts.some(a=>a.code==="UNVERIFIED_ARITHMETIC")
      ? null : winner,
    close,
    ...(tied ? { tied: true } : {}),
    ...(conflictedVeto ? { conflictedVeto } : {}),
    standings: order.map((seat) => ({
      seat,
      first: before[seat],
      final: scores[seat],
      pickedBy: finalRound.picks.filter(({ rater, pick }) => pick === seat && rater !== seat).map(({ rater }) => rater),
      wrongFor: doubters(finalRound, seat, run.criteria),
    })),
    agreed: { first: fullRound(firstRound) && agreed(firstRound), final: fullRound(finalRound) && agreed(finalRound) },
    rounds: { first: firstRound, final: finalRound },
    confrontation,
    disputed,
    others: order.slice(noWinner || tied ? 0 : 1).map((seat) => ({ seat, answer: latest[seat].answer })),
    names: Object.fromEntries([...runner.allSeatsById.entries()].map(([id, s]) => [id, s.name])),
    criteria: run.criteria,
    absent: runner.absent,
    ...(runner.replaced.length > 0 ? { replaced: runner.replaced } : {}),
    contextId: run.contextId,
    ...(runner.roles ? { roles: runner.roles } : {}),
    rigor,
  };
};
