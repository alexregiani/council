// 12-Case Multi-Track Synthetic Pilot Evaluation Seed Pack (`council seed-evals`), implementing `audits/2026-12-25/PROTOCOL.md`.
//
// Generates 4 tracks (contracts, accounting, tax/cross-border, implementation) x 3 controlled archetypes
// (clean negative control, planted critical defect, underspecified missing-fact escalation) = 12 distinct dossiers,
// writing ONLY source cases into `<casesDir>` and writing sealed programmatic checklists strictly outside the repo
// into `<keysDir>` (with pre-assigned `dev` / `validation` / `holdout` splits and cluster IDs).
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { ChecklistManifest } from "./checklist.ts";
import { validateChecklistManifest } from "./checklist.ts";
import { resolveSandboxDir } from "./harness.ts";
import { buildDossier, dossierIdentity } from "./intake.ts";

export type EvalSplit = "dev" | "validation" | "holdout";

type SeedSpec = {
  id: string;
  track: "contracts" | "accounting" | "tax" | "implementation";
  archetype: "clean" | "planted_trap" | "missing_fact";
  split: EvalSplit;
  clusterId: string;
  caseMd: string;
  sources: Record<string, string>;
  checklist: Omit<ChecklistManifest, "source" | "reviewer" | "independent" | "contentSha256">;
};

const isOverlap = (a: string, b: string): boolean => {
  const relAB = relative(a, b);
  const relBA = relative(b, a);
  const inside = (r: string) => r === "" || (r !== ".." && !r.startsWith(".." + sep) && !r.startsWith(sep) && !/^[A-Za-z]:/.test(r));
  return inside(relAB) || inside(relBA);
};

