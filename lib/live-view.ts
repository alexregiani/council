import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify, stripVTControlCharacters } from "node:util";
import { usage } from "./control.ts";
import { MAX_RETRIES } from "./availability.ts";
import { denialMessage } from "./gateway-admission.ts";
import {
  archiveStatus,
  assessNext,
  benchmarkCoverage,
  effectiveReviewerId,
  profileFor,
  readJson as read,
  reservations,
  reviewerCoverage,
  reviewStatus,
  runHeadroom,
  type BenchCoverage,
  type Broker,
  type Coverage,
  type Pause,
  type Report,
  type Review,
  type SeatDetail,
} from "./live-status.ts";
import type { BenchmarkResult } from "./benchmark.ts";
import type { Decision } from "./routing.ts";
import { brokerCall, brokerMode, clientSettings } from "./gateway-client.ts";
import type { PersistedRawTelemetry, QueuedTurn } from "./telemetry.ts";
import type { AnyResult, Dispatch, Run, RunnerState, Seat } from "./types.ts";

type Account = {
  label: string;
  checkedAt: number | null;
  windows: Window[];
  instance?: string;
};
type Window = { label: string; percent: number; resetAt: number | null };
type Quota = { accounts: Account[]; note?: string };
type Activity = Dispatch & { arm?: string; priorAttempt?: boolean };
type Snapshot = {
  title: string;
  trial: string;
  state: string;
  time: number;
  started: number;
  routing?: string;
  activity: Activity[];
  contextTokens: number | null;
  report?: Report;
  receiptError?: boolean;
  quota?: Quota;
  broker?: Broker;
  accountError?: string;
  pause?: Pause;
  queued?: (QueuedTurn & { arm?: string })[];
  seats?: SeatDetail[];
  coverage?: Coverage;
  benchmark?: BenchCoverage;
  review?: Review;
  archive?: string;
  phase?: string;
  sourceWarnings?: number;
  note?: string;
  endedAt?: number;
  brokerError?: boolean;
};

const clean = (value: unknown) =>
  typeof value === "string"
    ? stripVTControlCharacters(value)
        .replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, " ")
        .trim()
    : "";
const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const time = (v: unknown) => {
  const parsed = typeof v === "string" ? Date.parse(v) : NaN;
  return number(parsed) ? parsed : null;
};
const item = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const drivers: Record<string, string> = {
  codex: "OpenAI / Codex",
  claude: "Anthropic / Claude",
  claudeAgent: "Anthropic / Claude",
  antigravity: "Google / Antigravity",
  cursor: "xAI / Grok Build",
  grok: "xAI / Grok Build",
};

export function parseQuota(input: unknown): Quota {
  const data = item(input);
  const accounts: Account[] = [];
  const add = (label: string, checkedAt: unknown, windows: unknown, instance?: string) => {
    const valid: Window[] = list(windows).flatMap((w) => {
      const row = item(w);
      const percent = row.remainingPercent;
      if (!number(percent) || percent < 0 || percent > 100) return [];
      return [
        {
          label: clean(row.label) || clean(row.kind) || "Allowance",
          percent,
          resetAt: time(row.resetsAt),
        },
      ];
    });
    if (valid.length)
      accounts.push({
        label,
        checkedAt: time(checkedAt),
        windows: valid,
        ...(instance ? { instance } : {}),
      });
  };
  // The upstream command deduplicates accounts. Keep multiple returned plans
  // separate and omit account emails and machine identifiers.
  const ids = new Map<string, number>();
  for (const account of list(data.accounts)) {
    const row = item(account),
      limits = item(row.limits);
    const driver = clean(row.driver) || "Provider";
    const suffix = (ids.get(driver) ?? 0) + 1;
    ids.set(driver, suffix);
    const provider = drivers[driver] ?? driver;
    add(
      [provider, clean(row.plan), suffix > 1 ? "Account " + suffix : ""].filter(Boolean).join(" · "),
      limits.checkedAt,
      limits.windows,
    );
  }
  for (const source of list(data.quotaSources)) {
    const hub = item(source);
    for (const account of list(hub.accounts)) {
      const row = item(account);
      add(
        clean(row.label) || "Connected quota source",
        hub.checkedAt,
        row.windows,
        typeof row.providerInstanceId === "string" ? row.providerInstanceId : undefined,
      );
    }
  }
  const notices = list(data.notices).length;
  return {
    accounts,
    note: notices ? `${notices} T3 reading(s) unavailable · see Usage → Limits` : undefined,
  };
}

