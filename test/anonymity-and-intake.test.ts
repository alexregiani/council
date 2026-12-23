import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildDossier } from "../lib/intake.ts";
import { parseRoleSpec, resolveRoles } from "../lib/presets.ts";
import { createCliTools, loadOrCreateState } from "../lib/runner.ts";
import type { Run, Seat } from "../lib/types.ts";

test("preset roles shuffle per private roleSeed while explicit --role specs preserve seat order", () => {
  const seats: Seat[] = [
    { id: "gpt", name: "GPT", instance: "codex", model: "gpt", options: {} },
    { id: "claude", name: "Claude", instance: "claude", model: "claude", options: {} },
    { id: "gemini", name: "Gemini", instance: "antigravity", model: "gemini", options: {} },
  ];

  // Different seeds yield different permutations across a small sample of seeds
  const permutations = new Set(
    ["s1", "s2", "s3", "s4", "s5", "s6"].map((seed) => {
      const r = resolveRoles(seats, { preset: "lawyers", force: true, roleSeed: seed })!;
      return seats.map((s) => r[s.id].title).join("|");
    }),
  );
  assert.ok(permutations.size >= 2);

  // Same seed reproduces the exact same assignment on resume
  assert.deepEqual(
    resolveRoles(seats, { preset: "lawyers", force: true, roleSeed: "fixed-seed" }),
    resolveRoles(seats, { preset: "lawyers", force: true, roleSeed: "fixed-seed" }),
  );

  // Explicit custom roles preserve user order even when roleSeed is set
  const custom = [parseRoleSpec("Role One::Lens 1::Mandate 1", 0), parseRoleSpec("Role Two::Lens 2::Mandate 2", 1)];
  const assigned = resolveRoles(seats.slice(0, 2), { customRoles: custom, roleSeed: "any-seed" })!;
  assert.equal(assigned.gpt.title, "Role One");
  assert.equal(assigned.claude.title, "Role Two");
});

test("createCliTools writes opaque paper filenames without seat.id strings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "council-opaque-"));
  writeFileSync(join(dir, "case.md"), "# Opaque Papers\n\nTest.\n");
  const { contextId } = await buildDossier(dir, join(dir, "dossier"));
  const seats: Seat[] = [
    { id: "gpt", name: "GPT", instance: "codex", model: "gpt", options: {} },
    { id: "claude", name: "Claude", instance: "claude", model: "claude", options: {} },
  ];
  const state = loadOrCreateState(dir, seats);
  const run: Run = {
    id: "opaque/1",
    title: "Opaque Papers",
    root: dir,
    dir,
    contextId,
    seats,
    criteria: [{ id: "right", name: "Right", meaning: "" }],
    web: false,
  };
  const tools = createCliTools({ root: dir, run, state, note: () => {} });
  const p = tools.paper("2-rate-for-gpt", "hello");
  assert.doesNotMatch(p, /gpt/i);
  assert.match(p, /2-rate-slot-1\.md$/);
  rmSync(dir, { recursive: true, force: true });
});

test("buildDossier warns loudly when hidden dot-paths exist in sources/ (ignoring .DS_Store)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "council-hidden-warn-"));
  writeFileSync(join(dir, "case.md"), "# Hidden Test\n\nCheck warnings.\n");
  mkdirSync(join(dir, "sources", ".agents"), { recursive: true });
  writeFileSync(join(dir, "sources", ".agents", "SKILL.md"), "hidden skill");
  writeFileSync(join(dir, "sources", ".DS_Store"), "mac");
  writeFileSync(join(dir, "sources", "visible.md"), "visible");

  const { warnings } = await buildDossier(dir, join(dir, "dossier"));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /\.agents/);
  assert.doesNotMatch(warnings[0], /\.DS_Store/);
  assert.match(readFileSync(join(dir, "dossier", "INDEX.md"), "utf8"), /files\/visible\.md/);
  rmSync(dir, { recursive: true, force: true });
});
