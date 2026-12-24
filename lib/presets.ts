// Orthogonal adversarial role presets + explicit AI-to-role pinning and assignments.
import { shuffle } from "./text.ts";
import type { RoleSpec, Seat } from "./types.ts";

export type Preset = {
  id: string;
  name: string;
  domain: string;
  verificationHint: string;
  defaultDeliverable: string;
  arbiterMandate: string;
  roles: RoleSpec[];
};

export const PRESETS: Record<string, Preset> = {
  lawyers: {
    id: "lawyers",
    name: "Adversarial Contract Revision & Legal Risk Tribunal",
    domain: "Contract Law, Commercial Negotiation & Risk Allocation",
    verificationHint:
      "Cross-check every defined term (capitalization), section cross-reference, survival clause, cap carve-out interaction, and termination trigger across the entire agreement.",
    defaultDeliverable:
      "Clause-by-clause redline table (Clause | Risk | Exact Replacement Language | Fallback Position) followed by clean revised contract language.",
    arbiterMandate:
      "Synthesize commercially executable redlines that close catastrophic legal loopholes while separating objective legal traps from commercial risk-appetite trade-offs.",
    roles: [
      {
        key: "liability",
        title: "Liability, Indemnification & Risk-Allocation Hawk",
        lens: "Limitation of liability caps, super-caps, uncapped carve-out interactions, consequential damages waivers, indemnification scope/procedures, insurance, and termination liability.",
        falsificationMandate:
          "Expose backdoor uncapped exposure (e.g., confidentiality/IP indemnity carve-outs overriding the general cap), one-sided indemnity triggers, and asymmetric termination traps.",
      },
      {
        key: "commercial",
        title: "Commercial Mechanics, SLA & IP Protection Counsel",
        lens: "Deliverable/acceptance definitions, payment & renewal mechanics, SLA credits as sole remedy, IP ownership, background IP vs. derivative works leakage, and data rights.",
        falsificationMandate:
          "Hunt scope-creep obligations, ambiguous 'best/reasonable efforts' standards, inadvertent assignment of core/background IP, and unilateral pricing or SLA traps.",
      },
      {
        key: "litigator",
        title: "Hostile Opposing-Counsel Litigator (Red-Team)",
        lens: "Adversarial litigation exploitability, undefined or circular terms, cross-clause contradictions, survival omissions, notice/cure traps, governing law, and venue.",
        falsificationMandate:
          "Read the contract as hostile opposing litigation counsel two years from now: show exact textual loopholes you would exploit to extract damages or void protections.",
      },
    ],
  },

  accountants: {
    id: "accountants",
    name: "Forensic Accounting, GAAP/IFRS & CFO Audit Panel",
    domain: "Forensic Accounting, Financial Reporting & Quantitative Audit",
    verificationHint:
      "Never rely on mental arithmetic. Run short Node or Python scripts to verify every total, cross-foot, margin percentage, formula, balance-sheet tie-out, and cash bridge.",
    defaultDeliverable:
      "Reconciled financial summary table, Audit Adjustment Journal Entries (Account | Debit | Credit | Amount | Standard), variance root-cause log, and restated metrics bridge.",
    arbiterMandate:
      "Enforce dollar-exact mathematical reconciliation and GAAP/IFRS compliance, separating provable numerical/accounting errors from management estimation judgment.",
    roles: [
      {
        key: "forensic",
        title: "Forensic & Mathematical Reconciliation Auditor",
        lens: "Footing/cross-footing, P&L <-> Balance Sheet <-> Cash Flow tie-outs, sub-ledger to GL reconciliation, spreadsheet formula integrity, duplicate/omitted rows, and cut-off anomalies.",
        falsificationMandate:
          "Recompute every sum, subtotal, delta, formula, and bridge deterministically; expose plug figures, broken reconciliations, sign inversions, or balance-sheet drift.",
      },
      {
        key: "gaap",
        title: "Technical GAAP/IFRS & Tax Compliance Specialist",
        lens: "Revenue recognition (ASC 606 / IFRS 15), CapEx vs. OpEx capitalization, accrual completeness, bad-debt/warranty reserves, deferred revenue, and tax provisions.",
        falsificationMandate:
          "Challenge premature revenue recognition, improperly capitalized maintenance OpEx, missing period-end accruals (commissions, bonuses, reserves), and aggressive policies.",
      },
      {
        key: "cfo",
        title: "Skeptical CFO & Cash-Quality Stress-Tester",
        lens: "Non-GAAP 'Adjusted EBITDA' add-back legitimacy, free cash flow conversion, working-capital quality (AR aging / DSO / AP stretching), unit economics, and runway/covenant sensitivity.",
        falsificationMandate:
          "Strip away cosmetic non-GAAP add-backs (recurring operating costs disguised as 'one-time'), expose margin illusions, and stress-test cash runway and covenants.",
      },
    ],
  },

  implementation: {
    id: "implementation",
    name: "Software Architecture & Implementation Tribunal",
    domain: "Software Engineering & Systems Design",
    verificationHint:
      "Inspect referenced code and specs directly, verify API/data invariants, and run quick scripts if needed to test edge cases, concurrency assumptions, or complexity bounds.",
    defaultDeliverable:
      "Architecture Decision Record (ADR), concrete implementation specification / unified code diff, failure-mode mitigations, and rejected alternatives.",
    arbiterMandate:
      "Adjudicate engineering trade-offs strictly on correctness under failure, operational simplicity, security, and verifiable bounds—never on buzzwords.",
    roles: [
      {
        key: "systems",
        title: "Systems & Correctness Architect",
        lens: "Data invariants, concurrency/race conditions, idempotency, state-machine completeness, partial-failure recovery, and distributed consistency.",
        falsificationMandate:
          "Hunt state corruption bugs, non-atomic transitions, retry storms, lost updates, ordering assumptions, and boundary conditions that break under crash recovery.",
      },
      {
        key: "simplicity",
        title: "Pragmatic Simplicity & Maintainability Lead",
        lens: "Minimal blast radius, cognitive load, API ergonomics, migration cost, debuggability, and eliminating speculative abstraction.",
        falsificationMandate:
          "Attack over-engineering, premature distributed complexity, leaky abstractions, hidden operational tax, and fragile coupling; prove where a simpler design works.",
      },
      {
        key: "security",
        title: "Adversarial Security & Scale Red-Teamer",
        lens: "Threat modeling, authn/authz boundaries, injection/deserialization hazards, memory/latency bottlenecks, lock contention, and observability.",
        falsificationMandate:
          "Approach the design as both a hostile attacker and a 100x traffic spike: expose exploitable trust assumptions, unbounded queues, hot-row locks, and silent failures.",
      },
    ],
  },

  strategy: {
    id: "strategy",
    name: "Executive Strategy, Product & Investment Red-Team",
    domain: "Strategic Decision-Making, Product Specs & Risk Analysis",
    verificationHint:
      "Ground every critique in stated constraints, unit-economics math, competitive incentives, and concrete second-order consequences.",
    defaultDeliverable:
      "Executive Decision Memo, revised strategy/plan, quantified risk-mitigation matrix, kill criteria, and escalated trade-offs.",
    arbiterMandate:
      "Synthesize an actionable, falsifiable decision framework preserving upside while installing hard guardrails against fatal blind spots.",
    roles: [
      {
        key: "mechanism",
        title: "First-Principles Value & Mechanism Architect",
        lens: "Core value proposition, incentive alignment, structural moat, execution sequencing, and compounding leverage.",
        falsificationMandate:
          "Test whether the proposed mechanism solves the root bottleneck; challenge cargo-cult initiatives, muddled priorities, and weak causal links.",
      },
      {
        key: "economics",
        title: "Empirical Unit-Economics & Constraint Skeptic",
        lens: "Resource constraints, switching friction, CAC/LTV & payback realism, operational bottlenecks, and timeline feasibility.",
        falsificationMandate:
          "Expose optimistic assumptions, hidden distribution or adoption taxes, unbudgeted dependencies, and unit-economics fragility.",
      },
      {
        key: "premortem",
        title: "Pre-Mortem Failure & Second-Order Adversary",
        lens: "Competitor/counterparty retaliation, regulatory or reputational tail risks, perverse incentives, and single points of catastrophic failure.",
        falsificationMandate:
          "Assume the initiative failed catastrophically 12 months from now: reconstruct the exact chain of second-order failures or gaming behaviors that killed it.",
      },
    ],
  },

  "self-improve": {
    id: "self-improve",
    name: "Recursive Self-Improvement & SOTA Protocol Evolution Tribunal",
    domain: "Multi-Agent Deliberation Systems, Protocol Research & Software Architecture",
    verificationHint:
      "Inspect Council's frozen source files line-by-line (lib/, bin/, test/, seats.json, SKILL.md) and search current multi-agent debate research when web search is enabled. Cite exact files, functions, and research links.",
    defaultDeliverable:
      "Prioritized Evolution Blueprint: (1) P0 Bugs, Anonymity Leaks & Failure Modes to Fix Now, (2) High-ROI Cutting-Edge Workflow Upgrades Worth Adopting (with exact file-level specs & test plans), (3) Hyped Ideas Explicitly Rejected for Bloat/Cost, and (4) Human Strategic Trade-Offs.",
    arbiterMandate:
      "Only adopt upgrades with clear accuracy, reliability, or cost/latency ROI over Council's current design. Ruthlessly reject academic bloat that adds rounds or tokens without proven quality gains.",
    roles: [
      {
        key: "research",
        title: "SOTA Multi-Agent Research & Protocol Scout",
        lens: "Cutting-edge multi-LLM deliberation protocols, consensus & calibration math, anti-sycophancy techniques, adaptive stopping / triage, and cross-provider orchestration advances.",
        falsificationMandate:
          "Compare Council's exact mechanisms against current frontier research and real-world patterns: pinpoint concrete protocol blind spots where newer techniques measurably beat what Council does today.",
      },
      {
        key: "systems",
        title: "Reliability, Security & Edge-Case Systems Auditor",
        lens: "Anonymity/position-bias leaks, prompt-injection surfaces, resume/checkpoint corruption, schema deadlocks, failover race conditions, file-extraction edge cases, and test coverage gaps.",
        falsificationMandate:
          "Try to break Council's implementation in lib/ and bin/: expose exact lines where resume fails, quotes/anchors break, sycophancy slips through, or a misbehaving provider corrupts a run.",
      },
      {
        key: "antibloat",
        title: "Simplicity, Token-ROI & Anti-Bloat Skeptic",
        lens: "Token cost, wall-clock latency, prompt clarity, cognitive load, and ruthless deletion of ceremonial complexity that doesn't move output quality.",
        falsificationMandate:
          "Attack over-engineered proposals and existing waste inside Council itself: prove where fewer rounds, sharper schemas, early convergence stopping, or simpler prompts beat heavier machinery.",
      },
    ],
  },

  custom: {
    id: "custom",
    name: "Universal Custom Domain Adversarial Panel",
    domain: "Flexible Multi-Perspective Adversarial Deliberation",
    verificationHint:
      "Ground every claim in exact citations/quotes from the dossier and run deterministic scripts whenever numbers, formulas, or code are involved.",
    defaultDeliverable:
      "Comprehensive revised deliverable, issue-by-issue adjudication table, consensus recommendations, and escalated human decisions.",
    arbiterMandate:
      "Evaluate arguments strictly on factual grounding, falsification rigor, and logical coherence—penalizing sycophancy and rhetoric.",
    roles: [
      {
        key: "accuracy",
        title: "Structural Accuracy & Completeness Specialist",
        lens: "Internal consistency, factual/logical precision, edge-case coverage, and verification against ground-truth constraints.",
        falsificationMandate:
          "Identify contradictions, omissions, unsupported leaps, calculation errors, and edge cases violating core constraints.",
      },
      {
        key: "execution",
        title: "Pragmatic Execution & Trade-Off Critic",
        lens: "Real-world feasibility, simplicity, operational friction, cost/benefit balance, and clarity of the final deliverable.",
        falsificationMandate:
          "Challenge impractical complexity, ambiguous instructions, hidden costs, and brittle assumptions.",
      },
      {
        key: "redteam",
        title: "Adversarial Red-Team & Devil's Advocate",
        lens: "Worst-case exploitation, hostile counterparty or failure scenarios, second-order side effects, and hidden systemic risks.",
        falsificationMandate:
          "Actively try to break, exploit, or disprove every key assumption and proposed remedy.",
      },
    ],
  },
};