function duration(ms: number) {
  const n = Math.max(0, Math.floor(ms / 1000));
  if (n >= 3600) return `${Math.floor(n / 3600)}h ${Math.floor(n / 60) % 60}m`;
  return n >= 60 ? `${Math.floor(n / 60)}m ${n % 60}s` : `${n}s`;
}

const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
const count = (v: number) => v.toLocaleString("en-US");
const money = (v: number) => "$" + (v / 1_000_000).toFixed(v < 10000 && v !== 0 ? 6 : 2);
const scope = (s: number, t: number) => (s > 0 && t > 0 ? Math.min(100, Math.round((s / t) * 1000) / 10) : 0);
const bar = (pct: number) => {
  const fill = Math.round(pct / 10);
  return "━".repeat(fill) + "─".repeat(10 - fill);
};
const fundingName: Record<string, string> = {
  "chatgpt-plan": "ChatGPT plan",
  "anthropic-plan-credits": "Claude API credits",
  "google-cloud-credits": "Gemini Cloud credits",
};

export function renderLive(s: Snapshot, width = 92, maxLines = 35, color = false) {
  const cols = Math.max(12, Math.min(width - 1, 120));
  const esc = (code: string, str: string) => (color ? "\x1b[" + code + "m" + str + "\x1b[0m" : str);
  const lines: string[] = [];
  const line = (str: string, colorCode = "") => {
    const chars = Array.from(clean(str));
    const cropped = chars.length > cols ? chars.slice(0, cols - 1).join("") + "…" : chars.join("");
    lines.push(colorCode ? esc(colorCode, cropped) : cropped);
  };
  const heading = (str: string) => {
    if (lines.length < maxLines - 1) {
      lines.push("");
      line(str, "1;36");
    }
  };
  const active = s.activity.filter((a) => a.endedAtMs === null && !a.priorAttempt && s.state === "Running");
  const ended = s.activity.filter((a) => a.endedAtMs !== null);
  const failed = ended.filter((a) => a.outcome !== "completed").length;
  line("COUNCIL  /  " + s.title, "1;36");
  line(
    `${s.state}  ·  ${duration((s.endedAt ?? s.time) - s.started)} elapsed  ·  ${active.length} active  ·  ${ended.length} finished${failed ? " / " + failed + " unsuccessful" : ""}`,
    s.state === "Running" || s.state === "Completed" ? "32" : "33",
  );
  const reserve = reservations(
    s.report,
    s.activity.filter((a) => !a.priorAttempt),
    s.state === "Running",
  );
  const next = s.queued?.[0];
  const pendingPause = s.pause && !["Running", "Completed"].includes(s.state);
  const receiptIssue = s.receiptError || reserve.unresolved.count > 0;
  const gateBlocked = s.broker?.status.blocked;
  if (receiptIssue || gateBlocked) {
    line("ACTION  Reconcile gateway records before retrying", "1;33");
    if (reserve.unresolved.count)
      line(
        `${reserve.unresolved.count} unresolved · ${money(reserve.unresolved.cost)} reserved. Check gateway audit.`,
        "33",
      );
  } else if (pendingPause) {
    const p = s.pause!;
    const where = p.seat ? " · " + p.seat : "";
    const used = p.used === undefined ? "" : ` · ${p.used}/${MAX_RETRIES} retries used`;
    const reason =
      {
        quota: "provider quota exhausted",
        rate: "provider rate limit",
        billing: "billing or credits blocked",
        context: "model context limit",
        offline: "T3 connection offline",
      }[p.kind ?? ""] ??
      p.kind ??
      "failure cause unavailable";
    const action =
      p.state === "exhausted"
        ? "Automatic recovery ended"
        : p.state === "cancelled"
          ? "Recovery cancelled"
          : p.nextAt
            ? "Retry scheduled"
            : "Operator review";
    line(`ACTION  ${action}${where} · ${reason}${used}`, "1;33");
  } else if (s.review?.warning) {
    line("ACTION  " + s.review.text, "1;33");
  } else if (next && s.state === "Running") {
    const assessment = assessNext(next, s.time, s.report, reserve, s.broker, s.brokerError);
    line(`NEXT  ${next.seat.id} · ${assessment}`, assessment.startsWith("Blocked") ? "1;33" : "36");
  } else if (s.phase && s.state === "Running") line("PHASE  " + s.phase, "36");
  else if (!active.length && s.state === "Running") line("Waiting for the next scheduled step", "2");

  const deadline = s.report?.policy.deadline;
  if (deadline)
    line(
      "Deadline " +
        date(deadline) +
        (["Running", "Paused"].includes(s.state)
          ? deadline <= s.time
            ? " · expired"
            : " · " + duration(deadline - s.time) + " left"
          : ""),
      deadline <= s.time ? "33" : "2",
    );

  if (pendingPause && s.pause?.nextAt) line("Next retry " + date(s.pause.nextAt), "33");
  if (!deadline && s.state === "Running") line("Deadline set when the first turn opens the run budget", "2");
  const accountHolds = Object.entries(s.broker?.status.providerPauses ?? {}).filter(
    ([, pause]) => pause.retryAt === undefined || pause.retryAt > s.time,
  );
  if (accountHolds.length) {
    const [id, pause] = accountHolds[0];
    line(
      `Gateway account paused  ${fundingName[id] ?? id}${pause.retryAt ? " · until " + date(pause.retryAt) : " · operator review"}` +
        (accountHolds.length > 1 ? ` · +${accountHolds.length - 1} more` : ""),
      "33",
    );
  }
  if (s.review && (!s.review.warning || receiptIssue || gateBlocked || pendingPause))
    line(s.review.text, s.review.warning ? "33" : "2");
  else if (!s.review && s.state === "Running") line("Result review pending", "2");
  if (s.archive) line(s.archive, /unverified|unreadable|failed/.test(s.archive) ? "33" : "2");
  if (s.sourceWarnings) line(`${s.sourceWarnings} input coverage warning(s)`, "33");
  if (s.coverage) {
    const c = s.coverage;
    line(
      `Reviewers ${c.completed}/${c.planned} · ${c.required} required` +
        (c.missing.length ? ` · ${s.review ? "Missing" : "Awaiting"} ${c.missing.join(", ")}` : ""),
    );
    if (c.replacements.length)
      line("Backups  " + c.replacements.map((r) => r.replacementSeat + " for " + r.originalSeat).join(", "), "2");
  }
  if (s.benchmark) {
    const b = s.benchmark;
    line(
      `Arms ${b.armsDone}/${b.armsPlanned} · Judge filings ${b.judgesDone}/${b.judgesPlanned}` +
        (b.outsideDone === undefined
          ? ""
          : ` · Outside judges ${b.outsideDone}${b.outsidePlanned === undefined ? "" : "/" + b.outsidePlanned}`),
    );
  }
  line(s.trial + (s.routing ? "  ·  " + s.routing : ""), "2");

  heading("RUN USAGE");
  const report = s.report;
  if (s.receiptError) line("Receipt verification unavailable. Check council usage for details.", "33");
  else {
    const receipts = report?.rows.flatMap((r) => (r.receipt ? [r.receipt] : [])) ?? [];
    if (receipts.length) {
      const sum = (get: (r: (typeof receipts)[number]) => number) => receipts.reduce((n, r) => n + get(r), 0);
      const reasoning = receipts.every((r) => r.reasoningTokens !== null)
        ? count(sum((r) => r.reasoningTokens ?? 0))
        : "unavailable";
      line(
        `${count(sum((r) => r.inputTokens))} in  ·  ${count(sum((r) => r.outputTokens))} out  ·  ${count(sum((r) => r.cachedInputTokens))} cached  ·  ${reasoning} reasoning`,
      );
      line(
        `Rate-card value ${money(sum((r) => r.costMicroUsd))}  ·  ${receipts.length}/${report!.turns} turns receipted  ·  ${sum((r) => r.requestIds.length)} provider requests confirmed`,
        "2",
      );
    } else if (report?.policy.gateway || s.broker) line("Waiting for the first verified receipt.", "2");
    else
      line(
        s.contextTokens === null
          ? "Provider token counts unavailable for this run."
          : `~${count(s.contextTokens)} context tokens estimated from finished steps · provider counts unavailable`,
        "2",
      );
    if (report) {
      const left = runHeadroom(report, reserve);
      line(
        `Run headroom  ${left.turns}/${report.policy.maxTurns} turns` +
          (left.tokens === null ? "" : `  ·  ${count(left.tokens)} tokens`) +
          (left.cost === null ? "" : `  ·  ${money(left.cost)} rate-card`),
      );
      if (reserve.pending.count)
        line(
          `In flight  ${reserve.pending.count} reserved · ${count(reserve.pending.tokens)} tokens · ${money(reserve.pending.cost)} cap`,
          "2",
        );
      if (reserve.unresolved.count)
        line(
          `Unresolved  ${reserve.unresolved.count} reserved · ${count(reserve.unresolved.tokens)} tokens · ${money(reserve.unresolved.cost)} cap`,
          "33",
        );
      if (report.policy.gateway) line("Actual cash charges unavailable in Council receipts.", "2");
    }
  }
  if (active.length || ended.length || s.note) {
    heading("ACTIVITY");
    if (s.note) line(s.note, "2");
    const latest = active.length ? active.slice(-4) : ended.slice(-3).reverse();
    for (const a of latest) {
      const age = duration((a.endedAtMs ?? s.time) - a.startedAtMs);
      const state = a.endedAtMs === null ? "RUNNING" : a.outcome === "completed" ? "DONE" : "FAILED";
      line(
        `${state.padEnd(8)} ${a.seatId}  ${a.requestedModel}  ·  ${a.arm ? a.arm + " / " : ""}${a.step}  ·  ${age}`,
        state === "FAILED" ? "33" : state === "RUNNING" ? "36" : "2",
      );
    }
  }
  if (s.broker || s.brokerError) heading("GATEWAY ALLOWANCES  /  local reservations");
  if (s.broker) {
    const { status, terms, at } = s.broker;
    const percentage = scope(terms.maxTokens - status.totals.tokens, terms.maxTokens);
    line(
      `${bar(percentage)}  ${percentage}% tokens left  ·  ${money(Math.max(0, terms.maxCostMicroUsd - status.totals.cost))} rate-card headroom`,
    );
    for (const [id, account] of Object.entries(status.funding ?? {})) {
      const pct = scope(account.remaining, account.maxCostMicroUsd);
      line(`${bar(pct)}  ${pct}%  ${fundingName[id] ?? id} · ${money(account.remaining)} of local allowance`);
    }
    for (const [id, pause] of Object.entries(status.providerPauses ?? {}))
      line(
        `${fundingName[id] ?? id} paused${pause.retryAt ? " until " + date(pause.retryAt) : " · review provider account"}`,
        "33",
      );
    line(
      `${status.blocked ? "Reconciliation hold" : "Ledger #" + status.sequence}  ·  snapshot ${duration(s.time - at)} ago`,
      status.blocked ? "33" : "2",
    );
  }
  if (s.brokerError) line("Latest gateway snapshot unavailable.", "33");
  if (s.quota || s.accountError) {
    heading("T3 SUBSCRIPTIONS  /  provider-reported cache");
    for (const a of s.quota?.accounts ?? []) {
      for (const w of a.windows) {
        const resetPassed = w.resetAt !== null && w.resetAt <= s.time;
        const age = a.checkedAt === null ? "check time unknown" : `checked ${duration(s.time - a.checkedAt)} ago`;
        const value = resetPassed ? "awaiting refresh" : `${bar(w.percent)}  ${w.percent}% left`;
        line(
          `${value}  ${a.label}${a.instance ? " / " + a.instance : ""} · ${w.label}`,
          resetPassed || w.percent < 15 ? "33" : "",
        );
        line(`${age}${w.resetAt && !resetPassed ? " · resets " + date(w.resetAt) : ""}`, "2");
      }
    }
    if (!s.quota?.accounts.length) line(s.accountError || "No cached quotas · see T3 Usage → Limits", "2");
    else if (s.accountError) line(s.accountError, "33");
    if (s.quota?.note) line(s.quota.note, "2");
  }
  if (s.seats?.length && lines.length + 4 <= maxLines) {
    heading("SEATS  /  assigned and observed");
    for (const member of s.seats) {
      const { seat, tier, arm } = member;
      const receipt = report?.rows.findLast(
        (r) =>
          r.seatId === seat.id &&
          r.instance === seat.instance &&
          (!arm || r.contender === arm) &&
          r.model === seat.model &&
          r.receipt &&
          !r.receipt.admissionDenied,
      )?.receipt;
      const profile = profileFor(s.broker, seat);
      const funding = receipt?.funding ?? profile?.funding;
      const route = funding
        ? (fundingName[funding] ?? funding)
        : profile || receipt?.billingBasis === "metered"
          ? "API"
          : receipt?.billingBasis === "subscription"
            ? "Subscription"
            : "T3 billing unverified";
      const scoped = s.quota?.accounts.filter((a) => a.instance === seat.instance) ?? [];
      const account = !profile && !receipt && scoped.length === 1 ? " · " + scoped[0].label : "";
      line(
        `${seat.id}${arm ? " / " + arm : ""} · ${member.role ?? "Reviewer"} · ${seat.model}${tier ? " / " + tier : ""}`,
      );
      const effort = seat.options.reasoningEffort ?? seat.options.effort ?? seat.options.thought_level;
      line(
        `${seat.instance} · ${route}${account}${effort ? " · " + effort + " effort" : ""}${receipt ? " · returned " + receipt.revision : ""}`,
        "2",
      );
    }
  }
  const rows = s.report?.rows.filter((r) => r.receipt) ?? [];
  if (rows.length && lines.length + 4 <= maxLines) {
    const models = new Map<string, { input: number; output: number; cost: number }>();
    for (const r of rows) {
      const receipt = r.receipt!;
      if (receipt.admissionDenied) continue;
      const key = r.instance + " / " + receipt.actualModel;
      const total = models.get(key) ?? { input: 0, output: 0, cost: 0 };
      total.input += receipt.inputTokens;
      total.output += receipt.outputTokens;
      total.cost += receipt.costMicroUsd;
      models.set(key, total);
    }
    if (models.size) {
      heading("PER MODEL  /  verified receipts");
      for (const [label, m] of models)
        line(`${label}  ·  ${count(m.input)} in / ${count(m.output)} out  ·  ${money(m.cost)} rate-card`);
    }
  }
  if (rows.length && lines.length + 4 <= maxLines) {
    heading("RECENT RECEIPTS  /  provider request IDs");
    for (const row of rows.slice(-3).reverse()) {
      const receipt = row.receipt!;
      line(
        `${row.seatId} · ${receipt.requestIds.length ? receipt.requestIds.join(", ") : "No upstream request"}` +
          ` · ${receipt.admissionDenied?.kind ?? row.status}`,
        "2",
      );
    }
  }
  if (lines.length > maxLines)
    return [...lines.slice(0, maxLines - 1), esc("2", "More detail in council watch --once.")].join("\n");
  return lines.join("\n");
}

