/** The same order every time for the same seed, and no order anyone could read anything into. */
export const shuffle = <A>(items: readonly A[], seed: string): A[] => {
  let state = 2166136261;
  for (const character of seed) state = Math.imul(state ^ character.charCodeAt(0), 16777619);
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const shuffled = [...items];
  for (let at = shuffled.length - 1; at > 0; at--) {
    const other = Math.floor(random() * (at + 1));
    [shuffled[at], shuffled[other]] = [shuffled[other], shuffled[at]];
  }
  return shuffled;
};

/** Only what carries meaning: words, numbers with their signs, and comparisons. */
const squeeze = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^[ \t]*>+/gm, "")
    .replace(/(?<![\p{L}\p{N}])[-−+](?=\p{Sc}?\d)/gu, (sign) => (sign === "+" ? "plus" : "minus"))
    .replace(/[^\p{L}\p{M}\p{N}%<>=≤≥≠]+/gu, "");

/** Whether an answer really says what it is quoted as saying, give or take layout and "...". */
export const says = (answer: string, quote: string): boolean => {
  const whole = squeeze(answer);
  const pieces = quote.split(/\[?(?:\.{3,}|…)\]?/).map(squeeze).filter(Boolean);
  let from = 0;
  return (
    pieces.length > 0 &&
    pieces.every((piece) => {
      const at = whole.indexOf(piece, from);
      from = at + piece.length;
      return at >= 0;
    })
  );
};

/**
 * The same words in the same plain layout for every answer. AIs rate a nicely formatted answer above
 * a plain one that says the same, so the formatting goes before they see it. Code stays as it is.
 */
export const level = (markdown: string): string => {
  const code: string[] = [];
  return markdown
    .replace(/^```[\s\S]*?^```[^\n]*$|`[^`\n]+`/gm, (found) => `\uE000${code.push(found) - 1}\uE001`)
    .replace(/(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)[ \t]?/gu, "")
    .replace(/^#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm, "$1")
    .replace(/^([ \t]*)[*+•][ \t]+/gm, "$1- ")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(?<![\w*])([*_])(?=\S)([^*_\n]*?\S)\1(?![\w*])/g, "$2")
    .replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .replace(/\uE000(\d+)\uE001/g, (_, at) => code[Number(at)]);
};
