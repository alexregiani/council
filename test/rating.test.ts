import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, fair, total } from "../lib/rating.ts";
import { level, says, shuffle } from "../lib/text.ts";
import type { Given } from "../lib/types.ts";

const criteria = ["right", "useful", "complete", "clear"].map((id) => ({ id, name: id, meaning: "" }));
/** One rating: how right the answer is, and how good at the other three things. */
const gave = (rater: string, author: string, right: number, ...rest: number[]): Given => {
  const [useful, complete = useful, clear = complete] = rest.length === 0 ? [right] : rest;
  const scores = { right, useful, complete, clear };
  return { rater, author, total: total(scores, criteria), checked: "", problems: [], best: "", sameConclusion: true, scores };
};
const picks = (choices: Record<string, string>) => Object.entries(choices).map(([rater, pick]) => ({ rater, pick, why: "" }));
const rounded = (scores: Record<string, number>) =>
  Object.fromEntries(Object.entries(scores).map(([seat, score]) => [seat, Math.round(score)]));

test("being right counts for half", () => {
  assert.equal(total({ right: 9, useful: 8, complete: 8, clear: 8 }, criteria), 85);
  assert.equal(total({ right: 6, useful: 10, complete: 10, clear: 10 }, criteria), 80);
});

test("an answer that is found wrong cannot win on charm", () => {
  const given = [
    gave("a", "b", 8), gave("a", "c", 8),
    gave("b", "a", 4, 10), gave("b", "c", 8, 2),
    gave("c", "a", 4, 10), gave("c", "b", 8, 2),
  ];
  const { order, scores } = decide({ given, picks: picks({ a: "b", b: "a", c: "a" }) }, criteria);
  assert.ok(scores.a > scores.b);
  assert.deepEqual(order, ["b", "c", "a"]);
  // One rater who finds it wrong is enough. The other may have missed it, so the result is close.
  const missed = [gave("a", "b", 7), gave("a", "c", 7), gave("b", "a", 4, 9), gave("b", "c", 7), gave("c", "a", 10, 9), gave("c", "b", 8)];
  const split = decide({ given: missed, picks: [] }, criteria);
  assert.equal(split.order.at(-1), "a");
  assert.equal(split.close, true);
});

test("finding a mistake does not cost the one who found it", () => {
  // Only "a" sees what is wrong with "c". That must not pass for strictness and lift "b" over "a".
  const given = [
    gave("a", "b", 8), gave("a", "c", 4, 7, 8, 8),
    gave("b", "a", 9, 8, 8, 9), gave("b", "c", 8),
    gave("c", "a", 9, 8, 8, 9), gave("c", "b", 8),
  ];
  assert.deepEqual(decide({ given, picks: picks({ a: "b", b: "a", c: "a" }) }, criteria).order, ["a", "b", "c"]);
});

test("being the strictest rater is no advantage", () => {
  // All three answers are worth 80. "a" gives everyone 30 less than they deserve.
  const given = [gave("a", "b", 5), gave("a", "c", 5), gave("b", "a", 8), gave("b", "c", 8), gave("c", "a", 8), gave("c", "b", 8)];
  const scores = rounded(fair(given));
  assert.equal(scores.a, scores.b);
  assert.equal(scores.b, scores.c);
});

test("a better answer still comes out better, whoever is strict", () => {
  // Worth 90, 70 and 60, with "b" 10 stricter and "c" 10 kinder than "a".
  const worth = { a: 9, b: 7, c: 6 };
  const strict = { a: 0, b: -1, c: 1 };
  const given = (["a", "b", "c"] as const).flatMap((rater) =>
    (["a", "b", "c"] as const).filter((author) => author !== rater).map((author) => gave(rater, author, worth[author] + strict[rater])),
  );
  const { order, scores, close } = decide({ given, picks: [] }, criteria);
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.equal(Math.round(scores.a - scores.b), 20);
  assert.equal(Math.round(scores.b - scores.c), 10);
  assert.equal(close, false);
});