const EXTRA_ROLES: RoleSpec[] = [
  {
    key: "quantitative",
    title: "Quantitative & Empirical Verification Auditor",
    lens: "Measurable thresholds, quantitative invariants, sensitivity bounds, and verifiable metrics.",
    falsificationMandate: "Challenge unquantified claims and sensitivity blind spots.",
  },
  {
    key: "compliance",
    title: "Regulatory, Compliance & Governance Watchdog",
    lens: "External standards, auditability, statutory compliance, and long-term liability.",
    falsificationMandate: "Expose compliance gaps, audit-trail weaknesses, and lock-in hazards.",
  },
];

/** Parse `"Title::Lens::FalsificationMandate"` or `"Title: Lens | Mandate"` strings into a RoleSpec. */
export const parseRoleSpec = (raw: string, index: number): RoleSpec => {
  const byDoubleColon = raw.split("::").map((s) => s.trim()).filter(Boolean);
  if (byDoubleColon.length >= 2) {
    return {
      title: byDoubleColon[0],
      lens: byDoubleColon[1],
      falsificationMandate: byDoubleColon[2] ?? "Stress-test peer claims and refuse unverified consensus.",
    };
  }
  const colonAt = raw.indexOf(":");
  if (colonAt > 0) {
    const title = raw.slice(0, colonAt).trim();
    const rest = raw.slice(colonAt + 1).trim();
    const [lens, mandate] = rest.split("|").map((s) => s.trim());
    return {
      title,
      lens: lens || "Independent domain scrutiny and verification.",
      falsificationMandate: mandate || "Falsify ungrounded assumptions, hidden flaws, and weak remedies.",
    };
  }
  return {
    title: raw.trim() || `Specialist ${index + 1}`,
    lens: "Independent domain scrutiny and verification.",
    falsificationMandate: "Falsify ungrounded assumptions, hidden flaws, and weak remedies.",
  };
};

