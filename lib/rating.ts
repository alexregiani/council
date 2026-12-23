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
 */
export const decide = (round: Round, criteria: Criterion[]): { order: string[]; scores: Record<string, number>; close: boolean } => {
  const { given, picks } = round;
  const scores = fair(given);
  const votes = (author: string) => picks.filter(({ rater, pick }) => pick === author && rater !== author).length;
  const wrong = (author: string) => doubters(round, author, criteria).length / given.filter((each) => each.author === author).length;
  const ranked = Object.keys(scores).sort((one, other) => wrong(one) - wrong(other) || scores[other] - scores[one]);
  // Of two answers, each has one rater, and the scores only show which is stricter. Giving way says more.
  const two = ranked.length === 2;
  const level = ranked.filter((author) => wrong(author) === wrong(ranked[0]) && (two || scores[ranked[0]] - scores[author] < CLOSE));
  const [first] = level.sort((one, other) => votes(other) - votes(one));
  const rest = ranked.filter((author) => author !== first);
  // An answer that every rater finds wrong is no rival, unless they all are.
  const rivals = rest.filter((author) => wrong(author) < 1 || wrong(first) === 1);
  return {
    order: [first, ...rest],
    scores,
    close: two
      ? votes(first) === votes(rest[0])
      : rivals.some((other) => scores[first] - scores[other] < CLOSE || votes(other) > votes(first)),
  };
};

/** Whether every seat found that every other answer comes to its own conclusion. */
export const agreed = ({ given }: Round): boolean => given.every(({ sameConclusion }) => sameConclusion);
