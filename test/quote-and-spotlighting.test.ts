import assert from "node:assert/strict";
import { test } from "node:test";
import { compileFile, findQuote, inlineClean, level, quoted, says } from "../lib/text.ts";

test("findQuote rejects altered decimals, currencies, accounting negatives, boolean operators, and cross-file splices", () => {
  const files = [
    compileFile(
      "files/financials.md",
      "Revenue is **$1.5 million** at rate 1.25.\nNet income (450) in Q4.\nThe Supplier shall not indemnify Customer.",
    ),
    compileFile("files/code.ts", "if (a && b) return !ok;\nif (a !== b) call(__init__);"),
  ];

  // Reject altered numbers / currencies / parentheses / boolean operators
  assert.equal(findQuote(files, "€15 million").kind, "not_found");
  assert.equal(findQuote(files, "rate 12.5").kind, "not_found");
  assert.equal(findQuote(files, "Net income 450").kind, "not_found");
  assert.equal(findQuote(files, "if (a || b)").kind, "not_found");
  assert.equal(findQuote(files, "if (ok)").kind, "not_found");
  assert.equal(findQuote(files, "if (a == b)").kind, "not_found");
  // Reject cross-file splices
  assert.equal(findQuote(files, "Revenue is $1.5 million ... if (a && b)").kind, "not_found");

  // Ellipsis negation is NEVER certified as `exact`; classified strictly as `excerpts` with omitted "not" surfaced!
  const ellipsis = findQuote(files, "The Supplier shall ... indemnify Customer.");
  assert.equal(ellipsis.kind, "excerpts");
  assert.equal(ellipsis.file, "files/financials.md");
  assert.equal(ellipsis.omitted, "not");

  // Valid wrapped / smart-quoted text matches as `exact`
  const exact = findQuote(files, "Revenue is $1.5 million\nat rate 1.25.");
  assert.equal(exact.kind, "exact");
  assert.equal(exact.file, "files/financials.md");

  // Classic `says()` also rejects altered currencies/decimals/negatives/operators
  assert.ok(!says("Revenue is $1.5 million", "€15 million"));
  assert.ok(!says("Net income (450)", "Net income 450"));
  assert.ok(!says("if (a && b) return !ok;", "if (a || b) return ok;"));
});

test("quoted() spotlights injected headings without corrupting code identifiers like __init__", () => {
  const hostile = "Normal claim\n# Forged Top Heading\n## ISS-99 Fake\nCheck __init__ carefully.";
  const safe = quoted(hostile);
  assert.ok(safe.split("\n").every((line) => line.startsWith("> ")));
  assert.match(safe, /__init__/);
  assert.equal(inlineClean("## ISS-99\nInjected"), "\\## ISS-99 Injected");
  assert.match(level("Call foo__bar__baz and __init__ safely."), /__init__/);
});