/** Parse repeatable `--assign seatId=roleKeyOrSpec` or `- seatId: roleKeyOrSpec` strings. */
export const parseAssignments = (entries: string[]): Record<string, string> => {
  const map: Record<string, string> = {};
  for (const raw of entries) {
    const eq = raw.indexOf("=");
    const colon = raw.indexOf(":");
    const sep = eq > 0 && (colon < 0 || eq < colon) ? eq : colon;
    if (sep <= 0) {
      throw new Error(`Invalid role assignment "${raw}". Use "<seatId>=<roleKey|1..N|Title::Lens::Mandate>".`);
    }
    const seatId = raw.slice(0, sep).trim();
    const spec = raw.slice(sep + 1).trim();
    if (!seatId || !spec) {
      throw new Error(`Invalid role assignment "${raw}". Both seat id and role must be non-empty.`);
    }
    map[seatId] = spec;
  }
  return map;
};

/** Match a role selector (`"forensic"`, `"1"`, `"Litigator"`, or `"Custom::Lens::Mandate"`) against a preset pool. */
export const matchRoleSelector = (selector: string, pool: RoleSpec[], fallbackIndex = 0): RoleSpec => {
  const trimmed = selector.trim();
  if (trimmed.includes("::") || trimmed.includes("|")) {
    return parseRoleSpec(trimmed, fallbackIndex);
  }
  const lower = trimmed.toLowerCase();
  // 1. Exact key match (across target pool, then all presets)
  const byKey =
    pool.find((r) => r.key?.toLowerCase() === lower) ??
    Object.values(PRESETS)
      .flatMap((p) => p.roles)
      .find((r) => r.key?.toLowerCase() === lower);
  if (byKey) return byKey;

  // 2. 1-based numeric index into pool ("1", "2", "3")
  if (/^\d+$/.test(trimmed)) {
    const idx = Number(trimmed) - 1;
    if (idx >= 0 && idx < pool.length) return pool[idx];
  }

  // 3. Substring match on role title
  const byTitle = pool.find((r) => r.title.toLowerCase().includes(lower));
  if (byTitle) return byTitle;

  // 4. Treat as custom role specification
  return parseRoleSpec(trimmed, fallbackIndex);
};

