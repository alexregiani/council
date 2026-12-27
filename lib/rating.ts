// How ratings become a result. No AI gets to count, and none gets a say on its own answer.
import type { Criterion, Given, Round } from "./types.ts";

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** One rating out of 100. Being right counts for half, and everything else for the other half. */
export const total = (scores: Record<string, number>, [right, ...rest]: Criterion[]): number =>
  (scores[right.id] + mean(rest.map(({ id }) => scores[id]))) * 5;

/** Enforce no self-scoring and no duplicate (rater, author) edges before computing fair scores. */
const assertValidEdges = (given: Pick<Given, "rater" | "author">[]): void => {
  const seen = new Set<string>();
  for (const edge of given) {
    if (edge.rater === edge.author) {
      throw new Error(`Invalid self-rating edge detected for seat "${edge.rater}".`);
    }
    const key = `${edge.rater}->${edge.author}`;
    if (seen.has(key)) {
      throw new Error(`Duplicate rating edge detected for "${key}".`);
    }
    seen.add(key);
  }
};

/**
 * Each answer's score, with strict and lenient raters evened out. Nobody rates their own answer, so
 * plain averages would favour the strictest rater: its strictness hits only the others. This finds
 * the scores and the strictness that together fit the ratings best.
 */
export const fair = (given: Pick<Given, "rater" | "author" | "total">[]): Record<string, number> => {
  assertValidEdges(given);
  const authors = [...new Set(given.map(({ author }) => author))];
  const raters = [...new Set(given.map(({ rater }) => rater))];
  let leniency = Object.fromEntries(raters.map((rater) => [rater, 0]));
  let scores: Record<string, number> = {};
  for (let pass = 0; pass < 200; pass++) {
    scores = Object.fromEntries(
      authors.map((author) => [
        author,
        mean(given.filter((each) => each.author === author).map((each) => each.total - leniency[each.rater])),
      ]),
    );
    const raw = raters.map((rater) =>
      mean(given.filter((each) => each.rater === rater).map((each) => each.total - scores[each.author])),
    );
    const middle = mean(raw);
    leniency = Object.fromEntries(raters.map((rater, at) => [rater, raw[at] - middle]));
  }
  return scores;
};

/** Below this out of 10 for being right, an answer is not to be relied on. The raters are told so. */
const WRONG = 5;
/** Below this many points apart, two answers are as good as each other. */
const CLOSE = 5;

/** The raters who find an answer wrong. */
export const doubters = ({ given }: Round, author: string, [right]: Criterion[]): string[] =>
  given.filter((each) => each.author === author && each.scores[right.id] < WRONG).map(({ rater }) => rater);

/**
 * The answers from best to worst. One that a rater finds wrong goes behind those that nobody does,
 * whatever its score. Then the score decides, or the raters' picks where scores are too close to.
 * Also flags `conflictedVeto` on >=3-seat panels when `first` reached #1 only by vetoing all rivals
 * or casting the sole uncorroborated `right < 5` veto against a rival that other raters scored >= 8.
 */
export const decide = (
  round: Round,
  criteria: Criterion[],
): {
  order: string[];
  scores: Record<string, number>;
  close: boolean;
  noWinner: boolean;
  tied: boolean;
  sensitiveToBallot?:{rater:string;alternative:string};
  conflictedVeto?: { beneficiary: string; displaced: string[] };
} => {
  const { given, picks } = round;
  const rightId = criteria[0].id;
  const scores = fair(given);
  const votes = (author: string) => picks.filter(({ rater, pick }) => pick === author && rater !== author).length;
  const wrong = (author: string) => doubters(round, author, criteria).length / given.filter((each) => each.author === author).length;
  const ranked = Object.keys(scores).sort((one, other) => wrong(one) - wrong(other) || scores[other] - scores[one]);
  // Of two answers, each has one rater, and the scores only show which is stricter. Giving way says more.
  const two = ranked.length === 2;
  const level = ranked.filter((author) => wrong(author) === wrong(ranked[0]) && (two || scores[ranked[0]] - scores[author] < CLOSE));
  const [first] = level.sort((one, other) => votes(other) - votes(one));
  const rest = ranked.filter((author) => author !== first);
  const noWinner = !first || wrong(first) > 0;
  const rivals = rest.filter((author) => wrong(author) < 1 || wrong(first) === 1);

  let conflictedVeto: { beneficiary: string; displaced: string[] } | undefined;
  if (!two && !noWinner && first) {
    const firstRatings = given.filter((g) => g.rater === first);
    const sweptAllRivals = firstRatings.length >= 2 && firstRatings.every((g) => g.scores[rightId] < WRONG);
    const displaced = rest
      .filter((victim) => {
        const d = doubters(round, victim, criteria);
        if (d.length !== 1 || d[0] !== first) return false;
        const othersOnVictim = given.filter((g) => g.author === victim && g.rater !== first);
        if (othersOnVictim.length === 0) return false;
        if (sweptAllRivals && othersOnVictim.every((g) => g.scores[rightId] >= WRONG)) return true;
        // A beneficiary's rating has already depressed the rival's score.
        // Require independent confirmation before resolving a material veto.
        return othersOnVictim.every((g) => g.scores[rightId] >= 8);
      })
      .sort((a, b) => scores[b] - scores[a]);
    if (displaced.length > 0) {
      conflictedVeto = { beneficiary: first, displaced };
    }
  }

  // A soft downgrade can change the winner without triggering a veto. Remove
  // the beneficiary's ratings, refit rater effects and require a material lead.
  const remaining=given.filter(edge=>edge.rater!==first);
  const leaveOut=!two&&!noWinner&&!conflictedVeto&&ranked.every(a=>remaining.some(e=>e.author===a))
    ?fair(remaining):undefined;
  const alternative=leaveOut && rest.filter(a=>remaining.every(e=>e.author!==a||e.scores[rightId]>=WRONG))
    .sort((a,b)=>leaveOut[b]-leaveOut[a]).find(a=>leaveOut[a]-leaveOut[first]>=CLOSE-1e-8);
  return {
    ...(alternative?{sensitiveToBallot:{rater:first,alternative}}:{}),
    order: [first, ...rest],
    scores,
    noWinner,
    tied: !noWinner && level.some(other => other !== first && votes(other) === votes(first) &&
      (two || Math.abs(scores[first]-scores[other]) < 1e-8)),
    ...(conflictedVeto ? { conflictedVeto } : {}),
    close: noWinner
      ? false
      : Boolean(conflictedVeto) ||
        (two
          ? wrong(rest[0]) === 0 && votes(first) === votes(rest[0])
          : rivals.some((other) => scores[first] - scores[other] < CLOSE || votes(other) > votes(first))),
  };
};

/** Whether every seat found that every other answer comes to its own conclusion. */
export const agreed = ({ given }: Round): boolean => given.every(({ sameConclusion }) => sameConclusion);
