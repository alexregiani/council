// The classic council, from the task to the result.
//
// 1. answer    each AI does the task alone (optionally under orthogonal specialist roles)
// 2. rate      each rates the others' answers, without knowing whose they are
// 3. improve   each answers its critics and writes a better version
// 4. rate      again, on the new versions; the best one wins
// 5. fix       only if the winner still has serious problems: its author gets a last go at them
// 6. confirm   the others say whether that settled it, and can turn the fix down
import * as briefs from "./briefs.ts";
import * as papers from "./papers.ts";
import { agreed, decide, doubters, total } from "./rating.ts";
import { auditCouncilRigor } from "./rigor.ts";
import type { Schema, Submission } from "./t3.ts";
import { shuffle } from "./text.ts";
import type { Answer, Ballot, Exchange, Improved, Problem, Reply, Result, RoleSpec, Round, Run, Seat, Verdict } from "./types.ts";

export type Tools = {
  /** Asks one AI. The same step is only ever asked once, so a stopped council can carry on. */
  ask: <A>(step: string, seat: Seat, brief: string, schema: Schema, thread?: string) => Promise<Submission<A>>;
  /** Marks a step as failed for good. Once the others have gone on, the AI cannot come back into it. */
  drop: (step: string, reason: string) => void;
  /** Writes something for the AIs to read, and returns where it is. */
  paper: (name: string, text: string) => string;
};

const TEXT: Schema = { type: "string" };
const YES: Schema = { type: "boolean" };
const oneOf = (...words: string[]): Schema => ({ type: "string", enum: words });
const list = (items: Schema, most: number): Schema => ({ type: "array", items, maxItems: most });
/** Every key has to be there, and no other. */
const object = (properties: Record<string, Schema>): Schema => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const each = (keys: string[], entry: Schema): Schema => object(Object.fromEntries(keys.map((key) => [key, entry])));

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

