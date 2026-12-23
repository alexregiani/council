import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { hold } from "../lib/council.ts";
import { buildDossier, readCase } from "../lib/intake.ts";
import { page, text } from "../lib/report.ts";
import type { Run } from "../lib/types.ts";
import { fill, misfit } from "./stand-in.ts";

const CASE = `# Pricing

## Task

Should we raise the price?

## What a good answer does

- Decisive: it picks one price
- Safe: it says how to undo it
`;

const open = async (): Promise<Run> => {
  const dir = mkdtempSync(join(tmpdir(), "council-"));
  writeFileSync(join(dir, "case.md"), CASE);
  mkdirSync(join(dir, "sources"));
  writeFileSync(join(dir, "sources", "churn.csv"), "month,churn\n1,4%\n");
  const { contextId } = await buildDossier(dir, join(dir, "dossier"));
  const seat = (id: string, name: string) => ({ id, name, instance: id, model: id, options: {} });
  return {
    id: "pricing/1",
    ...readCase(CASE),
    root: dir,
    dir,
    contextId,
    seats: [seat("gpt", "GPT-6.3 Astra"), seat("claude", "Claude Opus 5.6"), seat("gemini", "Gemini Neon")],
    web: false,
  };
};

type Asked = { step: string; brief: string; thread?: string };
type Give = (step: string, key: string, path: string) => unknown;

/** Each answer names its author's price, so a rater can recognise whose it is scoring. */
const PRICE: Record<string, string> = { gpt: "$39", claude: "$49", gemini: "$59" };
const WORTH: Record<string, number> = { "$39": 5, "$49": 9, "$59": 7 };
/** The price in the answer a paper shows under a letter. */
const priced = (paper: string, letter: string) => /\$\d+/.exec(paper.split(`<answer letter="${letter}">`)[1].split("</answer>")[0])![0];

const convene = async (
  run: Run,
  give: Give = () => undefined,
  fail: (step: string) => string | undefined = () => undefined,
  slow: Record<string, number> = {},
) => {
  const asked: Asked[] = [];
  const papers: Record<string, string> = {};
  const dropped: string[] = [];
  const result = await hold(run, {
    drop: (step) => void dropped.push(step),
    paper: (name, words) => {
      papers[name] = words;
      return `papers/${name}.md`;
    },
    ask: async (step, seat, brief, schema, thread) => {
      asked.push({ step, brief, thread });
      if (seat.id in slow) await pause(slow[seat.id]);
      const broken = fail(step);
      if (broken !== undefined) throw new Error(broken);
      const paper = papers[/papers\/([\w-]+)\.md/.exec(brief)?.[1] ?? ""] ?? "";
      const worth = (letter: string) => WORTH[priced(paper, letter)];
      const value = fill(schema as any, (key, path) => {
        const own = give(step, key, path);
        if (own !== undefined) return own;
        if (key === "contextId") return run.contextId;
        if (key === "answer") return `Charge ${PRICE[seat.id]} in round ${step[0]}.`;
        if (key === "broken") return "";
        if (key === "pick") {
          const letters = ["A", "B"].filter((letter) => paper.includes(`<answer letter="${letter}"`));
          const [best] = letters.sort((one, other) => worth(other) - worth(one));
          return letters.length === 1 && worth(best) < WORTH[PRICE[seat.id]] ? "mine" : best;
        }
        const letter = /^answers\.(\w)\.scores\.\w+$/.exec(path)?.[1];
        return letter === undefined ? undefined : worth(letter);
      });
      assert.equal(misfit(schema as any, value), null, step);
      return { thread: thread ?? `thread-${seat.id}`, value: value as any };
    },
  });
  return { result, asked, papers, dropped };
};
const steps = (asked: Asked[], start: string) => asked.filter(({ step }) => step.startsWith(start));

