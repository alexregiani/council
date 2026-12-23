// The real command, start to finish, with a stand-in for T3 Code's.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const project = dirname(import.meta.dirname);

/** A copy of the project with one case in it, so that a test never writes to the real cases. */
const setUp = () => {
  const root = mkdtempSync(join(tmpdir(), "council-"));
  for (const part of ["bin", "lib", "seats.json", "package.json"]) cpSync(join(project, part), join(root, part), { recursive: true });
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
  mkdirSync(join(root, "cases", "trip"), { recursive: true });
  writeFileSync(join(root, "cases", "trip", "case.md"), "# Trip\n\nWhere should the team go?\n");
  const env = { ...process.env, FAKE_T3: root, T3CODE_CLI_PATH: join(project, "test", "fake-t3.ts") };
  return {
    root,
    council: (...args: string[]) => spawnSync(process.execPath, [join(root, "bin", "council.ts"), ...args], { env, encoding: "utf8" }),
    calls: () =>
      readFileSync(join(root, "calls.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) as {
        verb: string;
        model: string;
        message: string;
      }[],
    run: () => join(root, "cases", "trip", "runs", readdirSync(join(root, "cases", "trip", "runs"))[0]),
  };
};

test("it runs until the result is there, and says what to do with it", () => {
  const { root, council, calls, run } = setUp();
  const { stdout, status } = council("start", "trip");
  assert.equal(status, 0);
  assert.match(stdout, /^"Trip" goes to GPT-6\.3 Astra, Claude Opus 5\.6, Gemini Neon\.\nThey score each other on: Right, Useful, Complete, Clear\./);
  assert.match(stdout, /The council has finished "Trip"\. .+\n\n1\. Show .+result\.html/);
  assert.equal(calls().filter(({ verb }) => verb === "start").length, 3);
  for (const file of ["result.html", "result.md", "result.json", "answer.md"]) assert.ok(existsSync(join(run(), file)), file);
  rmSync(root, { recursive: true, force: true });
});

test("a council that stopped says why, and carries on without asking anything twice", () => {
  const { root, council, calls, run } = setUp();
  const asked = (words: string) => calls().filter(({ message }) => message.includes(words)).length;
  writeFileSync(join(root, "down"), '"changes"');
  const { stderr, status } = council("start", "trip");
  assert.equal(status, 1);
  assert.match(stderr, /stopped without a result.+The provider is down\..+council\.ts resume trip/s);
  assert.equal(asked("Three AIs from different companies"), 3);

  rmSync(join(root, "down"));
  assert.match(council("resume", "trip").stdout, /The council has finished "Trip"/);
  assert.ok(existsSync(join(run(), "result.html")));
  assert.equal(asked("Three AIs from different companies"), 3);
  assert.equal(asked("All the answers are in"), 3);
  assert.match(council("resume", "trip").stderr, /has finished/);
  rmSync(root, { recursive: true, force: true });
});

test("an AI the others went on without does not come back halfway", () => {
  const { root, council, calls, run } = setUp();
  const toGpt = () => calls().filter(({ model }) => model.includes("gpt")).length;
  writeFileSync(join(root, "down"), 'gpt|"changes"');
  assert.equal(council("start", "trip").status, 1);
  const before = toGpt();
  rmSync(join(root, "down"));
  assert.equal(council("resume", "trip").status, 0);
  assert.equal(toGpt(), before);
  assert.deepEqual(JSON.parse(readFileSync(join(run(), "result.json"), "utf8")).absent, [{ seat: "gpt", reason: "The provider is down." }]);
  rmSync(root, { recursive: true, force: true });
});

test("a mistake gets one plain line and leaves nothing behind", () => {
  const { root, council } = setUp();
  assert.match(council("start").stderr, /^Usage:/);
  assert.match(council("start", "nowhere").stderr, /^Write .+case\.md first\. It holds the task\.\n$/);
  assert.match(council("resume", "trip").stderr, /No council has been started/);
  mkdirSync(join(root, "cases", "trip", "sources"));
  writeFileSync(join(root, "cases", "trip", "sources", "deck.key"), Buffer.from([0, 1, 2]));
  assert.match(council("start", "trip").stderr, /^deck\.key can't be read\. Save it as PDF or text and start again\.\n$/);
  assert.ok(!existsSync(join(root, "cases", "trip", "runs")));
  rmSync(root, { recursive: true, force: true });
});
