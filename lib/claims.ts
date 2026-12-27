import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { assertCoverage, sha256 } from "./intake.ts";
import type { ArtifactCheck } from "./types.ts";

type Input = { file: string; quote: string; value: string };
type Claim = { id: string; operation: "add" | "subtract" | "multiply" | "exact"; inputs: Input[]; expected: string };
const nonempty = (s: unknown): s is string => typeof s === "string" && !!s.trim() && !/[\n\r]/.test(s);
const integer = (v: string) => /^-?(?:0|[1-9][0-9]{0,79})$/.test(v);

// Keep the reference outside participant inputs. Use exact integer units, including
// minor currency units. A successful comparison applies only to the named claim.
export function loadClaims(dossier: string) {
  const path = process.env.COUNCIL_ASSERTIONS;
  if (!path) return undefined;
  const identity = assertCoverage(dossier);
  const raw = readFileSync(path, "utf8");
  const doc = JSON.parse(raw);
  if (
    doc.contentSha256 !== identity.contentSha256 ||
    !nonempty(doc.reviewer) ||
    doc.version !== 1 ||
    !Array.isArray(doc.claims) ||
    !doc.claims.length
  )
    throw new Error("Invalid assertion policy or dossier mismatch.");
  const ids = new Set<string>();
  const claims = (doc.claims as Claim[]).map((c) => {
    if (
      typeof c.id !== "string" ||
      !/^[A-Z][A-Z0-9_]{0,63}$/.test(c.id) ||
      ids.has(c.id) ||
      !nonempty(c.expected) ||
      !["add", "subtract", "multiply", "exact"].includes(c.operation) ||
      !Array.isArray(c.inputs) ||
      !c.inputs.length
    )
      throw new Error("Each assertion needs a unique ID, inputs, operation and expected result.");
    ids.add(c.id);
    const inputs = c.inputs.map((i) => {
      const file = join(dossier, i.file);
      if (
        isAbsolute(i.file) ||
        !existsSync(file) ||
        relative(realpathSync(dossier), realpathSync(file)).startsWith("..") ||
        !nonempty(i.quote) ||
        !nonempty(i.value) ||
        !readFileSync(file, "utf8").includes(i.quote) ||
        !i.quote.includes(i.value)
      )
        throw new Error("Missing source evidence for " + c.id);
      if (
        c.operation !== "exact" &&
        (!integer(i.value) ||
          !Array.from(i.quote.matchAll(/(?<![-\d.,])-?\d+(?![\d.,])/g), (m) => m[0]).includes(i.value))
      )
        throw new Error("Use exact normalized integer inputs for " + c.id);
      return { file: i.file, quote: i.quote, value: i.value };
    });
    const expected =
      c.operation === "exact"
        ? c.expected
        : inputs
            .map((i) => BigInt(i.value))
            .reduce((a, b) => (c.operation === "add" ? a + b : c.operation === "subtract" ? a - b : a * b))
            .toString();
    if (expected !== c.expected) throw new Error("Assertion key contradicts recomputation for " + c.id);
    return { id: c.id, operation: c.operation, inputs, expected };
  });
  return { digest: sha256(raw), reviewer: doc.reviewer as string, claims };
}

export function checkClaims(policy: ReturnType<typeof loadClaims>, answer: string) {
  if (!policy) return undefined;
  const results = policy.claims.map((c) => {
    const observed = answer
      .split(/\r?\n/)
      .map((line) => line.trim().match(/^([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/))
      .filter((m) => m?.[1] === c.id)
      .map((m) => m![2]);
    return { ...c, observed, passed: observed.length === 1 && observed[0] === c.expected };
  });
  const checks: ArtifactCheck[] = results.map((c) => ({
    kind: "claim",
    target: c.id,
    passed: c.passed,
    detail: c.passed ? "Named assertion matched." : "Missing, duplicate or incorrect assertion.",
  }));
  return { version: 1, policySha256: policy.digest, answerSha256: sha256(answer.trim()), results, checks };
}