type Markers = { state: string; at: string }[];
class SnapshotReader {
  private ledgerKey: string | undefined;
  private report: Report | undefined;
  private receiptError = false;

  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  read(now: number): Snapshot {
    const dir = this.dir;
    const run = read<Run>(join(dir, "run.json"));
    const trial = read<Markers>(join(dir, "trial.json"))?.at(-1);
    const pause = read<Pause & { reason?: string; at?: string }>(join(dir, "pause.json"));
    const benchResult = read<BenchmarkResult>(join(dir, "benchmark.json"));
    const result = read<AnyResult>(join(dir, "result.json"));
    const bench = read<{
      contenders?: { seats: Seat[]; arbiter?: Seat; decision?: Decision };
      judges?: Seat[];
      panels?: {
        mode: string;
        tier?: string;
        roster: { seats: Seat[]; arbiter?: Seat; decision?: Decision };
      }[];
    }>(join(dir, "routing.json"));
    const policy = run?.routing ?? bench?.contenders?.decision;
    const routing = policy
      ? [
          (policy.target ?? policy.policy) + " tier",
          policy.difficulty + " difficulty",
          policy.risk + " risk",
          policy.responsibility + " responsibility",
        ].join(" · ")
      : undefined;
    const contenders = join(dir, "contenders");
    const arms = existsSync(contenders)
      ? readdirSync(contenders, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
      : [];
    const files = [undefined, ...arms].map((arm) => ({
      arm,
      record: read<PersistedRawTelemetry>(join(arm ? join(contenders, arm) : dir, "steps", "telemetry-raw.json")),
    }));
    const attemptAt = trial?.state === "attempted" ? (time(trial.at) ?? 0) : 0;
    const activity = files.flatMap(({ arm, record }) =>
      (record?.dispatches ?? []).map((a) => ({
        ...a,
        arm,
        priorAttempt: a.startedAtMs < attemptAt,
      })),
    );
    const steps = files.flatMap(({ record }) => record?.steps ?? []);
    const queued = files.flatMap(({ arm, record }) =>
      (record?.queued ?? []).filter((q) => q.queuedAtMs >= attemptAt).map((q) => ({ ...q, arm })),
    );
    const seatDetails: SeatDetail[] = [];
    const addSeat = (seat: Seat, decision?: Decision, role?: string, arm?: string) => {
      const tier = decision?.choices?.find((c) => c.id === seat.id && c.model === seat.model)?.tier;
      if (
        !seatDetails.some(
          (d) =>
            d.seat.id === seat.id && d.seat.instance === seat.instance && d.seat.model === seat.model && d.arm === arm,
        )
      )
        seatDetails.push({ seat, tier, role, arm });
    };
    const savedState = read<RunnerState>(join(dir, "steps", "state.json"));
    for (const seat of run?.seats ?? bench?.contenders?.seats ?? []) {
      const assignedId = effectiveReviewerId(seat.id, result, savedState);
      const assignedSeat = run?.fallbacks?.find((candidate) => candidate.id === assignedId) ?? seat;
      addSeat(assignedSeat, policy, run?.roles?.[seat.id]?.title);
    }
    const arbiter =
      run?.fallbacks?.find((seat) => seat.id === savedState?.effectiveArbiterId) ??
      run?.arbiter ??
      bench?.contenders?.arbiter;
    if (arbiter) addSeat(arbiter, policy, "Arbiter");
    for (const judge of bench?.judges ?? []) addSeat(judge, undefined, "Judge");
    for (const panel of bench?.panels ?? []) {
      const id = panel.tier ?? (panel.mode === "tribunal" ? "adversarial-tribunal" : "classic-council");
      for (const s of panel.roster.seats) addSeat(s, panel.roster.decision, "Reviewer", id);
      if (panel.roster.arbiter) addSeat(panel.roster.arbiter, panel.roster.decision, "Arbiter", id);
    }
    for (const q of queued) addSeat(q.seat, policy, undefined, q.arm);
    // Use persisted dispatched metadata for benchmark arms after the queue advances.
    for (const a of activity) {
      if (
        !a.arm ||
        seatDetails.some((d) => d.arm === a.arm && d.seat.id === a.seatId && d.seat.model === a.requestedModel)
      )
        continue;
      const scheduled = bench?.contenders?.seats?.find(
        (candidate) =>
          candidate.id === a.seatId &&
          candidate.instance === a.providerInstance &&
          candidate.model === a.requestedModel,
      );
      if (scheduled) addSeat(scheduled, policy, undefined, a.arm);
    }
    const contextTokens = steps.length
      ? Math.ceil(steps.reduce((n, r) => n + r.effectiveInputChars + r.outputChars, 0) / 4)
      : null;
    const control = join(dir, "control");
    const stat = statSync(control, { throwIfNoEntry: false });
    if (stat) {
      const mtime = String(stat.mtimeMs);
      if (this.ledgerKey !== mtime || this.receiptError) {
        try {
          this.report = usage(dir);
          this.ledgerKey = mtime;
          this.receiptError = false;
        } catch {
          this.report = undefined;
          this.receiptError = true;
        }
      }
    }
    const started = Math.min(...files.map((f) => f.record?.runStartedAtMs ?? now), time(trial?.at) ?? now);
    const status = trial?.state ?? (existsSync(join(dir, "evidence.json")) ? "completed" : "planned");
    const stopped = ["completed", "paused", "failed", "cancelled", "expired", "excluded", "invalid"].includes(status);
    let running = false;
    if (!stopped) {
      try {
        const pid = Number(readFileSync(join(dir, ".resume.lock"), "utf8"));
        if (Number.isSafeInteger(pid) && pid > 0 && pid <= 2147483647) {
          process.kill(pid, 0);
          running = true;
        }
      } catch (error) {
        running = (error as NodeJS.ErrnoException).code === "EPERM";
      }
    }
    const state = running
      ? "Running"
      : status === "attempted"
        ? "Interrupted"
        : status[0].toUpperCase() + status.slice(1);
    const lastTurn = activity.reduce((end, a) => Math.max(end, a.endedAtMs ?? a.startedAtMs), started);
    const endedAt = stopped ? (time(trial?.at) ?? lastTurn) : status === "attempted" && !running ? lastTurn : undefined;
    const explicitSeat = /Gateway cannot admit seat ([a-zA-Z0-9._-]+)\./.exec(pause?.reason ?? "")?.[1];
    const pausedAt = time(pause?.at);
    const denied = this.report?.rows.findLast((r) => {
      const denial = r.receipt?.admissionDenied;
      return (
        denial &&
        pause &&
        pausedAt !== null &&
        typeof r.ended === "number" &&
        Math.abs(r.ended - pausedAt) <= 60000 &&
        pause.reason?.includes(denialMessage(denial))
      );
    });
    const coverage = run && Array.isArray(run.seats) ? reviewerCoverage(run, steps, result, savedState) : undefined;
    const phase = read<{ phase: string }>(join(dir, "dashboard-stage.json"))?.phase;

    return {
      title: clean(run?.title) || clean(benchResult?.title) || clean(result?.title) || basename(resolve(dir, "../..")),
      trial: basename(dir),
      state,
      time: now,
      started,
      endedAt,
      report: this.report,
      receiptError: this.receiptError,
      activity: activity.sort((a, b) => a.startedAtMs - b.startedAtMs),
      contextTokens,
      pause: pause
        ? {
            kind: clean(pause.kind),
            nextAt: pause.nextAt,
            used: pause.used,
            state: pause.state,
            seat: explicitSeat ?? denied?.seatId,
          }
        : undefined,
      routing,
      queued: running ? queued : [],
      seats: seatDetails,
      coverage,
      benchmark: benchmarkCoverage(dir, benchResult),
      review: reviewStatus(result, benchResult, coverage?.missing.length, policy),
      archive: archiveStatus(dir, this.report),
      phase,
      sourceWarnings: read<{ warnings: string[] }>(join(dir, "coverage.json"))?.warnings?.length,
    };
  }
}

const execute = promisify(execFile);
const stream = process.stderr;
export const terminalLive = () => stream.isTTY === true && process.env.TERM !== "dumb";

export class LiveView {
  private timer?: ReturnType<typeof setInterval>;
  private frame = "";
  private rows: string[] = [];
  private hasScreen = false;
  private pending = false;
  private enabled = true;
  private lastFetch = 0;
  private quota?: Quota;
  private broker?: Broker;
  private accountError?: string;
  private brokerError?: boolean;
  private note?: string;
  private t3UsageAvailable?: boolean;
  private readonly reader: SnapshotReader;
  private readonly stopSignal = new AbortController();