test("picks decide what is too close for scores, and nothing else", () => {
  const near = [gave("a", "b", 8), gave("a", "c", 6), gave("b", "a", 8, 8, 7, 7), gave("b", "c", 6), gave("c", "a", 8, 8, 7, 7), gave("c", "b", 8)];
  const { order, scores, close } = decide({ given: near, picks: picks({ a: "b", b: "a", c: "a" }) }, criteria);
  assert.ok(scores.b > scores.a);
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.equal(close, true);

  const apart = [gave("a", "b", 6), gave("a", "c", 5), gave("b", "a", 9), gave("b", "c", 5), gave("c", "a", 9), gave("c", "b", 6)];
  assert.equal(decide({ given: apart, picks: picks({ a: "b", b: "a", c: "a" }) }, criteria).close, false);
  // Two of them would hand over "b". It does not win for that, but it is worth a look.
  const other = decide({ given: apart, picks: picks({ a: "b", b: "c", c: "b" }) }, criteria);
  assert.equal(other.order[0], "a");
  assert.equal(other.close, true);
});

test("of two answers, the one its rival prefers wins", () => {
  // The scores alone would say "a", because "a" is the stricter of the two.
  const given = [gave("a", "b", 6), gave("b", "a", 8)];
  const settled = decide({ given, picks: picks({ a: "b", b: "b" }) }, criteria);
  assert.deepEqual([settled.order[0], settled.close], ["b", false]);
  const open = decide({ given, picks: picks({ a: "a", b: "b" }) }, criteria);
  assert.deepEqual([open.order[0], open.close], ["a", true]);
});

test("formatting is levelled and the words stay", () => {
  assert.equal(
    level("# Plan 🚀\n\n**Do this** first, *really*.\n\n---\n\n* one\n+ two\n\nsnake_case_name and 2 * 3 * 4"),
    "Plan\n\nDo this first, really.\n\n- one\n- two\n\nsnake_case_name and 2 * 3 * 4",
  );
  const code = "```ts\n# not a heading\nconst a = b ** c;\n```";
  assert.equal(level(`**See**\n\n${code}`), `See\n\n${code}`);
  assert.equal(level("## C#\n**Run `__init__` first**"), "C#\nRun `__init__` first");
});

test("a quote has to be in the answer it is held against", () => {
  const answer = "Raise the price to **$49** in March,\nthen watch churn for 60 days.";
  assert.ok(says(answer, "raise the price to $49 in March, then watch churn"));
  assert.ok(says(answer, "Raise the price ... for 60 days"));
  assert.ok(!says(answer, "Raise the price to $59"));
  assert.ok(!says(answer, "for 60 days ... Raise the price"));
  assert.ok(!says(answer, "..."));
  assert.ok(!says("Margins move by -5% if x < 0.", "+5%"));
  assert.ok(!says("Margins move by -5% if x < 0.", "x > 0"));
  assert.ok(says("- Margins move\n- by −5%", "margins move by -5%"));
});

test("an order is random to a reader and the same on a rerun", () => {
  assert.deepEqual(shuffle([1, 2, 3, 4, 5], "x"), shuffle([1, 2, 3, 4, 5], "x"));
  assert.ok(new Set(["a", "b", "c", "d", "e", "f"].map((seed) => shuffle([1, 2, 3], seed).join())).size > 2);
});

test("a material winner reversal can be held even without a formal veto",()=>{
  const given=[gave("a","b",5),gave("a","c",9),gave("b","a",9),gave("b","c",6),gave("c","a",9),gave("c","b",10)];
  const decision=decide({given,picks:picks({a:"c",b:"a",c:"b"})},criteria);
  assert.equal(decision.order[0],"a");
  assert.deepEqual(decision.sensitiveToBallot,{rater:"a",alternative:"b"});
  assert.equal(decision.conflictedVeto,undefined);
});
