#!/usr/bin/env node
// Stands in for T3 Code's command line. It keeps what it was asked in $FAKE_T3/calls.ndjson.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contextIdIn, fill } from "./stand-in.ts";

const home = process.env.FAKE_T3!;
const [domain, verb, ...rest] = process.argv.slice(2);
const target = verb === "list" || domain === "project" ? "" : rest.shift()!;
const flag = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);

if (domain === "project" && verb === "add") {
  const projectPath = rest.at(-1) ?? target;
  const addedPath = join(home, "added-projects.json");
  const prev: string[] = existsSync(addedPath) ? JSON.parse(readFileSync(addedPath, "utf8")) : [];
  if (!prev.includes(projectPath)) prev.push(projectPath);
  writeFileSync(addedPath, JSON.stringify(prev));
  console.log(`Added project fake-sandbox (${flag("--title") ?? "Sandbox"}) at ${projectPath}.`);
  process.exit(0);
}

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
const project = verb === "start" ? target : flag("--project");
appendFileSync(join(home, "calls.ndjson"), `${JSON.stringify({ verb, model, message, ...(project ? { project } : {}) })}\n`);

// Like the real one, it explains itself on stdout when it is called wrong.
if (verb === "list") {
  const requestedProject = flag("--project");
  if (requestedProject === undefined) {
    console.log("USAGE\n  t3 thread list\n\nERROR\n  Which project?");
  } else if (
    existsSync(join(home, "require-project-add")) &&
    requestedProject !== home &&
    !(existsSync(join(home, "added-projects.json")) &&
      (JSON.parse(readFileSync(join(home, "added-projects.json"), "utf8")) as string[]).includes(requestedProject))
  ) {
    console.log(`ERROR\n  Unknown project: ${requestedProject}`);
    process.exitCode = 1;
  } else {
    console.log("[]");
  }
} else {
  if (existsSync(join(home, "run-verify"))) {
    const probeMatch = /node "([^"\n]*verify-[a-f0-9]{12}\.mjs)"/.exec(message);
    if (probeMatch && existsSync(probeMatch[1])) {
      spawnSync(process.execPath, [probeMatch[1], "100 + 10 === 110"], { encoding: "utf8" });
    }
  }
  const schema = JSON.parse(readFileSync(flag("--output-schema")!, "utf8"));
  const turn = { threadId: `thread-of-${model.replace("thread-of-", "")}`, runId: "run", reply: "", error: null as string | null };
  // While there is a file called "down", every turn it matches fails the way it does when a provider goes down.
  const reverseFailure = existsSync(join(home, "reverse-down")) && schema.properties?.ranking &&
    readFileSync(join(home, "calls.ndjson"), "utf8").split("\n").filter(line => line.includes("blind-entries-")).length > 1;
  const down = reverseFailure || (existsSync(join(home, "down")) && new RegExp(readFileSync(join(home, "down"), "utf8")).test(`${model} ${JSON.stringify(schema)}`));
  if (down) {
    const error = existsSync(join(home, "failure-message")) ? readFileSync(join(home, "failure-message"), "utf8") : "The provider is down.";
    console.log(JSON.stringify({ ...turn, status: "failed", error }));
    process.exitCode = 1;
  } else {
    const badContext =
      existsSync(join(home, "bad-context")) &&
      new RegExp(readFileSync(join(home, "bad-context"), "utf8")).test(`${model} ${JSON.stringify(schema)}`);
    const output = fill(schema, (key, path) => {
      if (existsSync(join(home, "bad-repair"))) {
        if (key === "deliverableMarkdown") return "Total 120.\n|Account|Debit|Credit|\n|---|---|---|\n|A|120||\n|B||110|";
        if (key === "verdict") return "needs_repair";
        if (key === "regressions") return [{ anchor: "total", defect: "Debit should be 110.", fix: "Reduce by 10.", fatal: true }];
        if (key === "action") return "fixed";
        if (key === "explanation") return "I replaced 120 with 110.";
      }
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
    if (process.env.FAKE_ANSWER_MODE === "pass" && output && typeof output === "object" && "answer" in output)
      output.answer = "Verified redline: capped Section 4 and Section 9 data breach exposure at 2x fees and fixed Section 2 Purchase Order precedence.";
    console.log(JSON.stringify({ ...turn, status: "completed", output }));
  }
}