  private readonly interactive: boolean;

  constructor(dir: string, interactive = terminalLive()) {
    this.interactive = interactive;
    this.reader = new SnapshotReader(dir);
  }

  private async readAccounts() {
    const now = Date.now();
    if (this.pending || now - this.lastFetch < 20000) return false;
    this.pending = true;
    this.lastFetch = now;
    try {
      await Promise.allSettled([this.readQuota(), this.readBroker(now)]);
    } finally {
      this.pending = false;
    }
    return true;
  }

  private async readBroker(now: number) {
    if (!brokerMode()) return;
    try {
      const cfg = clientSettings(process.env.COUNCIL_GATEWAY!);
      const status = await brokerCall<Broker["status"]>(cfg, "check", {}, now + 4000);
      if (status.policyHash !== cfg.trust.policyHash) throw new Error("Policy changed");
      this.broker = { status, terms: cfg.terms, at: Date.now() };
      this.brokerError = false;
    } catch {
      this.brokerError = true;
    }
  }

  private async readQuota() {
    try {
      const t3 = process.env.T3CODE_CLI_PATH ?? join(homedir(), ".t3", "bin", "t3");
      const run = async (args: string[]) =>
        (
          await execute(t3, args, {
            timeout: 3500,
            maxBuffer: 256 * 1024,
            signal: this.stopSignal.signal,
          })
        ).stdout;
      this.t3UsageAvailable ??= /^\s+usage\s+\S/im.test(await run(["--help"]));
      if (!this.t3UsageAvailable) {
        this.accountError = "This T3 CLI has no usage command · open Usage → Limits";
        return;
      }
      this.quota = parseQuota(JSON.parse(await run(["usage", "limits"])));
      this.accountError = undefined;
    } catch {
      this.accountError = "T3 quota unavailable · open Usage → Limits";
    }
  }

