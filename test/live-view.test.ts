import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  assessNext,
  benchmarkCoverage,
  reservations,
  reviewerCoverage,
  reviewStatus,
  runHeadroom,
  type Report,
} from "../lib/live-status.ts";
import type { RawStepRecord } from "../lib/telemetry.ts";
import type { Result, Dispatch, Run, RunnerState, Seat, TribunalResult } from "../lib/types.ts";
import { parseQuota, renderLive, selectLiveRun } from "../lib/live-view.ts";

const checkedAt = Date.parse("2026-12-27T15:00:00Z");
const fixture = {
  cached: true,
  accounts: [
    {
      id: "private-account",
      driver: "codex",
      email: "private@example.invalid",
      plan: "Pro",
      limits: {
        checkedAt: new Date(checkedAt).toISOString(),
        windows: [
          {
            label: "5-hour",
            remainingPercent: 81.5,
            resetsAt: "2026-12-27T19:00:00Z",
          },
          { label: "Weekly", remainingPercent: 24 },
          { label: "Unknown", remainingPercent: null },
          { label: "Out of range", remainingPercent: 110 },
        ],
      },
    },
  ],
  notices: [],
};

test("cached quota windows retain precision, exclude account identity and label expired windows", () => {
  const quota = parseQuota(fixture);
  assert.deepEqual(
    quota.accounts[0].windows.map((w) => w.percent),
    [81.5, 24],
  );
  assert.doesNotMatch(JSON.stringify(quota), /private@example|private-account/);
  const base = {
    title: "Example\x1b[31m",
    trial: "2026-12-27-110000",
    state: "Running",
    started: checkedAt,
    contextTokens: 4130,
    activity: [],
    quota,
  };
  const fresh = renderLive({ ...base, time: checkedAt + 78000 }, 78, 28);
  assert.match(fresh, /81.5% left/);
  assert.match(fresh, /checked 1m 18s ago/);
  assert.match(fresh, /context tokens estimated/);
  assert.doesNotMatch(fresh, /\x1b/);
  const expired = renderLive({ ...base, time: checkedAt + 5 * 3600000 }, 78, 28);
  assert.doesNotMatch(expired, /81.5% left/);
  assert.match(expired, /awaiting refresh/);
  const narrow = renderLive({ ...base, time: checkedAt + 78000 }, 39, 28);
  assert.ok(narrow.split("\n").every((line) => Array.from(line).length <= 38));
});

test("watch reads a saved run and reports unknown quotas on an older T3 CLI without starting a thread", (t) => {
  const workspace = mkdtempSync(join(tmpdir(), "council-watch-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const dir = join(workspace, "cases", "sample", "runs", "2026-12-27-110000");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run.json"), '{"title":"Offline fixture"}');
  writeFileSync(
    join(dir, "trial.json"),
    JSON.stringify([{ at: new Date(checkedAt).toISOString(), state: "completed" }]),
  );
  const mock = join(workspace, "mock-t3");
  writeFileSync(mock, '#!/bin/sh\n[ "$1" = --help ] || exit 7\nprintf "  thread  Manage threads\\n"\n', {
    mode: 0o755,
  });
  assert.equal(selectLiveRun(workspace, "sample"), dir);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    T3CODE_CLI_PATH: mock,
    HOME: workspace,
  };
  delete env.COUNCIL_GATEWAY;
  const out = spawnSync(process.execPath, [join(import.meta.dirname, "../bin/council.ts"), "watch", dir, "--once"], {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, "");
  assert.match(out.stderr, /Offline fixture/);
  assert.match(out.stderr, /Completed/);
  assert.match(out.stderr, /This T3 CLI has no usage command.*Usage → Limits/);
  assert.doesNotMatch(out.stderr, /\x1b|% left/);
});

const seat: Seat = {
  id: "reviewer",
  name: "Reviewer",
  instance: "openai-test",
  model: "test-model",
  options: {},
};
const base = {
  title: "Synthetic fixture",
  trial: "2026-12-27-110000",
  started: checkedAt,
  time: checkedAt + 5000,
  contextTokens: null,
  activity: [],
};

