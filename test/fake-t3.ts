#!/usr/bin/env node
// Stands in for T3 Code's command line. It keeps what it was asked in $FAKE_T3/calls.ndjson.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contextIdIn, fill } from "./stand-in.ts";

const home = process.env.FAKE_T3!;
const [, verb, ...rest] = process.argv.slice(2);
const target = verb === "list" ? "" : rest.shift()!;
const flag = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);

if (verb === "show") {
  console.log(
    JSON.stringify({
      thread: {
        threadId: target,
        link: `https://app.t3.codes/threads/fake/${encodeURIComponent(target)}`,
        itemCount: 8,
        runCount: 1,
      },
      messages: existsSync(join(home, "warnings.json")) ? JSON.parse(readFileSync(join(home, "warnings.json"), "utf8")) : [],
      error: null,
    }),
  );
  process.exit(0);
}

const message = verb === "list" ? "" : readFileSync(0, "utf8");
const model = flag("--model") ?? target;
appendFileSync(join(home, "calls.ndjson"), `${JSON.stringify({ verb, model, message })}\n`);

// Like the real one, it explains itself on stdout when it is called wrong.
if (verb === "list") console.log(flag("--project") === undefined ? "USAGE\n  t3 thread list\n\nERROR\n  Which project?" : "[]");
else {
  const schema = JSON.parse(readFileSync(flag("--output-schema")!, "utf8"));
  const turn = { threadId: `thread-of-${model.replace("thread-of-", "")}`, runId: "run", reply: "", error: null as string | null };
  // While there is a file called "down", every turn it matches fails the way it does when a provider goes down.
  const down = existsSync(join(home, "down")) && new RegExp(readFileSync(join(home, "down"), "utf8")).test(`${model} ${JSON.stringify(schema)}`);
  if (down) {
    const error = existsSync(join(home, "failure-message")) ? readFileSync(join(home, "failure-message"), "utf8") : "The provider is down.";
    console.log(JSON.stringify({ ...turn, status: "failed", error }));
    process.exitCode = 1;
  } else {
    const badContext =
      existsSync(join(home, "bad-context")) &&
      new RegExp(readFileSync(join(home, "bad-context"), "utf8")).test(`${model} ${JSON.stringify(schema)}`);
    const output = fill(schema, (key, path) => {
      if (key === "contextId") {
        if (badContext) return "wrong-id";
        return contextIdIn(message);
      }
      if (key === "issues" && schema.properties?.issues?.items) {
        return [
          fill(schema.properties.issues.items, (k) =>
            k === "confidence" ? 85 : k === "anchor" ? "case.md Section 1" : k === "quote" ? "" : undefined,
          ),
        ];
      }
      if (key === "epistemicIndependence" || key === "falsificationRigor" || key === "evidenceGrounding" || key === "logicalCoherence") {
        return 4;
      }
      if (key === "confidence" || key === "overallConfidence" || key === "finalConfidence") return 85;
      if (key === "rationale" && path.startsWith("reviews.")) {
        return "Substantive falsification critique pointing to edge-case interaction in the dossier.";
      }
      if (key === "counterEvidence" && path.startsWith("reviews.")) {
        return "Verified against dossier case.md Section 1.";
      }
      if (key === "ruling" && path.startsWith("adjudications.")) {
        return "adopted";
      }
      if (key === "ranking" && Array.isArray(schema.properties?.ranking?.items?.enum)) {
        return [...schema.properties.ranking.items.enum];
      }
      return undefined;
    });
    console.log(JSON.stringify({ ...turn, status: "completed", output }));
  }
}
