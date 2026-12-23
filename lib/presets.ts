// Orthogonal adversarial role presets so panelists do not hunt the same obvious points.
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
        title: "Liability, Indemnification & Risk-Allocation Hawk",
        lens: "Limitation of liability caps, super-caps, uncapped carve-out interactions, consequential damages waivers, indemnification scope/procedures, insurance, and termination liability.",
        falsificationMandate:
          "Expose backdoor uncapped exposure (e.g., confidentiality/IP indemnity carve-outs overriding the general cap), one-sided indemnity triggers, and asymmetric termination traps.",
      },
      {
        title: "Commercial Mechanics, SLA & IP Protection Counsel",
        lens: "Deliverable/acceptance definitions, payment & renewal mechanics, SLA credits as sole remedy, IP ownership, background IP vs. derivative works leakage, and data rights.",
        falsificationMandate:
          "Hunt scope-creep obligations, ambiguous 'best/reasonable efforts' standards, inadvertent assignment of core/background IP, and unilateral pricing or SLA traps.",
      },
      {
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
        title: "Forensic & Mathematical Reconciliation Auditor",
        lens: "Footing/cross-footing, P&L <-> Balance Sheet <-> Cash Flow tie-outs, sub-ledger to GL reconciliation, spreadsheet formula integrity, duplicate/omitted rows, and cut-off anomalies.",
        falsificationMandate:
          "Recompute every sum, subtotal, delta, formula, and bridge deterministically; expose plug figures, broken reconciliations, sign inversions, or balance-sheet drift.",
      },
      {
        title: "Technical GAAP/IFRS & Tax Compliance Specialist",
        lens: "Revenue recognition (ASC 606 / IFRS 15), CapEx vs. OpEx capitalization, accrual completeness, bad-debt/warranty reserves, deferred revenue, and tax provisions.",
        falsificationMandate:
          "Challenge premature revenue recognition, improperly capitalized maintenance OpEx, missing period-end accruals (commissions, bonuses, reserves), and aggressive policies.",
      },
      {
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
      "Architecture Decision Record (ADR), concrete implementation specification / code changes, failure-mode mitigations, and rejected alternatives.",
    arbiterMandate:
      "Adjudicate engineering trade-offs strictly on correctness under failure, operational simplicity, security, and verifiable bounds—never on buzzwords.",
    roles: [
      {
        title: "Systems & Correctness Architect",
        lens: "Data invariants, concurrency/race conditions, idempotency, state-machine completeness, partial-failure recovery, and distributed consistency.",
        falsificationMandate:
          "Hunt state corruption bugs, non-atomic transitions, retry storms, lost updates, ordering assumptions, and boundary conditions that break under crash recovery.",
      },
      {
        title: "Pragmatic Simplicity & Maintainability Lead",
        lens: "Minimal blast radius, cognitive load, API ergonomics, migration cost, debuggability, and eliminating speculative abstraction.",
        falsificationMandate:
          "Attack over-engineering, premature distributed complexity, leaky abstractions, hidden operational tax, and fragile coupling; prove where a simpler design works.",
      },
      {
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
        title: "First-Principles Value & Mechanism Architect",
        lens: "Core value proposition, incentive alignment, structural moat, execution sequencing, and compounding leverage.",
        falsificationMandate:
          "Test whether the proposed mechanism solves the root bottleneck; challenge cargo-cult initiatives, muddled priorities, and weak causal links.",
      },
      {
        title: "Empirical Unit-Economics & Constraint Skeptic",
        lens: "Resource constraints, switching friction, CAC/LTV & payback realism, operational bottlenecks, and timeline feasibility.",
        falsificationMandate:
          "Expose optimistic assumptions, hidden distribution or adoption taxes, unbudgeted dependencies, and unit-economics fragility.",
      },
      {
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
      "Inspect Council's frozen source files line-by-line (lib/, bin/, seats.json, SKILL.md) and search current multi-agent debate research when web search is enabled. Cite exact files, functions, and research links.",
    defaultDeliverable:
      "Prioritized Evolution Blueprint: (1) P0 Bugs, Anonymity Leaks & Failure Modes to Fix Now, (2) High-ROI Cutting-Edge Workflow Upgrades Worth Adopting (with exact file-level specs & test plans), (3) Hyped Ideas Explicitly Rejected for Bloat/Cost, and (4) Human Strategic Trade-Offs.",
    arbiterMandate:
      "Only adopt upgrades with clear accuracy, reliability, or cost/latency ROI over Council's current design. Ruthlessly reject academic bloat that adds rounds or tokens without proven quality gains.",
    roles: [
      {
        title: "SOTA Multi-Agent Research & Protocol Scout",
        lens: "Cutting-edge multi-LLM deliberation protocols, consensus & calibration math, anti-sycophancy techniques, adaptive stopping / triage, and cross-provider orchestration advances.",
        falsificationMandate:
          "Compare Council's exact mechanisms against current frontier research and real-world patterns: pinpoint concrete protocol blind spots where newer techniques measurably beat what Council does today.",
      },
      {
        title: "Reliability, Security & Edge-Case Systems Auditor",
        lens: "Anonymity/position-bias leaks, prompt-injection surfaces, resume/checkpoint corruption, schema deadlocks, failover race conditions, file-extraction edge cases, and test coverage gaps.",
        falsificationMandate:
          "Try to break Council's implementation in lib/ and bin/: expose exact lines where resume fails, quotes/anchors break, sycophancy slips through, or a misbehaving provider corrupts a run.",
      },
      {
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
        title: "Structural Accuracy & Completeness Specialist",
        lens: "Internal consistency, factual/logical precision, edge-case coverage, and verification against ground-truth constraints.",
        falsificationMandate:
          "Identify contradictions, omissions, unsupported leaps, calculation errors, and edge cases violating core constraints.",
      },
      {
        title: "Pragmatic Execution & Trade-Off Critic",
        lens: "Real-world feasibility, simplicity, operational friction, cost/benefit balance, and clarity of the final deliverable.",
        falsificationMandate:
          "Challenge impractical complexity, ambiguous instructions, hidden costs, and brittle assumptions.",
      },
      {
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
    title: "Quantitative & Empirical Verification Auditor",
    lens: "Measurable thresholds, quantitative invariants, sensitivity bounds, and verifiable metrics.",
    falsificationMandate: "Challenge unquantified claims and sensitivity blind spots.",
  },
  {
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

/**
 * Resolve role assignments per seat id.
 * When using preset roles with a private `roleSeed`, shuffles roles across seats so `seats.json` index
 * does not deterministically map to a fixed specialist role; preserves user order for explicit `--role` specs.
 */
export const resolveRoles = (
  seats: Seat[],
  {
    preset,
    customRoles = [],
    force = false,
    roleSeed,
  }: { preset?: string; customRoles?: RoleSpec[]; force?: boolean; roleSeed?: string } = {},
): Record<string, RoleSpec> | undefined => {
  if (!force && !preset && customRoles.length === 0) return undefined;
  const base = PRESETS[preset ?? "custom"] ?? PRESETS.custom;
  if (customRoles.length > 0) {
    const pool = [...customRoles, ...base.roles, ...EXTRA_ROLES];
    return Object.fromEntries(seats.map((seat, idx) => [seat.id, pool[idx % pool.length]]));
  }
  const pool = [...base.roles, ...EXTRA_ROLES];
  const slice = seats.map((_, idx) => pool[idx % pool.length]);
  const assigned = roleSeed ? shuffle(slice, roleSeed) : slice;
  return Object.fromEntries(seats.map((seat, idx) => [seat.id, assigned[idx]]));
};
