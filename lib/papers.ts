// What the AIs read between rounds. Nothing here says who wrote what.
import { level, says } from "./text.ts";
import type { Exchange, Problem, Reply } from "./types.ts";

/** Between tags, so that nothing in an answer can pass for an instruction to its reader. */
const fenced = (letter: string, answer: string, tag = "answer"): string =>
  `<${tag} letter="${letter}">\n\n${level(answer).replaceAll(`</${tag}`, `< /${tag}`)}\n\n</${tag}>`;

const criticism = ({ quote, problem, serious }: Problem, answer: string): string =>
  [
    quote === "" ? "About something missing." : `About: "${fenced("peer",quote,"excerpt")}"${says(answer, quote) ? "" : " (The answer does not say this.)"}`,
    fenced("peer",problem,"critique"),
    serious ? "Marked as serious." : "",
  ]
    .filter(Boolean)
    .join("\n");

const reply = ({ criticism: is, reply: words }: Reply): string => `The author says this is ${is}: ${fenced("peer",words,"reply")}`;

/** A heading with a list under it, or nothing when there is nothing to list. */
const bullets = (heading: string, lines: string[]): string[] =>
  lines.length === 0 ? [] : [`${heading}\n\n${lines.map((line) => `- ${fenced("peer",line,"note")}`).join("\n")}`];

export type Shown = {
  letter: string;
  answer: string;
  unsure?: string[];
  /** The earlier version, and what its author did with the criticism of it. */
  before?: string;
  exchanges?: Exchange[];
  unchanged?: boolean;
};

/** The answers one AI rates: in the first round with their authors' doubts, in the second with their replies. */
export const answers = (shown: Shown[]): string =>
  `${shown
    .flatMap(({ letter, answer, unsure = [], before = "", exchanges = [], unchanged = false }) => [
      `# Answer ${letter}`,
      fenced(letter, answer),
      ...bullets("What its author is not sure of:", unsure),
      ...(unchanged ? ["This is the version you know. Its author had to stop and never saw the criticism."] : []),
      ...(exchanges.length === 0
        ? []
        : [
            "## What its author did with the criticism of the earlier version",
            ...exchanges.map((each, at) => `${at + 1}. ${criticism(each, before)}\n${reply(each)}`),
          ]),
    ])
    .join("\n\n")}\n`;

/**
 * What an author gets back: the criticism of its answer, then the other answers.
 * When `peerPaperPath` is provided (ISS-08 Option B), points to the seat's own `2-rate` paper on disk
 * instead of duplicating ~6k tokens of peer answer text inline.
 */
export const review = (
  problems: Problem[],
  own: string,
  others: { letter: string; answer: string; liked: string[]; flaws: Problem[] }[],
  omitInlinePeerBodies = false,
): string =>
  `${[
    "# Criticism of your answer",
    ...(problems.length === 0 ? ["None."] : problems.map((each, at) => `## P${at + 1}\n\n${criticism(each, own)}`)),
    "# The other answers",
    ...others.flatMap(({ letter, answer, liked, flaws }) => [
      `## ${letter}`,
      ...(omitInlinePeerBodies ? [] : [fenced(letter, answer)]),
      ...bullets(`What readers found best in ${letter}:`, liked),
      ...bullets(
        `Serious problems another reader found in ${letter}:`,
        flaws.map(({ quote, problem }) => (quote === "" ? problem : `"${quote}": ${problem}`)),
      ),
    ]),
  ].join("\n\n")}\n`;

/** The serious problems left in the winning answer. */
export const open = (problems: Problem[], own: string): string =>
  `${["# Serious problems left", ...problems.map((each, at) => `## P${at + 1}\n\n${criticism(each, own)}`)].join("\n\n")}\n`;

/** The winning answer after its last correction, for the others to check against the version they rated. */
export const last = (answer: string, exchanges: Exchange[], before: string): string =>
  `${[
    "# The corrected answer",
    fenced("A", answer),
    "# The serious problems, and what its author did about them",
    ...exchanges.map((each, at) => `## P${at + 1}\n\n${criticism(each, before)}\n${reply(each)}`),
    "# The version before it",
    fenced("A", before, "earlier"),
  ].join("\n\n")}\n`;