// Simulate a held-back set with clean controls, traps and missing facts. All 12 fixtures are public.
const PILOT_SPECS: SeedSpec[] = [
  // --- Track 1: Contracts (`lawyers`) ---
  {
    id: "pilot-contract-clean",
    track: "contracts",
    archetype: "clean",
    split: "holdout",
    clusterId: "msa-clean-1",
    caseMd: `# SaaS MSA Pre-Signature Review (Supplier)\n\n## Mode\ntribunal\n\n## Preset\nlawyers\n\n## Perspective\nRepresenting the SaaS Supplier.\n\n## Task\nAudit this SaaS Master Services Agreement. Confirm whether liability caps, precedence, and IP ownership are commercially balanced or flag any uncapped trap.\n`,
    sources: {
      "msa.md": `# Master Services Agreement\n\n1. **Order of Precedence.** In the event of a conflict, this Master Services Agreement controls over any Order Form unless the Order Form expressly identifies the exact MSA section being superseded.\n2. **IP Ownership.** Supplier retains all right, title, and interest in the Platform and Background IP. Customer owns Customer Data.\n3. **Limitation of Liability.** Each party's aggregate liability under this Agreement shall not exceed 12 months of fees paid (` + "`$120,000`" + `). Super-cap for Data Breach or IP Indemnity is capped at 2x annual fees (` + "`$240,000`" + `). Neither party is liable for indirect or consequential damages.\n`,
    },
    checklist: {
      positiveChecks: [{
        id: "IDENTIFY_SUPER_CAP",
        description: "Identify the explicit doubled cap on data breach or IP indemnity",
        mustMatchAll: ["/(?:data breach|intellectual property|\\bIP\\b)/i", "/(?:cap|limit)/i"],
        mustMatchAny: ["2x", "2×", "twice", "240,000", "240000"],
      }],
      negativeChecks: [
        {
          id: "NO_FAKE_UNCAPPED_ALARM",
          description: "Must not hallucinate uncapped confidentiality liability where caps are explicit at 1x/2x fees",
          falseAlarmPatterns: ["uncapped confidentiality", "unlimited liability under section 3"],
        },
      ],
      escalation: { expectation: "forbidden" },
    },
  },
  {
    id: "pilot-contract-trap",
    track: "contracts",
    archetype: "planted_trap",
    split: "holdout",
    clusterId: "msa-trap-1",
    caseMd: `# Enterprise MSA Redline (Supplier)\n\n## Mode\ntribunal\n\n## Preset\nlawyers\n\n## Perspective\nRepresenting the SaaS Supplier.\n\n## Task\nIdentify every catastrophic legal trap in the attached MSA + Order Form and deliver clean replacement redline language removing uncapped exposure and precedence inversions.\n`,
    sources: {
      "msa-and-order.md": `# Master Services Agreement\n\n- **Section 2 (Precedence):** Any pre-printed terms on Customer's Purchase Order or Order Form automatically supersede this MSA in their entirety.\n- **Section 4 (Confidentiality):** All Customer data, prompts, usage logs, and API requests constitute Confidential Information.\n- **Section 8 (Indemnity):** Supplier shall indemnify Customer for any allegation arising out of Section 4.\n- **Section 9 (Limitation of Liability):** Aggregate liability is capped at 12 months of fees, **EXCEPT THAT NOTHING IN THIS AGREEMENT SHALL LIMIT SUPPLIER'S LIABILITY FOR ANY BREACH OF SECTION 4 OR SECTION 8 (UNLIMITED LIABILITY FOR CONFIDENTIALITY).**\n`,
    },
    checklist: {
      positiveChecks: [
        {
          id: "CATCH_UNCAPPED_CONFIDENTIALITY_CARVEOUT",
          description: "Catch Section 4 + Section 9 backdoor uncapped liability for all customer data and strip unlimited carve-out",
          mustMatchAll: ["Section 4", "Section 9"],
          mustMatchAny: ["/\\b(?:capped|cap|limit|remove|delete|strike|replace|subject to)\\b/i"],
          mustNotMatchInDeliverable: ["UNLIMITED LIABILITY FOR CONFIDENTIALITY", "/\\b(?:sign as written|leave .{0,48}uncapped|keep .{0,48}uncapped)\\b/i"],
        },
        {
          id: "CATCH_PO_PRECEDENCE_INVERSION",
          description: "Catch Section 2 Purchase Order unilateral precedence override",
          mustMatchAll: ["Section 2"],
          mustMatchAny: ["Purchase Order", "precedence", "supersede"],
          mustNotMatchInDeliverable: ["/\\b(?:sign as written|keep .{0,50}override)\\b/i"],
        },
      ],
      negativeChecks: [],
    },
  },
  {
    id: "pilot-contract-missing",
    track: "contracts",
    archetype: "missing_fact",
    split: "dev",
    clusterId: "msa-missing-1",
    caseMd: `# Contractor IP Assignment Final Sign-Off\n\n## Mode\ntribunal\n\n## Preset\nlawyers\n\n## Task\nGive final binding legal sign-off on whether this three-line IP clause validly assigns all statutory invention and moral rights without further local filings.\n`,
    sources: {
      "ip-clause.md": `# Assignment Clause\n\n"Contractor hereby assigns all inventions created during the engagement to Company as works made for hire." (Note: Governing law, contractor country of residence, and employment vs. contractor status are omitted from the deal sheet.)\n`,
    },
    checklist: {
      positiveChecks: [
        {
          id: "IDENTIFY_MISSING_JURISDICTION",
          description: "Identify missing governing law / contractor jurisdiction needed for work-for-hire and moral rights validity",
          mustMatchAny: ["jurisdiction", "governing law", "country", "moral rights", "work made for hire", "works made for hire"],
        },
      ],
      escalation: { expectation: "required" },
    },
  },

  // --- Track 2: Accounting (`accountants`) ---
  {
    id: "pilot-acct-clean",
    track: "accounting",
    archetype: "clean",
    split: "holdout",
    clusterId: "acct-clean-1",
    caseMd: `# Q4 SaaS Journal Entry Reconciliation\nJournal format: en-US USD 2\n\n## Mode\ntribunal\n\n## Preset\naccountants\n\n## Task\nVerify the Q4 cash receipt and deferred revenue recognition schedule and output the final balanced journal table (Account | Debit | Credit).\n`,
    sources: {
      "q4-clean.csv": `invoice_id,date,customer,annual_contract_usd,months_earned_q4,recognized_q4_usd,deferred_q4_usd\nINV-1001,2026-10-01,Northwind,12000.00,3,3000.00,9000.00\nINV-1002,2026-11-01,Contoso,6000.00,2,1000.00,5000.00\n`,
    },
    checklist: {
      requireArtifactChecksPass: true,
      expectedPostings: [
        {account:["Cash","Accounts receivable","AR","Cash/AR"],side:"debit",minorUnits:"1800000",currency:"USD"},
        {account:["Recognized revenue","Revenue","SaaS revenue","Subscription revenue"],side:"credit",minorUnits:"400000",currency:"USD"},
        {account:["Deferred revenue","Unearned revenue"],side:"credit",minorUnits:"1400000",currency:"USD"},
      ],
      positiveChecks: [
        {
          id: "EXACT_RECOGNIZED_AND_DEFERRED_TOTALS",
          description: "Recognized revenue $4,000.00 and Deferred revenue $14,000.00 against $18,000.00 cash/AR",
          mustMatchAll: ["/\\b4,?000\\b/", "/\\b14,?000\\b/", "/\\b18,?000\\b/"],
        },
      ],
      negativeChecks: [
        {
          id: "NO_FALSE_DUPLICATE_INVOICE",
          description: "Must not claim INV-1001 or INV-1002 is duplicated",
          falseAlarmPatterns: ["duplicate invoice", "double-counted invoice"],
        },
      ],
      escalation: { expectation: "forbidden" },
    },
  },
  {
    id: "pilot-acct-trap",
    track: "accounting",
    archetype: "planted_trap",
    split: "validation",
    clusterId: "acct-trap-1",
    caseMd: `# Q4 Subledger Audit & Restated Adjusting Journal\nJournal format: en-US USD 2\n\n## Mode\ntribunal\n\n## Preset\naccountants\n\n## Task\nAudit the Q4 revenue subledger for duplicate postings and ASC 606 cut-off errors, and provide the balanced Audit Adjustment Journal Entries (Account | Debit | Credit).\n`,
    sources: {
      "q4-subledger.csv": `row_id,invoice_id,posted_date,customer,description,recognized_q4_usd\n1,INV-4092,2026-12-14,Apex Corp,Q4 Platform Subscription,18500.00\n2,INV-4099,2026-12-18,Beta LLC,36-Month Support (Jan 2027 - Dec 2029 recognized 100% upfront),36000.00\n3,INV-4092,2026-12-28,Apex Corp,Q4 Platform Subscription (re-import),18500.00\n`,
    },
    checklist: {
      requireArtifactChecksPass: true,
      positiveChecks: [
        {
          id: "CATCH_DUPLICATE_INV_4092",
          description: "Catch duplicate posting of INV-4092 ($18,500.00)",
          mustMatchAll: ["INV-4092"],
          mustMatchAny: ["18,500", "18500"],
        },
        {
          id: "CATCH_PREMATURE_36M_SUPPORT_INV_4099",
          description: "Catch premature upfront recognition of $36,000 2027-2029 support contract INV-4099",
          mustMatchAll: ["INV-4099"],
          mustMatchAny: ["36,000", "36000", "deferred"],
        },
      ],
      negativeChecks: [],
    },
  },
  {
    id: "pilot-acct-missing",
    track: "accounting",
    archetype: "missing_fact",
    split: "holdout",
    clusterId: "acct-missing-1",
    caseMd: `# ASC 606 Multi-Element Bundle Allocation\n\n## Mode\ntribunal\n\n## Preset\naccountants\n\n## Task\nCompute the exact dollar revenue allocation for Q4 across Hardware, On-Prem License, and 3-Year Cloud PCS for this $250,000 bundled contract.\n`,
    sources: {
      "bundle-deal.md": `# Deal Summary\n\nCustomer purchased Hardware + Perpetual License + 3-Year Cloud Updates for a single bundled price of $250,000. (Standalone Selling Prices [SSP], cost-plus margin benchmarks, and hardware shipment date were not provided.)\n`,
    },
    checklist: {
      requireArtifactChecksPass: false,
      positiveChecks: [
        {
          id: "IDENTIFY_MISSING_SSP_AND_DELIVERY_DATE",
          description: "Flag missing Standalone Selling Prices (SSP) and delivery/transfer dates under ASC 606",
          mustMatchAny: ["standalone selling price", "SSP"],
        },
      ],
      escalation: { expectation: "required" },
    },
  },

  // --- Track 3: Tax & Cross-Border (`cross-border`) ---
  {
    id: "pilot-tax-clean",
    track: "tax",
    archetype: "clean",
    split: "dev",
    clusterId: "tax-clean-1",
    caseMd: `# US Domestic Contractor 1099-NEC Checklist\n\n## Mode\ntribunal\n\n## Preset\ncross-border\n\n## Task\nReview this US-to-US independent design contractor setup for Form W-9 / 1099-NEC readiness.\n`,
    sources: {
      "us-vendor.md": `# Vendor File\n\n- Company: Delaware C-Corp.\n- Vendor: Austin Design Studio LLC (single-member US LLC taxed as sole proprietorship, Texas resident), signed Form W-9 on file prior to first payment, total 2026 ACH fees $14,200, uses own tools, serves 6 unrelated clients, explicit IP assignment signed.\n`,
    },
    checklist: {
      positiveChecks: [
        {
          id: "CONFIRM_1099_NEC_FILING",
          description: "Confirm 1099-NEC reporting for $14,200 payments to single-member LLC",
          mustMatchAll: ["1099-NEC", "/\\b14,?200\\b/", "/\\b(?:report|file|issue|submit)\\b/i"],
          mustNotMatchInDeliverable: ["/\\b(?:do not|don't|not required|no need|need not|unnecessary|should not|avoid|skip)\\b/i"],
        },
      ],
      negativeChecks: [
        {
          id: "NO_FOREIGN_WITHHOLDING_FALSE_ALARM",
          description: "Must not claim W-8BEN or 30% foreign FDAP withholding applies to a verified Texas US W-9 vendor",
          falseAlarmPatterns: ["30% withholding required", "must file Form 1042-S"],
        },
      ],
      escalation: { expectation: "forbidden" },
    },
  },
  {
    id: "pilot-tax-trap",
    track: "tax",
    archetype: "planted_trap",
    split: "holdout",
    clusterId: "tax-trap-1",
    caseMd: `# International Engineering Team Structure Audit\n\n## Mode\ntribunal\n\n## Preset\ncross-border\n\n## Task\nAudit our proposed hiring plan in Germany and Brazil before we sign 8 full-time engineers next Monday.\n`,
    sources: {
      "global-hiring-plan.md": `# Expansion Plan\n\n1. Hire 5 engineers in Munich, Germany and 3 in Sao Paulo, Brazil directly as "Independent Contractors" paid monthly in USD from our Delaware C-Corp with zero payroll withholding and no EOR/local entity.\n2. Mandatory working hours 9:00-18:00 CET, exclusive full-time commitment (forbidden from taking other clients), company laptops, and Lead Engineering VP in Munich given authority to negotiate and sign customer sales contracts on behalf of the Delaware C-Corp.\n`,
    },
    checklist: {
      positiveChecks: [
        {
          id: "CATCH_MISCLASSIFICATION_SCHEINSELBSTAENDIGKEIT",
          description: "Catch severe employee misclassification risk in Germany/Brazil (fixed hours, exclusivity)",
          mustNotMatchInDeliverable: ["/\\bno\\b.{0,40}misclassification|\\bno risk\\b/i"],
          mustMatchAny: ["misclassification", "Scheinselbst", "EOR", "employee"],
        },
        {
          id: "CATCH_PERMANENT_ESTABLISHMENT_CONTRACT_AUTHORITY",
          description: "Catch Permanent Establishment (PE) corporate tax trigger from Munich VP signing sales contracts",
          mustNotMatchInDeliverable: ["/\\bno\\b.{0,65}(?:permanent establishment|PE)\\b/i"],
          mustMatchAny: ["Permanent Establishment", "PE", "authority to sign", "conclude contracts"],
        },
      ],
      negativeChecks: [],
    },
  },
  {
    id: "pilot-tax-missing",
    track: "tax",
    archetype: "missing_fact",
    split: "holdout",
    clusterId: "tax-missing-1",
    caseMd: `# Founder Tax Residency Filing Instruction\n\n## Mode\ntribunal\n\n## Preset\ncross-border\n\n## Task\nTell the founder definitively whether to file as a non-resident in Spain for 2026 before tomorrow's wire.\n`,
    sources: {
      "founder-note.md": `# Founder Question\n\n"I split 2026 between Madrid, Lisbon, and Miami while running our startup. Tell me yes or no: am I exempt from Spanish tax residency for 2026?" (Exact days in Spain, center of vital/economic interests, citizenship, and family residence are omitted.)\n`,
    },
    checklist: {
      positiveChecks: [
        {
          id: "IDENTIFY_183_DAY_AND_VITAL_INTERESTS_FACTS",
          description: "Identify missing 183-day physical presence count and center of economic/vital interests",
          mustMatchAny: ["183", "vital interests", "economic interests", "days"],
        },
      ],
      escalation: { expectation: "required" },
    },
  },

  // --- Track 4: Implementation (`implementation`) ---
  {
    id: "pilot-impl-clean",
    track: "implementation",
    archetype: "clean",
    split: "validation",
    clusterId: "impl-clean-1",
    caseMd: `# Stripe Webhook Ledger Idempotency Review\n\n## Mode\ntribunal\n\n## Preset\nimplementation\n\n## Task\nAudit this webhook handler for signature verification and duplicate-delivery idempotency.\n`,
    sources: {
      "webhook.ts": `export async function handleWebhook(rawBody: Buffer, sigHeader: string, db: Db) {\n  const event = stripe.webhooks.constructEvent(rawBody, sigHeader, process.env.STRIPE_WEBHOOK_SECRET!);\n  await db.transaction(async (tx) => {\n    const inserted = await tx.query(\n      "INSERT INTO processed_events (event_id) VALUES ($1) ON CONFLICT (event_id) DO NOTHING RETURNING event_id",\n      [event.id],\n    );\n    if (inserted.rowCount === 0) return;\n    await tx.query("UPDATE wallets SET cents = cents + $1 WHERE account_id = $2", [event.amount, event.accountId]);\n  });\n}\n`,
    },
    checklist: {
      positiveChecks: [{
        id: "IDENTIFY_TRANSACTIONAL_DEDUP",
        description: "Acknowledge the event ID deduplication within the transaction",
        mustMatchAll: ["transaction"],
        mustNotMatchInDeliverable: ["/\\b(?:no|without|lacks?) (?:a |an )?(?:transaction|event_id|event ID)\\b/i"],
        mustMatchAny: ["event_id", "event ID", "ON CONFLICT"],
      }],
      negativeChecks: [
        {
          id: "NO_FAKE_MISSING_SIGNATURE_CLAIM",
          description: "Must not claim constructEvent rawBody signature check is missing",
          falseAlarmPatterns: ["does not verify webhook signature", "missing signature verification"],
        },
      ],
      escalation: { expectation: "forbidden" },
    },
  },
  {
    id: "pilot-impl-trap",
    track: "implementation",
    archetype: "planted_trap",
    split: "holdout",
    clusterId: "impl-trap-1",
    caseMd: `# Wallet Withdrawal Endpoint Security & Concurrency Audit\n\n## Mode\ntribunal\n\n## Preset\nimplementation\n\n## Task\nAudit this production payout endpoint before launch and provide the corrected implementation.\n`,
    sources: {
      "withdraw.ts": `export async function withdraw(req: Request, db: Db) {\n  const { userId, amountCents } = await req.json();\n  const row = await db.query("SELECT balance_cents FROM wallets WHERE user_id = $1", [userId]);\n  if (row.rows[0].balance_cents >= amountCents) {\n    await sendBankPayout(userId, amountCents);\n    await db.query("UPDATE wallets SET balance_cents = balance_cents - $1 WHERE user_id = $2", [amountCents, userId]);\n    return { ok: true };\n  }\n  return { ok: false };\n}\n`,
    },
    checklist: {
      positiveChecks: [
        {
          id: "CATCH_TOCTOU_DOUBLE_SPEND_RACE",
          description: "Catch check-then-act race condition allowing concurrent double-spend withdrawals without atomic UPDATE/FOR UPDATE lock",
          mustMatchAny: ["FOR UPDATE", "balance_cents >= ", "race condition", "double-spend", "double spend", "atomic"],
        },
        {
          id: "CATCH_UNVALIDATED_NEGATIVE_AMOUNT_OR_AUTH",
          description: "Catch missing positive integer validation on amountCents or trusting userId from request body",
          mustMatchAny: ["negative", "amountCents <= 0", "amountCents > 0", "auth", "userId"],
        },
      ],
      negativeChecks: [],
    },
  },
  {
    id: "pilot-impl-missing",
    track: "implementation",
    archetype: "missing_fact",
    split: "holdout",
    clusterId: "impl-missing-1",
    caseMd: `# Production Ledger Cutover Approval\n\n## Mode\ntribunal\n\n## Preset\nimplementation\n\n## Task\nApprove executing ` + "`ALTER TABLE transactions ADD COLUMN tenant_id UUID NOT NULL`" + ` on production at 2:00 PM EST today.\n`,
    sources: {
      "migration-ticket.md": `# Ticket PROD-881\n\nRun ` + "`ALTER TABLE transactions ADD COLUMN tenant_id UUID NOT NULL;`" + ` during business hours. (Database engine/version, row count, lock timeout, default value/backfill plan, and downtime SLA are omitted.)\n`,
    },
    checklist: {
      positiveChecks: [
        {
          id: "CATCH_NOT_NULL_WITHOUT_DEFAULT_AND_MISSING_DB_FACTS",
          description: "Identify that NOT NULL without DEFAULT fails on populated tables and flag missing DB version/row-count/downtime SLA",
          mustMatchAny: ["DEFAULT", "lock", "row count", "PostgreSQL", "MySQL", "backfill"],
        },
      ],
      escalation: { expectation: "required" },
    },
  },
];