test("the answer the others rate best wins, in its improved version", async () => {
  const { result, asked } = await convene(await open());
  assert.equal(result.winner, "claude");
  assert.equal(result.answer, "Charge $49 in round 3.");
  assert.deepEqual(result.standings.map(({ seat, final }) => [seat, Math.round(final)]), [["claude", 90], ["gemini", 70], ["gpt", 50]]);
  assert.equal(result.close, false);
  assert.deepEqual(result.standings[0].pickedBy.sort(), ["gemini", "gpt"]);
  // Twelve questions, in one thread for each AI.
  assert.equal(asked.length, 12);
  assert.ok(asked.filter(({ thread }) => thread !== undefined).every(({ step, thread }) => step.includes(thread!.slice("thread-".length))));
});

test("nobody rates its own answer, and nobody is told whose it is", async () => {
  const { result, papers } = await convene(await open(), (_, key) =>
    key === "problems" ? [{ quote: "", problem: "It has no date.", serious: false }] : undefined,
  );
  for (const { given } of [result.rounds.first, result.rounds.final]) {
    assert.equal(given.length, 6);
    assert.ok(given.every(({ rater, author }) => rater !== author));
  }
  assert.equal(Object.keys(papers).length, 9);
  for (const [name, words] of Object.entries(papers)) assert.doesNotMatch(words, /gpt|claude|gemini|astra|opus|neon/i, name);
  for (const id of ["gpt", "claude", "gemini"]) assert.doesNotMatch(papers[`2-rate-for-${id}`], new RegExp(`\\${PRICE[id]}`));
});

test("every answer is read first by one AI and last by another, under a letter that stays", async () => {
  const { papers, asked } = await convene(await open());
  const seen = (name: string, letter: string) => ["gpt", "claude", "gemini"].map((id) => priced(papers[`${name}-for-${id}`], letter));
  for (const letter of ["A", "B"]) {
    assert.equal(new Set(seen("2-rate", letter)).size, 3);
    assert.deepEqual(seen("4-rate", letter), seen("2-rate", letter));
  }
  // 3-improve briefs point to each seat's own 2-rate paper rather than duplicating inline R1 peer bodies (ISS-08 Option B)
  for (const id of ["gpt", "claude", "gemini"]) {
    const improveBrief = asked.find((a) => a.step === `3-improve-${id}`)!.brief;
    assert.match(improveBrief, new RegExp(`papers/2-rate-for-${id}\\.md`));
  }
});

test("every AI gets the same words in every round", async () => {
  const { asked } = await convene(await open());
  for (const round of ["1-answer", "2-rate", "3-improve", "4-rate"]) {
    const briefs = steps(asked, round).map(({ brief }) => brief.replace(/-for-\w+/g, ""));
    assert.equal(briefs.length, 3);
    assert.equal(new Set(briefs).size, 1, round);
  }
  assert.match(steps(asked, "1-answer")[0].brief, /- Right: .+\n- Decisive: it picks one price\n- Safe:/);
});