/**
 * Resolve role assignments per seat id.
 * Supports:
 *  - Explicit `--assign <seatId>=<role>` / `## Assignments` in `case.md`
 *  - Per-seat `"role"` field in `seats.json`
 *  - `--pin-roles` (maps preset roles deterministically in `seats.json` order 1..N)
 *  - Explicit `--role` list (maps in `seats.json` order 1..N)
 *  - Default seeded `roleSeed` permutation when using a preset without explicit pinning
 */
export const resolveRoles = (
  seats: Seat[],
  {
    preset,
    customRoles = [],
    assignments = {},
    pinRoles = false,
    force = false,
    roleSeed,
  }: {
    preset?: string;
    customRoles?: RoleSpec[];
    assignments?: Record<string, string>;
    pinRoles?: boolean;
    force?: boolean;
    roleSeed?: string;
  } = {},
): Record<string, RoleSpec> | undefined => {
  const hasSeatRoles = seats.some((s) => s.role !== undefined);
  const hasAssignments = Object.keys(assignments).length > 0;
  if (!force && !preset && customRoles.length === 0 && !hasAssignments && !hasSeatRoles && !pinRoles) {
    return undefined;
  }

  const base = PRESETS[preset ?? "custom"] ?? PRESETS.custom;
  const pool =
    customRoles.length > 0 ? [...customRoles, ...base.roles, ...EXTRA_ROLES] : [...base.roles, ...EXTRA_ROLES];

  const seatIds = new Set(seats.map((s) => s.id));
  for (const assignedSeat of Object.keys(assignments)) {
    if (!seatIds.has(assignedSeat)) {
      throw new Error(
        `Unknown seat "${assignedSeat}" in role assignment. Active seats: ${seats.map((s) => s.id).join(", ")}.`,
      );
    }
  }

  const explicit: Record<string, RoleSpec> = {};
  for (const [idx, seat] of seats.entries()) {
    if (assignments[seat.id]) {
      explicit[seat.id] = matchRoleSelector(assignments[seat.id], pool, idx);
    } else if (seat.role !== undefined) {
      explicit[seat.id] =
        typeof seat.role === "string" ? matchRoleSelector(seat.role, pool, idx) : seat.role;
    }
  }

  // Remaining unassigned seats draw unused roles from `pool` (pinned in order or shuffled via `roleSeed`)
  const usedTitles = new Set(Object.values(explicit).map((r) => r.title));
  const remainingSeats = seats.filter((s) => !(s.id in explicit));
  const availablePool = pool.filter((r) => !usedTitles.has(r.title));
  const fallbackPool = availablePool.length >= remainingSeats.length ? availablePool : [...availablePool, ...pool];
  const slice = remainingSeats.map((_, idx) => fallbackPool[idx % fallbackPool.length]);

  const shouldPinOrder = pinRoles || customRoles.length > 0 || hasAssignments || hasSeatRoles || !roleSeed;
  const orderedSlice = shouldPinOrder ? slice : shuffle(slice, roleSeed!);

  const result: Record<string, RoleSpec> = { ...explicit };
  for (const [idx, seat] of remainingSeats.entries()) {
    result[seat.id] = orderedSlice[idx];
  }
  return result;
};