function budget() {
  return {
    policy: {
      runId: "fixture",
      created: checkedAt,
      deadline: checkedAt + 10000,
      wall: 10,
      maxTurns: 5,
      gateway: "local-gateway",
      maxCostMicroUsd: 10000,
      maxTokens: 1000,
      turnMicroUsd: 2500,
      turnTokens: 250,
    },
    turns: 0,
    measured: 0,
    providerRequests: null,
    tokens: null,
    costMicroUsd: null,
    rows: [],
  } satisfies Report;
}

test("short dashboards show the blocker and deadline ahead of consumption detail", () => {
  const report = budget();
  const view = renderLive(
    {
      ...base,
      state: "Paused",
      report,
      pause: {
        kind: "rate",
        state: "scheduled",
        used: 1,
        nextAt: checkedAt + 6000,
        seat: seat.id,
      },
    },
    100,
    7,
  );
  assert.match(view, /Retry scheduled · reviewer · provider rate limit · 1\/3 retries used/);
  assert.match(view, /Deadline .*5s left/);
  assert.match(view, /Next retry/);
  assert.doesNotMatch(view, /RUN USAGE/);

  const review = reviewStatus({ winner: seat.id, disputed: [], absent: [] } as unknown as Result, undefined, 0, {
    risk: "high",
    responsibility: "low",
  });
  const completed = renderLive({ ...base, state: "Completed", report, review }, 100, 7);
  assert.match(completed, /Completed/);
  assert.match(completed, /Human sign-off required · Panel recommendation/);
});

test("only live dispatches count as in flight and both reservation buckets reduce headroom", () => {
  const report: Report = {
    ...budget(),
    turns: 2,
    rows: ["open", "previous"].map((id) => ({
      id,
      step: "1-answer-reviewer",
      runId: "fixture",
      contender: "controller",
      seatId: seat.id,
      instance: seat.instance,
      model: seat.model,
      promptSha256: "",
      optionsSha256: "",
      started: checkedAt,
      tokenCap: 100,
      costCap: 1000,
      receipt: null,
      status: "unresolved",
    })),
  };
  const activity: Dispatch[] = [
    {
      id: "open",
      step: "1-answer-reviewer",
      seatId: seat.id,
      providerInstance: seat.instance,
      requestedModel: seat.model,
      operation: "start",
      reason: "initial",
      invocation: 1,
      startedAtMs: checkedAt,
      endedAtMs: null,
      outcome: "pending",
      promptChars: 100,
      promptBytes: 100,
      providerRequests: null,
      billedTokens: null,
      cost: null,
    },
  ];
  const reserve = reservations(report, activity, true);
  assert.deepEqual(reserve.pending, { count: 1, tokens: 100, cost: 1000 });
  assert.deepEqual(reserve.unresolved, { count: 1, tokens: 100, cost: 1000 });
  assert.deepEqual(runHeadroom(report, reserve), {
    turns: 3,
    tokens: 800,
    cost: 8000,
  });
  assert.equal(reservations(report, activity, false).unresolved.count, 2);
  const next = { step: "2-review-reviewer", seat };
  assert.match(assessNext(next, base.time, report, reserve), /reconcile outstanding reservations/);
  assert.match(assessNext(next, report.policy.deadline, report, reserve), /deadline passed/);
  assert.match(
    assessNext(next, base.time, undefined, reservations(undefined, [], true)),
    /Provider capacity unavailable/,
  );
});

test("benchmark coverage counts the actual arms, primary and reversed filings, and outside judges", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "council-live-coverage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "steps"));
  writeFileSync(
    join(dir, "experiment.json"),
    JSON.stringify({
      displayPlan: {
        arms: ["solo", "independent"],
        judges: ["judge-a", "judge-b", "reversed-a", "reversed-b"],
        outside: ["judge-b"],
      },
      drafts: { solo: "hash", "unplanned-arm": "hash" },
    }),
  );
  for (const step of ["judge-b", "reversed-a", "judge-unplanned"])
    writeFileSync(join(dir, "steps", step + ".json"), "{}");
  assert.deepEqual(benchmarkCoverage(dir), {
    armsDone: 1,
    armsPlanned: 2,
    judgesDone: 2,
    judgesPlanned: 4,
    outsideDone: 1,
    outsidePlanned: 1,
  });
});