  snapshot() {
    return {
      ...this.reader.read(Date.now()),
      note: this.note,
      quota: this.quota,
      broker: this.broker,
      accountError: this.accountError,
      brokerError: this.brokerError,
    };
  }

  private draw(final = false) {
    try {
      const s = this.snapshot();
      const cols = stream.columns || 92;
      const rows = Math.max(6, Math.min(stream.rows || 40, 60));
      if (this.interactive && !final) {
        const output = renderLive(s, cols, rows, process.env.NO_COLOR === undefined);
        const next = output.split("\n");
        let frame = "";
        for (let i = 0; i < Math.max(next.length, this.rows.length); i++) {
          if (next[i] !== this.rows[i]) frame += `\x1b[${i + 1};1H\x1b[2K${next[i] ?? ""}`;
        }
        if (frame) stream.write(frame);
        this.rows = next;
      } else {
        const signature = JSON.stringify([
          s.state,
          s.activity.length,
          s.activity.at(-1)?.outcome,
          s.activity.filter((a) => a.endedAtMs === null).length,
          s.note,
          s.phase,
          s.archive,
          s.review,
          s.pause,
          s.queued,
          s.coverage,
          s.benchmark,
          s.broker?.status.sequence,
          s.quota,
          s.accountError,
          s.brokerError,
        ]);
        if (final || this.frame !== signature)
          stream.write(renderLive(s, final ? Math.max(cols, 100) : cols, final ? 160 : 40) + "\n\n");
        this.frame = signature;
      }
    } catch {
      // A read may race a checkpoint write. Monitoring is observational.
    }
  }