export const hold = async (run: Run, { ask, drop, paper }: Tools): Promise<Result> => {
  const absent: Result["absent"] = [];
  const threads: Record<string, string> = {};
  let seats = [...run.seats];
  const allSeatsById = new Map<string, Seat>(run.seats.map((s) => [s.id, s]));
  const activeRoles: Record<string, RoleSpec> | undefined = run.roles ? { ...run.roles } : undefined;
  const fallbackQueue = run.failover && run.fallbacks ? [...run.fallbacks] : [];

  /** Asks one AI, and once more when what it hands in cannot be used. */
  const get = async <A>(step: string, seat: Seat, brief: string, schema: Schema, flaw: (value: A) => string | null = () => null): Promise<A> => {
    const first = await ask<A>(step, seat, brief, schema, threads[seat.id]);
    threads[seat.id] = first.thread;
    const problem = flaw(first.value);
    if (problem === null) return first.value;
    const second = await ask<A>(`${step}-again`, seat, briefs.again(problem), schema, first.thread);
    const still = flaw(second.value);
    if (still !== null) throw new Error(still);
    return second.value;
  };
  /** The same question to every seat at once. One that fails is asked nothing more, and the rest go on. */
  const round = async <A>(
    name: string,
    question: (seat: Seat) => { brief: string; schema: Schema },
    flaw: (value: A) => string | null,
    allowFailover = false,
  ): Promise<Record<string, A>> => {
    const given: Record<string, A> = {};
    const gone: Result["absent"] = [];
    const replacements: Seat[] = [];

    await Promise.all(
      seats.map(async (seat) => {
        try {
          const { brief, schema } = question(seat);
          given[seat.id] = await get(`${name}-${seat.id}`, seat, brief, schema, flaw);
        } catch (error) {
          const reason = (error as Error).message;
          gone.push({ seat: seat.id, reason });
          if (allowFailover && fallbackQueue.length > 0) {
            const backup = fallbackQueue.shift()!;
            if (!allSeatsById.has(backup.id)) {
              allSeatsById.set(backup.id, backup);
              if (activeRoles?.[seat.id]) activeRoles[backup.id] = activeRoles[seat.id];
              try {
                const { brief, schema } = question(backup);
                given[backup.id] = await get(`${name}-${backup.id}`, backup, brief, schema, flaw);
                replacements.push(backup);
              } catch (backupError) {
                gone.push({ seat: backup.id, reason: (backupError as Error).message });
              }
            }
          }
        }
      }),
    );
    absent.push(...gone);
    seats = [...seats.filter(({ id }) => id in given), ...replacements];
    if (seats.length < 2) {
      const reasons = absent.map(({ seat, reason }) => `${allSeatsById.get(seat)?.name ?? seat}: ${reason}`);
      throw new Error(`It takes two AIs to rate each other, and ${seats.length} is left. ${reasons.join(" ")}`);
    }
    for (const { seat, reason } of gone) drop(`${name}-${seat}`, reason);
    // In the order of the seats, whoever finished first: the numbers of the criticisms hang on it.
    return Object.fromEntries(seats.map(({ id }) => [id, given[id]]));
  };

  const alone = await round<Answer>(
    "1-answer",
    (seat) => ({ brief: briefs.answer(run, activeRoles?.[seat.id]), schema: ANSWER }),
    ({ contextId, answer }) =>
      contextId.trim() !== run.contextId
        ? "it does not give the context ID in INDEX.md, so the shared files were not read."
        : answer.trim() === ""
          ? "the answer is empty."
          : null,
    true,
  );

  // The authors sit in a circle, and each reads on from its own place. So every answer is read first
  // as often as last, and each AI knows an answer by the same letter to the end.
  const circle = shuffle(seats.map(({ id }) => id), run.id);
  const seen = Object.fromEntries(
    circle.map((id, at) => [id, [...circle.slice(at + 1), ...circle.slice(0, at)].map((author, n) => ({ letter: "ABCD"[n], author }))]),
  );
  const rate = async (name: string, brief: (run: Run, file: string, many: boolean) => string, show: (author: string) => Omit<papers.Shown, "letter">): Promise<Round> => {
    const ballots = await round<Ballot>(
      name,
      ({ id }) => {
        const file = paper(`${name}-for-${id}`, papers.answers(seen[id].map(({ letter, author }) => ({ letter, ...show(author) }))));
        return { brief: brief(run, file, seen[id].length > 1), schema: ballot(run, seen[id].map(({ letter }) => letter)) };
      },
      ({ answers }) =>
        Object.values(answers).some(({ checked }) => checked.trim() === "") ? "it scores answers without checking them." : null,
    );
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
      `${run.id}/${author}`,
    ).sort((one, other) => Number(other.serious) - Number(one.serious));
  const answered = (problems: Raised[], replies: Record<string, Reply> = {}): Exchange[] =>
    problems.map((problem, at) => ({ ...problem, ...replies[`P${at + 1}`] }));

  const firstRound = await rate("2-rate", briefs.rate, (author) => alone[author]);
  const raised = Object.fromEntries(circle.map((id) => [id, against(id, firstRound)]));
  const better = await round<Improved>(
    "3-improve",
    ({ id }) => {
      const others = seen[id].map(({ letter, author }) => ({
        letter,
        answer: alone[author].answer,
        liked: firstRound.given.filter((rating) => rating.author === author).map(({ best }) => best),
        flaws: raised[author].filter(({ serious, from }) => serious && from !== id),
      }));
      const file = paper(`3-improve-for-${id}`, papers.review(raised[id], alone[id].answer, others));
      return { brief: briefs.improve(file), schema: improved(raised[id]) };
    },
    unfit,
  );
  // An AI that had to stop is out as a rater, but what it wrote can still be the best answer.
  const latest: Record<string, { answer: string; unsure: string[] }> = { ...alone, ...better };
  const exchanges = Object.fromEntries(Object.entries(better).map(([id, { replies }]) => [id, answered(raised[id], replies)]));
  const finalRound = await rate("4-rate", briefs.rateAgain, (author) => ({
    answer: latest[author].answer,
    before: alone[author].answer,
    exchanges: exchanges[author],
    unchanged: !(author in better),
  }));
  const { order, scores, close } = decide(finalRound, run.criteria);
  const [winner] = order;

  let { answer, unsure } = latest[winner];
  let disputed: Result["disputed"] = [];
  const serious = against(winner, finalRound).filter((problem) => problem.serious);
  if (serious.length > 0) {
    try {
      const author = allSeatsById.get(winner)!;
      const fixed = await get<Improved>("5-fix", author, briefs.fix(paper("5-fix", papers.open(serious, answer))), improved(serious), unfit);
      const dealt = answered(serious, fixed.replies);
      const check = paper("6-confirm", papers.last(fixed.answer, dealt, answer));
      const said = await Promise.all(
        seats
          .filter(({ id }) => id !== winner)
          .map(async (seat) => {
            try {
              return [{ from: seat.id, ...(await get<Verdict>(`6-confirm-${seat.id}`, seat, briefs.confirm(check), verdict(serious))) }];
            } catch (error) {
              absent.push({ seat: seat.id, reason: (error as Error).message });
              return [];
            }
          }),
      );
      const verdicts = said.flat();
      const broken = verdicts.filter((each) => each.broken.trim() !== "");
      if (verdicts.length === 0) throw new Error("nobody was left to check the correction.");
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
      // The answer goes out as it was rated, together with what is still wrong with it.
      disputed = serious.map(({ from, problem }) => ({ from, problem, reply: "", why: `This was not corrected: ${(error as Error).message}` }));
    }
  }

  const before = decide(firstRound, run.criteria).scores;
  const confrontation = order
    .filter((author) => author in better)
    .map((author) => ({ author, exchanges: exchanges[author], changes: better[author].changes }));
  const rigor = auditCouncilRigor(
    [...allSeatsById.keys()],
    { first: firstRound, final: finalRound },
    confrontation,
  );

  return {
    title: run.title,
    answer,
    unsure,
    winner,
    close,
    standings: order.map((seat) => ({
      seat,
      first: before[seat],
      final: scores[seat],
      pickedBy: finalRound.picks.filter(({ rater, pick }) => pick === seat && rater !== seat).map(({ rater }) => rater),
      wrongFor: doubters(finalRound, seat, run.criteria),
    })),
    agreed: { first: agreed(firstRound), final: agreed(finalRound) },
    rounds: { first: firstRound, final: finalRound },
    confrontation,
    disputed,
    others: order.slice(1).map((seat) => ({ seat, answer: latest[seat].answer })),
    names: Object.fromEntries([...allSeatsById.entries()].map(([id, s]) => [id, s.name])),
    criteria: run.criteria,
    absent,
    contextId: run.contextId,
    ...(activeRoles ? { roles: activeRoles } : {}),
    rigor,
  };
};