test("T3 account labels only appear on seats with an explicit unambiguous instance link", () => {
  const quotaSources = [
    {
      checkedAt: new Date(checkedAt).toISOString(),
      accounts: [
        {
          label: "Connected plan",
          providerInstanceId: seat.instance,
          windows: [{ remainingPercent: 25 }],
        },
      ],
    },
  ];
  const render = (quota: ReturnType<typeof parseQuota>) =>
    renderLive(
      {
        ...base,
        state: "Running",
        quota,
        seats: [{ seat }],
      },
      120,
      40,
    );
  assert.doesNotMatch(render(parseQuota(fixture)), /T3 billing unverified · OpenAI/);
  assert.match(render(parseQuota({ ...fixture, quotaSources })), /T3 billing unverified · Connected plan/);
  assert.doesNotMatch(
    render(parseQuota({ quotaSources: [...quotaSources, ...quotaSources] })),
    /T3 billing unverified · Connected plan/,
  );
});

test("reviewer coverage counts a successful replacement and still flags an incomplete review", () => {
  const run: Run = {
    id: "fixture",
    mode: "tribunal",
    title: "Fixture",
    root: "",
    dir: "",
    contextId: "fixture",
    seats: [seat, { ...seat, id: "second" }],
    criteria: [],
    web: false,
  };
  const result = {
    mode: "tribunal" as const,
    verification: { status: "panel_approved", reviewers: 2, approvals: 2 },
    absent: [{ seat: seat.id, reason: "Provider quota" }],
    replaced: [{ originalSeat: seat.id, replacementSeat: "backup", reason: "Provider quota" }],
  } as TribunalResult;
  const state: RunnerState = {
    aliasSeed: "fixture",
    roleSeed: "fixture",
    triedBackups: ["backup"],
    slots: [
      { originalSeatId: seat.id, activeSeatId: "backup" },
      { originalSeatId: "second", activeSeatId: "second" },
    ],
  };
  const filing = (id: string, status: RawStepRecord["status"] = "ok"): RawStepRecord => ({
    step: "1-discover-" + id,
    seatId: id,
    seatName: id,
    providerInstance: seat.instance,
    model: seat.model,
    startedAtMs: checkedAt,
    endedAtMs: checkedAt + 100,
    attempts: 1,
    validationRetries: 0,
    status,
    promptChars: 0,
    referencedFilesChars: 0,
    effectiveInputChars: 0,
    outputChars: 0,
  });
  const complete = [filing(seat.id, "failed"), filing("backup"), filing("second")];
  const expected = {
    completed: 2,
    planned: 2,
    required: 2,
    missing: [],
    replacements: [{ originalSeat: seat.id, replacementSeat: "backup" }],
  };
  assert.deepEqual(reviewerCoverage(run, complete, result, state), expected);
  assert.deepEqual(reviewerCoverage(run, complete, result), expected);
  assert.deepEqual(reviewStatus(result, undefined, expected.missing.length), {
    text: "Panel verified · 2/2 approvals · advisory",
    warning: false,
  });

  const failedBackup = reviewerCoverage(run, [filing("backup", "failed"), filing("second")], result, state);
  assert.deepEqual(failedBackup.missing, [seat.id]);
  assert.deepEqual(failedBackup.replacements, []);

  const laterFailure = {
    ...result,
    absent: [...result.absent, { seat: "backup", reason: "Verification unavailable" }],
  };
  const incomplete = reviewerCoverage(run, complete, laterFailure, state);
  assert.equal(incomplete.completed, 1);
  assert.deepEqual(incomplete.missing, [seat.id]);
  assert.match(reviewStatus(laterFailure, undefined, incomplete.missing.length)!.text, /1 missing reviewer slot/);
  assert.match(renderLive({ ...base, state: "Completed", coverage: expected }), /Backups  backup for reviewer/);
});