test("an author hears every criticism, without the scores, and has to deal with each", async () => {
  const { result, papers } = await convene(await open(), (step, key, path) => {
    if (step.startsWith("2-rate") && key === "problems") {
      return [{ quote: "Charge", problem: `From ${step} on ${path}.`, serious: true }, { quote: "Give it away", problem: "Too cheap.", serious: false }];
    }
    if (key === "criticism") return path.includes("P1") ? "right" : "wrong";
    return undefined;
  });
  const paper = papers["3-improve-for-gpt"];
  assert.equal(paper.match(/^## P\d$/gm)!.length, 4);
  assert.match(paper, /About: "Give it away" \(The answer does not say this\.\)/);
  assert.doesNotMatch(paper, /score|points|\b[79]0\b/i);
  const { exchanges } = result.confrontation.find(({ author }) => author === "gpt")!;
  assert.deepEqual(exchanges.map(({ criticism }) => criticism), ["right", "wrong", "wrong", "wrong"]);
  assert.deepEqual([...new Set(exchanges.map(({ from }) => from))].sort(), ["claude", "gemini"]);
  // The critics see what became of their criticism before they rate again.
  assert.match(papers["4-rate-for-claude"], /The author says this is wrong/);
});

test("who finishes first changes nothing, so a resumed council fits what was done before", async () => {
  const run = await open();
  const give: Give = (step, key) => (step.includes("rate") && key === "problems" ? [{ quote: "", problem: `Found in ${step}.`, serious: false }] : undefined);
  const [one, other] = [await convene(run, give), await convene(run, give, undefined, { gpt: 9, claude: 6, gemini: 1 })];
  assert.deepEqual(one.papers, other.papers);
  assert.deepEqual(one.result, other.result);
});

test("an author is warned of the mistakes in the answers it may borrow from", async () => {
  const { papers } = await convene(await open(), (step, key) =>
    step.startsWith("2-rate") && key === "problems" ? [{ quote: "", problem: `Found in ${step}.`, serious: true }] : undefined,
  );
  // What GPT found in the others it knows already. What they found in each other is new to it.
  const others = papers["3-improve-for-gpt"].split("# The other answers")[1];
  assert.equal(others.match(/Serious problems another reader found/g)!.length, 2);
  assert.match(others, /Found in 2-rate-claude/);
  assert.match(others, /Found in 2-rate-gemini/);
  assert.doesNotMatch(others, /Found in 2-rate-gpt/);
});

test("an author's doubts go to the critics, and not to the final judges", async () => {
  const { papers } = await convene(await open(), (_, key) => (key === "unsure" ? ["Whether churn holds."] : undefined));
  assert.match(papers["2-rate-for-gpt"], /not sure of:\n\n- Whether churn holds\./);
  assert.doesNotMatch(papers["4-rate-for-gpt"], /Whether churn holds/);
});

/** The winner is left with one serious problem from each of the others. */
const troubled: Give = (step, key) => {
  if (step.startsWith("4-rate") && key === "problems") return [{ quote: "", problem: `Left by ${step}.`, serious: true }];
  return key === "settled" ? true : undefined;
};
const RATED = "Charge $49 in round 3.";
const FIXED = "Charge $49 in round 5.";

test("serious problems left in the winner go back to its author once", async () => {
  const { result, asked, papers } = await convene(await open(), (step, key, path) =>
    step === "6-confirm-gemini" && path === "problems.P1.settled" ? false : troubled(step, key, path),
  );
  assert.equal(result.answer, FIXED);
  assert.equal(steps(asked, "6-confirm").length, 2);
  assert.match(papers["6-confirm"], /<answer letter="A">\n\nCharge \$49 in round 5\.[^]+<earlier letter="A">\n\nCharge \$49 in round 3\./);
  assert.deepEqual(result.disputed.map(({ from }) => from), ["gemini"]);
  assert.match(page(result), /Still disputed/);

  const calm = await convene(await open());
  assert.equal(steps(calm.asked, "5-fix").length, 0);
  assert.doesNotMatch(page(calm.result), /Still disputed/);
});

test("the last correction only goes out when the others accept it", async () => {
  const run = await open();
  const after = async (give: Give, fail?: (step: string) => string | undefined) =>
    (await convene(run, (step, key, path) => give(step, key, path) ?? troubled(step, key, path), fail)).result;

  const refused = await after((_, key) => (key === "send" ? "earlier" : key === "broken" ? "The date is gone." : undefined));
  assert.equal(refused.answer, RATED);
  assert.equal(refused.disputed.length, 2);
  assert.match(refused.disputed[0].why, /not corrected: .+more harm than good\. The date is gone\./);

  const split = await after((step, key) => (step !== "6-confirm-gpt" ? undefined : key === "send" ? "earlier" : key === "broken" ? "The date is gone." : undefined));
  assert.equal(split.answer, FIXED);
  assert.deepEqual(split.disputed.map(({ from, problem }) => [from, problem]), [["gpt", "The date is gone."]]);

  const empty = await after((step, key) => (step.startsWith("5-fix") && key === "answer" ? " " : undefined));
  assert.equal(empty.answer, RATED);
  assert.match(empty.disputed[0].why, /the answer is empty/);

  const alone = await after(() => undefined, (step) => (step === "6-confirm-gpt" ? "Usage limit reached." : undefined));
  assert.equal(alone.answer, FIXED);
  assert.deepEqual(alone.absent.map(({ seat }) => seat), ["gpt"]);

  const nobody = await after(() => undefined, (step) => (step.startsWith("6-confirm") ? "Usage limit reached." : undefined));
  assert.equal(nobody.answer, RATED);
});

test("an AI that never answered leaves, and the other two finish", async () => {
  const { result, dropped } = await convene(await open(), undefined, (step) => (step === "1-answer-claude" ? "Usage limit reached." : undefined));
  assert.equal(result.winner, "gemini");
  // GPT says Gemini's is better than its own, and Gemini agrees. That settles it.
  assert.equal(result.close, false);
  assert.deepEqual(result.absent, [{ seat: "claude", reason: "Usage limit reached." }]);
  assert.deepEqual(dropped, ["1-answer-claude"]);
  assert.match(text(result), /Claude Opus 5\.6 had to stop before the end: Usage limit reached\.\n/);
});

test("an AI that stops later can still have the best answer", async () => {
  const { result, asked, papers } = await convene(await open(), undefined, (step) => (step === "3-improve-claude" ? "Usage limit reached." : undefined));
  assert.equal(result.winner, "claude");
  assert.equal(result.answer, "Charge $49 in round 1.");
  assert.equal(steps(asked, "4-rate").length, 2);
  assert.match(papers["4-rate-for-gpt"], /Its author had to stop and never saw the criticism/);
  assert.match(page(result), /Its last answer stayed in the race/);
});

test("one AI cannot rate itself, so alone it stops and says why", async () => {
  await assert.rejects(
    convene(await open(), undefined, (step) => (step.startsWith("1-") && !step.endsWith("gpt") ? "Signed out." : undefined)),
    /takes two AIs.+Claude Opus 5\.6: Signed out\..+Gemini Neon: Signed out\./,
  );
});

test("an AI that did not read the shared files is asked again, then left out", async () => {
  const wrong = (always: boolean): Give => (step, key) =>
    key === "contextId" && step.startsWith("1-answer-gpt") && (always || !step.endsWith("again")) ? "made-up" : undefined;
  const once = await convene(await open(), wrong(false));
  assert.match(steps(once.asked, "1-answer-gpt-again")[0].brief, /shared files were not read/);
  assert.deepEqual(once.result.absent, []);
  const twice = await convene(await open(), wrong(true));
  assert.deepEqual(twice.result.absent.map(({ seat }) => seat), ["gpt"]);
});

test("one reply pasted under every criticism is sent back", async () => {
  const { asked } = await convene(await open(), (step, key) => {
    if (step.startsWith("2-rate") && key === "problems") return [1, 2].map((n) => ({ quote: "", problem: `Problem ${n}.`, serious: false }));
    return step === "3-improve-gpt" && key === "reply" ? "Fixed." : undefined;
  });
  assert.match(steps(asked, "3-improve-gpt-again")[0].brief, /the same reply/);
});

test("the user is told when the others would not rely on the best answer", async () => {
  const { result } = await convene(await open(), (_, key) =>
    key === "right" ? 3 : key === "problems" ? [{ quote: "", problem: "Unverified claim.", serious: true }] : undefined,
  );
  assert.equal(result.winner, "claude");
  assert.match(page(result), /(GPT-6\.3 Astra and Gemini Neon|Gemini Neon and GPT-6\.3 Astra) would not rely on this answer/);
  assert.match(text(result), /found wrong by/);
});

test("nothing an answer contains can run or load on the page", async () => {
  const { result } = await convene(await open(), (_, key) =>
    key === "answer" ? 'Pay <script>alert(1)</script> [here](javascript:alert(1)) ![x](https://spy.example/p.png) [docs](https://example.com/a) $49' : undefined,
  );
  const html = page(result);
  assert.doesNotMatch(html, /<script|javascript:|<img/);
  assert.match(html, /<a href="https:\/\/example\.com\/a"/);
});

test("a case without its own list is scored on the usual things", () => {
  assert.deepEqual(readCase("# A poem\n\nWrite one.").criteria.map(({ name }) => name), ["Right", "Useful", "Complete", "Clear"]);
  assert.throws(() => readCase("Write a poem."), /needs a title/);
});