  private readonly restore = () => {
    if (this.hasScreen) stream.write("\x1b[?25h\x1b[?1049l");
    this.hasScreen = false;
  };
  private readonly interrupt = () => {
    this.restore();
    process.kill(process.pid, "SIGINT");
  };

  start() {
    if (this.interactive) {
      stream.write("\x1b[?1049h\x1b[?25l\x1b[H\x1b[J");
      this.hasScreen = true;
      process.once("exit", this.restore);
      process.once("SIGINT", this.interrupt);
    }
    const tick = () => {
      this.draw();
      void this.readAccounts().then((updated) => {
        if (updated && this.enabled) this.draw();
      });
    };
    tick();
    this.timer = setInterval(tick, 1000);
    this.timer.unref();
    return this;
  }

  async once() {
    await this.readAccounts();
    this.draw(true);
  }

  log(message: string) {
    this.note = clean(message);
  }

  refresh() {
    this.draw();
  }

  summary() {
    this.draw(true);
  }

  close(showFinal = true) {
    if (!this.enabled) return;
    this.enabled = false;
    this.stopSignal.abort();
    if (this.timer) clearInterval(this.timer);
    this.restore();
    process.removeListener("exit", this.restore);
    process.removeListener("SIGINT", this.interrupt);
    if (showFinal && this.interactive) this.draw(true);
  }
}

export function selectLiveRun(root: string, target: string, stamp?: string) {
  const path = resolve(target);
  const hasRun = (dir: string) =>
    ["run.json", "routing.json", "trial.json"].some((name) => existsSync(join(dir, name)));
  if (hasRun(path)) {
    if (stamp) throw new Error("Pass either the run directory or the case with --run.");
    return path;
  }
  if (!/^[\w.-]+$/.test(target) || target === "." || target === "..")
    throw new Error("Use council watch <case-or-run-directory> [--run <stamp>].");
  const matches = ["runs", "benchmarks", "calibrations"]
    .flatMap((folder) => {
      const parent = join(root, "cases", target, folder);
      return existsSync(parent)
        ? readdirSync(parent, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && (!stamp || entry.name === stamp))
            .map((entry) => join(parent, entry.name))
            .filter(hasRun)
        : [];
    })
    .sort((a, b) => basename(b).localeCompare(basename(a)));
  if (!matches.length) throw new Error("No run or benchmark found for that case.");
  if (stamp && matches.length !== 1) throw new Error("That timestamp is ambiguous. Use the exact run directory.");
  return matches[0];
}

export async function watchLive(dir: string, once: boolean) {
  const view = new LiveView(dir, !once && terminalLive());
  const follow = () => ["Planned", "Running", "Paused"].includes(view.snapshot().state);
  if (once || !follow()) return view.once();
  view.start();
  try {
    while (follow()) await delay(1000);
  } finally {
    view.close();
  }
}
