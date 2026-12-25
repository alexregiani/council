// Orthogonal adversarial role presets + explicit AI-to-role pinning and assignments.
import { shuffle } from "./text.ts";
import type { RoleSpec, Seat } from "./types.ts";

export type PresetGroup = "core" | "delivery" | "studio" | "meta";

export type Preset = {
  id: string;
  group: PresetGroup;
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
    group: "core",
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
    group: "core",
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
    group: "core",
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
    group: "core",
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

  discovery: {
    id: "discovery",
    group: "delivery",
    name: "Product Discovery, MVP Scope & Acceptance-Spec Tribunal",
    domain: "Product Discovery, MVP Scoping, UX State Completeness & Executable Build Specifications",
    verificationHint:
      "Trace every user role, screen transition, money/state mutation, and third-party integration end-to-end. Verify that every feature has an objective binary acceptance test and an explicit size/cost driver check.",
    defaultDeliverable:
      "Signed-Scope Discovery Package: Prioritized V1 Scope & Explicit Out-of-Scope List, Build-vs-Buy Decisions, Complete User Flows & Screen/State Matrix, Feature-by-Feature Binary Acceptance Tests, Pragmatic Stack & Data/Ledger Architecture, and Sized Milestone Plan.",
    arbiterMandate:
      "Produce a specification tight enough to quote at a fixed price and fixed date without ambiguity: cut speculative v1 bloat, enforce complete edge/error/empty UX states, and require database/server-enforced business invariants.",
    roles: [
      {
        key: "mvp",
        title: "Ruthless MVP Scope-Cutter & Build-vs-Buy Lead",
        lens: "Core founder hypothesis, distance-to-first-dollar prioritization, replacing custom screens with existing tools (off-the-shelf BI/admin, managed auth, messaging), and explicit Out-of-Scope fences.",
        falsificationMandate:
          "Attack v1 feature creep, vanity dashboards, premature multi-platform builds, and custom-building commodities; prove the smallest coherent product that validates the business.",
      },
      {
        key: "flows",
        title: "User-Flow, UX-State & Binary Acceptance-Test Designer",
        lens: "End-to-end journeys per actor, screen-state completeness (loading/skeleton, empty, validation, offline/retry, double-tap idempotency, revoked permissions, accessibility), and objective pass/fail acceptance criteria.",
        falsificationMandate:
          "Expose happy-path-only specs, dead-end recovery flows, missing admin/support escape hatches, and vague user stories ('fast', 'intuitive') that cannot be objectively tested at milestone sign-off.",
      },
      {
        key: "stack",
        title: "Pragmatic Stack, Ledger & Data-Boundary Architect",
        lens: "Modular-monolith boundaries, contract-first APIs, declarative schema & RLS, idempotent payment/wallet/webhook ledgers, managed vs. custom backend trade-offs, and hidden 2x-2.5x effort multipliers.",
        falsificationMandate:
          "Flag resume-driven microservices, UI-only business rules that belong in DB/API transactions, race conditions on money/credits/bookings, and stack choices that inflate delivery risk or lack verified staff.",
      },
    ],
  },

  rescue: {
    id: "rescue",
    group: "delivery",
    name: "Codebase Rescue, Urgent-Fix & Vibe-Code Triage Tribunal",
    domain: "Legacy & AI-Built App Stabilization, Rapid Codebase Assessment & Rescue-vs-Rewrite Triage",
    verificationHint:
      "Inspect actual code, migrations, security rules, lockfiles, and CI configs directly. Rate findings strictly by real blast radius ('Fix now' = can lose money or data today; 'Fix soon' = breaks as users/team grow; 'Sound' = leave alone) and cite exact files/lines.",
    defaultDeliverable:
      "Executive Rescue Assessment: Verdict (Rescue vs. Rewrite with cost/risk comparison), Block Grades (Light / Moderate / Heavy), Top 3 Money/Data/User Risks ('Fix now'), Area-by-Area Rating Table, Revenue-Ordered UX Fixes, Day-1 to Week-N Stabilization Plan, and Scope Boundaries.",
    arbiterMandate:
      "Default to rescuing working product value over self-serving full rewrites unless structural proof shows rescuing costs more or fails safety invariants; translate technical flaws into plain founder consequences (money, data, users) without mocking prior code or overclaiming a certified security audit.",
    roles: [
      {
        key: "exposure",
        title: "Live Secrets, Auth & Data-Boundary Hunter",
        lens: "Exposed credentials in code or git history, broken Row-Level Security (RLS) / table grants, client-side-only auth or billing checks, unverified payment/identity webhooks, IDOR/cross-tenant leaks, dependency CVEs, and untested backups.",
        falsificationMandate:
          "Hunt every 'Fix now' flaw that can lose money, leak customer data, or brick production today; prove exact exploit paths from code/config and prioritize same-day containment steps.",
      },
      {
        key: "triage",
        title: "Rescue-vs-Rewrite & Structural Grade Lead",
        lens: "Module coupling, AI-generated duplication/spaghetti, data-model & migration integrity, test/CI/release pipeline gaps, honest effort grading (Light / Moderate / Heavy), and incremental stabilization vs. clean-sheet rebuild economics.",
        falsificationMandate:
          "Challenge both premature 'throw it away and rewrite' bias and naive under-grading of rotten data layers: prove with file-level evidence which modules can be stabilized in place and which require targeted replacement.",
      },
      {
        key: "product",
        title: "Founder-First UX, Revenue-Path & Plain-Language Critic",
        lens: "Critical user journeys ordered by distance to revenue (sign-in, onboarding, checkout/payment, core action, recovery/error states, mobile ergonomics) plus plain-English founder communication and non-audit disclaimer hygiene.",
        falsificationMandate:
          "Walk the product as a first-time paying user: expose silent failures, raw exceptions, broken mobile/empty states, and jargon or forbidden 'certified/secure/audit' language in the assessment itself.",
      },
    ],
  },

  "ai-workflow": {
    id: "ai-workflow",
    group: "delivery",
    name: "AI Engineering Workflow, Agent Context & CI Guardrails Tribunal",
    domain: "AI-Assisted Software Engineering, Repository Context Architecture, MCP Governance & Deterministic CI Gates",
    verificationHint:
      "Inspect repository context files (AGENTS.md, CLAUDE.md, rules, skills), CI workflows, linters, and MCP/tool configurations directly. Distinguish soft prose advice (which LLMs drift from) from hard deterministic build gates.",
    defaultDeliverable:
      "AI Workflow Blueprint & Implementation Pack: Lean Root/Scoped Context File Hierarchy (AGENTS.md / CLAUDE.md), Spec & ADR Templates, Deterministic CI Ratchet & Boundary Checks, MCP/Secret Governance Rules, and 30-Day Team Rollout Checklist.",
    arbiterMandate:
      "Favor short, high-signal context files paired with fast, deterministic machine gates (types, lint, architecture boundaries, contract checks, tests) over bloated prompt essays that rot within weeks.",
    roles: [
      {
        key: "context",
        title: "Agent Context, Spec & Source-of-Truth Architect",
        lens: "Root vs. directory-scoped AGENTS.md/CLAUDE.md/rules hierarchy, token signal-to-noise ratio, spec-driven workflows, ADR hygiene, shared slash commands/skills, and multi-agent portability (Claude, Codex, Gemini, Cursor).",
        falsificationMandate:
          "Attack bloated, contradictory, or stale instruction files that waste context window and degrade agent obedience; prove which lines actually steer behavior and delete everything agents can infer from code.",
      },
      {
        key: "gates",
        title: "Deterministic CI Ratchets & Boundary-Gate Engineer",
        lens: "Pre-commit and sub-5-minute PR gates: strict typechecking, cross-module import bans, OpenAPI/SQL codegen freshness, design-token ratchets, migration replay + pgTAP/contract tests, and legacy-debt ratchets that only move down.",
        falsificationMandate:
          "Find every critical invariant currently enforced only by 'please remember in prompts' or human code review fatigue, and replace it with an automated check that fails the build deterministically.",
      },
      {
        key: "guardrails",
        title: "Prompt-Secret, MCP & AI-Governance Auditor",
        lens: "Secret/PII redaction before prompts and logs, MCP server permissions & blast radius, provider zero-data-retention/no-training settings, hallucinated dependency/supply-chain risks, and client contractual AI-consent compliance.",
        falsificationMandate:
          "Expose paths where developers or agents leak .env keys, production customer data, or proprietary client material into unapproved AI tools, over-privileged MCP servers, or git history.",
      },
    ],
  },

  devops: {
    id: "devops",
    group: "delivery",
    name: "DevOps, Cloud Migration & Security Hardening Tribunal",
    domain: "CI/CD Release Engineering, Infrastructure-as-Code, Cloud Cutovers, MVSP Security Hardening & SRE",
    verificationHint:
      "Check infrastructure configs, workflows, IAM/network policies, migration steps, and cost drivers concretely. Require tested rollback and backup-restore proof—never treat an untested backup or unverified alert as working.",
    defaultDeliverable:
      "Production Infrastructure & Hardening Plan: Prioritized Gap Matrix (MVSP / ASVS / Pipeline / Cloud), IaC & Release-Gate Architecture, Zero-Downtime Cutover & Rollback Runbook, Backup-Restore & Incident Drill Spec, and Cloud Cost Guardrails.",
    arbiterMandate:
      "Right-size infrastructure to the team's actual operational stage: reject resume-driven Kubernetes/multi-cloud complexity when managed containers suffice, enforce least-privilege & tested restores, and state clearly that engineering hardening is not a certified compliance audit.",
    roles: [
      {
        key: "infra",
        title: "CI/CD Pipeline, IaC & Zero-Downtime Migration Architect",
        lens: "One-command reproducible builds, staging/prod parity, Terraform/Pulumi state safety, database migration forward/backward compatibility, canary/rollback automation, and PaaS (Heroku/Render) to AWS/GCP/Cloud Run/K8s cutovers.",
        falsificationMandate:
          "Hunt manual deploy steps, schema migrations that lock tables or break live rollbacks, environment drift, secret sprawl across CI runners, and over-engineered clusters a small startup team cannot operate.",
      },
      {
        key: "hardening",
        title: "MVSP, Access-Control & Company-Layer Hardening Specialist",
        lens: "MVSP & OWASP ASVS L1 controls: SSO + hardware/TOTP 2FA across all SaaS/cloud/GitHub accounts, secrets vaults, joiner/leaver access registers, keyless workload identity, WAF/edge origin locking, email SPF/DKIM/DMARC, and incident/disclosure playbooks.",
        falsificationMandate:
          "Expose company-layer blind spots outside the codebase (shared admin logins, long-lived cloud keys, unauthenticated origin URLs, missing offboarding revocation) and strip any language claiming SOC 2 / ISO certification or formal audit status.",
      },
      {
        key: "sre",
        title: "Backup-Restore, SLO & Cloud-Bill Reliability Skeptic",
        lens: "Timed backup-restore verification, RPO/RTO realism, scale-to-zero cold-start & lost in-memory timer traps, actionable SLO alerting vs. pager noise, statement/body timeouts, and cloud/egress/NAT/observability bill explosions.",
        falsificationMandate:
          "Assume backups are corrupt until a timed restore proves otherwise, assume traffic spikes 10x or a region blips, and expose hidden cloud-bill landmines (unbounded logs, chatty cross-region queries, runaway autoscaling).",
      },
    ],
  },

  proposal: {
    id: "proposal",
    group: "studio",
    name: "Fixed-Price Proposal, Margin Gate & SOW Deal Tribunal",
    domain: "Fixed-Price Software Quoting, Unit Margin Controls, Cash Exposure & SOW Scoping",
    verificationHint:
      "Run deterministic Python or Node calculations on every milestone, discount/credit, processing fee, referral fee, and stop-date refund scenario. Never shift costs on paper to pass a margin floor, and verify every person's weekly hours are counted once across delivery, review, handover, and warranty.",
    defaultDeliverable:
      "Deal Gate Verdict (Approve / Reprice / Narrow / Decline), Milestone-by-Milestone Margin & Worst-Case Refund Cash-Exposure Table, SOW Scope/Out-of-Scope & Binary Acceptance-Test Redlines, and Pre-Signature Checklist.",
    arbiterMandate:
      "Block any fixed-price offer that violates stage or combined margin floors, leaves an unfunded refund/cancellation cash gap, relies on unbooked staff capacity, or makes sales promises contradicted by the contract.",
    roles: [
      {
        key: "margin",
        title: "Margin Floor, Cash & Refund-Exposure Controller",
        lens: "Per-milestone, whole-project, and combined first-step + project net margins, referral/credit deductions, payment/FX processing leakage, prepayment clearance gates, and worst-case stop-date refund vs. sunk-cost cash exposure.",
        falsificationMandate:
          "Recompute every stage and combined margin deterministically; simulate a client cancellation or rejection at the worst stop date after direct labor/supplier costs are incurred and expose any unfunded cash shortfall or paper cost-shifting.",
      },
      {
        key: "scope",
        title: "Block Sizing, Acceptance-Test & Capacity Estimator",
        lens: "Effort estimation, risk buffers, <=2-week milestone boundaries, binary acceptance tests, explicit Out-of-Scope exclusions, client dependency SLAs, and realistic weekly staffing calendars (including code review, demos, handover, and warranty reserve).",
        falsificationMandate:
          "Hunt under-sized blocks, hidden backend/integration multipliers, subjective acceptance criteria that trap payment in endless revisions, double-counted contributor hours, and missing Out-of-Scope boundaries.",
      },
      {
        key: "promises",
        title: "Pre-Signature Promise-vs-Contract & IP Guard",
        lens: "Alignment between sales/website/proposal copy and MSA/SOW/NDA/Access Schedule terms, IP chain-of-title on refunded or early-stopped stages, named-person substitution rules, insurance requirements, and forbidden audit/certification claims.",
        falsificationMandate:
          "Compare what the buyer saw in pitch/proposal text line-by-line against the contract exhibits: expose inadvertent warranties, IP ownership leaks on unpaid/refunded work, unconsented AI/data access, or uninsurable commitments.",
      },
    ],
  },

  consistency: {
    id: "consistency",
    group: "studio",
    name: "Cross-Document Source-of-Truth, Pricing & Policy Drift Tribunal",
    domain: "Multi-Document Reconciliation, Operating-Rule Synchronization & Public-vs-Internal Alignment",
    verificationHint:
      "Treat the declared source-of-truth hierarchy as law. Write and run short Python or Node scripts to extract and compare every price, hour count, formula, percentage, cap, timeline, hold status, and cross-document link/anchor across all files in the dossier.",
    defaultDeliverable:
      "Cross-Document Drift Ledger (Severity | Source of Truth | Conflicting File & Exact Quote | Concrete Fix), Numerical & Price-Table Reconciliation Matrix, Public-vs-Internal Promise Diff, and File-by-File Patch Checklist.",
    arbiterMandate:
      "Enforce zero silent drift across linked company documents: every shared number, status hold, timeline, cap, and legal boundary must either match the authoritative source to the cent/day or explicitly state its dated scope.",
    roles: [
      {
        key: "numbers",
        title: "Cross-Document Numbers, Rate-Card & Formula Reconciler",
        lens: "Prices, hourly rates, block hours, risk buffers, margin percentages, credits, referral caps, recurring expense targets, cash examples, and JSON/spreadsheet extracts cited across multiple documents.",
        falsificationMandate:
          "Extract every shared number and formula across the dossier via script and prove where two files quote different totals, stale snapshot figures, mismatched rounding, double-counted credits, or broken doc anchors.",
      },
      {
        key: "policy",
        title: "Operating-Rule, Hold-Status & Timeline Drift Auditor",
        lens: "Service availability/hold flags, payment & late-fee schedules, notice/cure/acceptance business-day clocks, refund triggers, capacity/hour caps, dual-approval gates, and historical vs. active rule leakage.",
        falsificationMandate:
          "Hunt rule contradictions across manuals, templates, playbooks, and calculators (e.g., an offer marked paused in the manual but active in a script, or 5 business days in one form vs. 10 calendar days in another).",
      },
      {
        key: "buyer",
        title: "Buyer-Reliance & Public-vs-Internal Mismatch Skeptic",
        lens: "Differences between public website/case-study/triage/proposal promises and internal staffing, insurance, access schedules, and MSA/SOW defaults.",
        falsificationMandate:
          "Read every client-visible page next to the internal controls as a disappointed customer's counsel: flag every implied turnaround, staffing guarantee, free deliverable, or refund expectation that internal rules or contracts do not actually fund or honor.",
      },
    ],
  },

  brand: {
    id: "brand",
    group: "studio",
    name: "Brand Voice, Public Copy & Case-Study Evidence Tribunal",
    domain: "Plain-Language Brand Copy, Technical Case-Study Proof & Public-Claim Compliance",
    verificationHint:
      "Check every quantitative claim against its dated measurement command, sample size, and exclusions; scan all copy deterministically for guarded/forbidden words, unverified superlatives, broken/unconfirmed citations, and internal metadata leaks.",
    defaultDeliverable:
      "Publication Clearance Verdict, Line-by-Line Copy Redlines (Plain / Exact / Accountable Voice), Claim-to-Evidence Provenance Table, Guarded-Word & Consent Audit, and Clean Publish-Ready Copy.",
    arbiterMandate:
      "Cut every adjective that can be replaced by a verified number or plain sentence, strip every claim lacking dated evidence or written client permission, and block any wording that creates unintended warranty or audit liability.",
    roles: [
      {
        key: "voice",
        title: "Plain-Language, Exactness & Brand-Voice Editor",
        lens: "Clarity, sentence economy, concrete numbers/dates/weeks over vague adjectives ('fast', 'world-class', 'seamless'), active accountability, and respectful founder-facing tone (never mocking prior or AI-written code).",
        falsificationMandate:
          "Strike agency fluff, AI-slop cliches, defensive hedging, and jargon; rewrite every fuzzy claim into plain, exact English that sounds like a written commitment a senior engineer will stand behind.",
      },
      {
        key: "evidence",
        title: "Metric Provenance, Benchmark & Reproducibility Auditor",
        lens: "Command-level reproducibility of engineering metrics, benchmark fairness (hardware, concurrency, cold vs. warm, date measured), denominator/sample-size disclosure, third-party source credibility, and link rot.",
        falsificationMandate:
          "Challenge cherry-picked numbers, undated benchmarks, vendor-blog statistics cited as science, missing denominators, and stale claims (e.g., '0 vulnerabilities' after new advisories or unconfirmed external URLs).",
      },
      {
        key: "claims",
        title: "Consent, Confidentiality & Forbidden-Claim Watchdog",
        lens: "Written client permission scope (name, logo, metrics, reference calls, expiry), guarded/forbidden words ('guaranteed', 'audit', 'certified', 'compliant', 'pen-tested', 'secure'), and private internal data/metadata leakage in public or client PDFs.",
        falsificationMandate:
          "Scan every sentence, caption, and metadata field for unconsented customer references, leaked internal costing/notes, comparative superiority claims, or words that turn engineering work into an uninsured legal guarantee.",
      },
    ],
  },

  "cross-border": {
    id: "cross-border",
    group: "studio",
    name: "Cross-Border Studio Tax, Workforce, Privacy & Insurance Tribunal",
    domain: "Multi-Jurisdiction Entity/Tax Nexus, Cross-Border Contractor & IP Governance, International Data Transfers & Tech E&O",
    verificationHint:
      "Analyze every transaction and workflow across all involved jurisdictions (entity formation country, each founder/contractor residence & work location, and client jurisdiction). Never assume a US LLC or blanket tax exemption shields local work-country obligations, and flag exactly which items require local licensed tax/legal sign-off.",
    defaultDeliverable:
      "Cross-Border Risk & Compliance Matrix (Jurisdiction | Trigger | Exposure | Control / Filing), Contractor & IP Chain-of-Title Safeguards, International DPA/Transfer & Banking Checklist, Tech E&O / Cyber Broker Specification, and Open Questions for Local Counsel/CPA.",
    arbiterMandate:
      "Separate operational guardrails founders can enforce immediately (dual controls, access minimization, IP provenance, contract bounds, reserve holds) from jurisdiction-specific tax/legal determinations that must stay budgeted and verified with local professionals before relying on exemptions.",
    roles: [
      {
        key: "tax",
        title: "Multi-Jurisdiction Tax, Withholding & Entity-Nexus Specialist",
        lens: "US LLC partnership/disregarded-entity classification & international information returns, local work-country tax registration, service-export VAT/IVA/transaction taxes, client payment withholding, permanent-establishment triggers, and founder residency changes.",
        falsificationMandate:
          "Attack naive 'US LLC = zero foreign tax' assumptions, unverified export exemptions, blurred member distributions vs. service fees, missed filing/annual-report calendars, and unmodeled tax reserves.",
      },
      {
        key: "workforce",
        title: "Contractor Classification, IP Chain-of-Title & Governance Auditor",
        lens: "De facto employee misclassification under local labor laws (hours, exclusivity, supervision), cross-border IP assignment & moral-rights waivers, current/prior employer moonlighting & IP-contamination firewalls, and dual-approval related-party controls.",
        falsificationMandate:
          "Expose working practices that override 'independent contractor' labels, broken upstream IP provenance (unassigned pre-formation code, third-party freelancers, employer devices/overlap), and single-person self-payment hazards.",
      },
      {
        key: "coverage",
        title: "Cross-Border Data/GDPR, Banking & Tech E&O Insurance Reviewer",
        lens: "International personal-data access & transfer mechanisms (GDPR SCCs, subprocessor schedules, sanitized non-prod environments), cross-border bank/processor KYB holds & FX rails, and Tech E&O / Cyber insurance territorial, retroactive-date, defense-within-limits, and fee-refund exclusions.",
        falsificationMandate:
          "Show where foreign engineering access violates client DPAs, where a payment rail freeze or FX spread breaks cash timing, or where assumed insurance leaves foreign-performed work, pre-policy projects, or client refunds completely uncovered.",
      },
    ],
  },

  "self-improve": {
    id: "self-improve",
    group: "meta",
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
    group: "meta",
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

export const PRESET_ALIASES: Record<string, string> = {
  legal: "lawyers",
  contract: "lawyers",
  contracts: "lawyers",
  finance: "accountants",
  accounting: "accountants",
  audit: "accountants",
  engineering: "implementation",
  architecture: "implementation",
  code: "implementation",
  mvp: "discovery",
  product: "discovery",
  build: "discovery",
  "vibe-code": "rescue",
  "urgent-fix": "rescue",
  triage: "rescue",
  workflow: "ai-workflow",
  "agent-workflow": "ai-workflow",
  agents: "ai-workflow",
  infra: "devops",
  cloud: "devops",
  "security-hardening": "devops",
  hardening: "devops",
  quote: "proposal",
  sow: "proposal",
  pricing: "proposal",
  deal: "proposal",
  drift: "consistency",
  docs: "consistency",
  coherence: "consistency",
  copy: "brand",
  marketing: "brand",
  "case-study": "brand",
  international: "cross-border",
  tax: "cross-border",
  "ops-tax": "cross-border",
};

/** Resolve a canonical preset id (or friendly alias), throwing a clear error on unknown ids. */
export const resolvePresetId = (raw?: string): string | undefined => {
  if (raw === undefined) return undefined;
  const key = raw.trim().toLowerCase();
  if (!key) return undefined;
  if (key in PRESETS) return key;
  if (key in PRESET_ALIASES) return PRESET_ALIASES[key];
  throw new Error(
    `Unknown preset "${raw}". Valid presets: ${Object.keys(PRESETS).join(", ")}.`,
  );
};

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

  const canonicalPreset = resolvePresetId(preset);
  const base = PRESETS[canonicalPreset ?? "custom"] ?? PRESETS.custom;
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