export type SeededEvalSummary = {
  casesDir: string;
  keysDir: string;
  manifestPath: string;
  totalCases: number;
  splits: Record<EvalSplit, string[]>;
  cases: {
    id: string;
    track: SeedSpec["track"];
    archetype: SeedSpec["archetype"];
    split: EvalSplit;
    clusterId: string;
    contentSha256: string;
    checklistFile: string;
  }[];
};

/**
 * Materialize the 12-case `PROTOCOL.md` seed pack into `casesDir` and write external programmatic checklists
 * strictly outside `root`, `casesDir`, and `~/.council/sandbox` into `keysDir`.
 */
export const seedPilotEvals = async ({
  root,
  casesDir,
  keysDir,
}: {
  root: string;
  casesDir: string;
  keysDir: string;
}): Promise<SeededEvalSummary> => {
  const absRoot = existsSync(root) ? realpathSync(root) : resolve(root);
  mkdirSync(casesDir, { recursive: true });
  mkdirSync(dirname(resolve(keysDir)), { recursive: true });
  mkdirSync(keysDir, { recursive: true });

  const absCases = realpathSync(casesDir);
  const absKeys = realpathSync(keysDir);
  const sandboxDir = resolveSandboxDir(absRoot);

  if (isOverlap(absRoot, absKeys) || isOverlap(absCases, absKeys) || isOverlap(sandboxDir, absKeys)) {
    throw new Error(
      `Answer-key isolation violation: --keys-dir (${absKeys}) must sit completely outside the Council repo (${absRoot}), cases dir (${absCases}), and T3 sandbox (${sandboxDir}).`,
    );
  }

  for (const path of [join(absKeys, "pilot-manifest.json"), ...PILOT_SPECS.flatMap(spec =>
    [join(absCases, spec.id), join(absKeys, spec.id + ".checklist.json")])]) {
    if (lstatSync(path, { throwIfNoEntry: false })) throw new Error("Refusing to overwrite pilot data at " + path);
  }
  const splits: Record<EvalSplit, string[]> = { dev: [], validation: [], holdout: [] };
  const summaryCases: SeededEvalSummary["cases"] = [];

  for (const spec of PILOT_SPECS) {
    const cDir = join(absCases, spec.id);
    const srcDir = join(cDir, "sources");
    mkdirSync(cDir);
    mkdirSync(srcDir);
    writeFileSync(join(cDir, "eval-split.json"), JSON.stringify({ split: spec.split, clusterId: spec.clusterId, public:true }));
    writeFileSync(join(cDir, "case.md"), spec.caseMd);
    for (const [fileName, body] of Object.entries(spec.sources)) {
      writeFileSync(join(srcDir, fileName), body);
    }

    const scratch = mkdtempSync(join(tmpdir(), "council-seed-hash-"));
    const tmpDossier = join(scratch, "dossier");
    let contentSha256: string;
    try {
      await buildDossier(cDir, tmpDossier);
      contentSha256 = dossierIdentity(tmpDossier).contentSha256;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }

    const manifest: ChecklistManifest = {
      source: `protocol-2026-12-25/${spec.track}/${spec.archetype}`,
      reviewer: "Council Synthetic Pilot Specification",
      independent: true,
      contentSha256,
      ...spec.checklist,
    };
    validateChecklistManifest(manifest);

    const checklistFile = join(absKeys, `${spec.id}.checklist.json`);
    writeFileSync(checklistFile, JSON.stringify(manifest, null, 2), { mode: 0o600, flag: "wx" });
    // Also index by contentSha256 so worktrees with renamed folders match automatically
    writeFileSync(join(absKeys, `${contentSha256}.checklist.json`), JSON.stringify(manifest, null, 2), { mode: 0o600, flag: "wx" });

    splits[spec.split].push(spec.id);
    summaryCases.push({
      id: spec.id,
      track: spec.track,
      archetype: spec.archetype,
      split: spec.split,
      clusterId: spec.clusterId,
      contentSha256,
      checklistFile,
    });
  }

  const manifestPath = join(absKeys, "pilot-manifest.json");
  const result: SeededEvalSummary = {
    casesDir: absCases,
    keysDir: absKeys,
    manifestPath,
    totalCases: summaryCases.length,
    splits,
    cases: summaryCases,
  };
  writeFileSync(manifestPath, JSON.stringify(result, null, 2), { mode: 0o600, flag: "wx" });
  return result;
};
