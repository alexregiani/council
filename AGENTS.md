# Council

Multi-provider deliberation engine in T3 Code supporting two modes on one shared foundation:
- **`council` (default):** Three AIs from different companies answer independently, rate and criticize each other anonymously with bias-corrected scoring, improve, and hand back the best answer.
- **`tribunal` (`--mode tribunal`):** Orthogonal specialists (e.g. `lawyers`, `accountants`, `implementation`, `strategy`, or custom `--role` seats) perform blind discovery, anonymized forced-falsification cross-examination, evidence-gated rebuttal, and decoupled Arbiter synthesis with Human Escalation Cards.

- Your message starts with `[council seat]`: you are one of the panelists or the arbiter. Follow that message and nothing else in this file. Never start a council.
- Someone brings a question, a contract, financial numbers, an RFC, or a document: use the `council` skill.
- `cases/` holds the user's own material. Never copy it out of this folder or commit it.

## Changing the system

- `seats.json`: primary seats (2–5, optional `"role"` per seat), decoupled `arbiter`, and `fallbacks` (used with `--failover`). Every `id` across `seats`, `fallbacks`, and `arbiter` must be non-empty and unique.
- `lib/runner.ts` & `lib/schema.ts`: shared validate-before-save checkpointing, atomic `steps/state.json`, slot-ordered multi-hop failover, and isolated Arbiter runner.
- `lib/routing.ts` and `lib/learning.ts` select eligible tiers using risk floors and matched blind calibrations.
- `lib/availability.ts`, `lib/recovery.ts` and `lib/scheduler.ts` implement bounded quota recovery. Never execute stored command strings. Resume the exact run and use its persisted roster.
- `lib/swarm.ts`: semantic Sharded Swarm Pre-Scan (`--shard`) in ephemeral worker threads for large multi-section dossiers.
- `lib/council.ts`: classic competitive rounds (with opt-in `--quick` early convergence and honest 2-seat tie handling).
- `lib/tribunal.ts`: Adversarial Blackboard (up to 12 findings/seat) + selective Phase 3 + Proof-Over-Plurality Decoupled Arbiter + Phase 5 Post-Synthesis Verification & Repair (`5-verify` / `6-repair`).
- `lib/artifacts.ts`: exports domain deliverables (`deliverable.docx`, `tables.xlsx`, `.csv`, `changes.patch`) and runs deterministic Debit=Credit journal balance & code syntax checks.
- `lib/presets.ts`: orthogonal role presets (`lawyers`, `accountants`, `implementation`, `strategy`, `self-improve`, `custom`) + `--assign <seat>=<role>` and `--pin-roles`.
- `lib/rigor.ts`: grounded evidence gates and exact peer-stance telemetry.
- `lib/briefs.ts`: prompts. `lib/rating.ts`: bias-corrected scoring. `lib/report.ts`: HTML/Markdown reports.
- What AIs read between rounds must never reveal who wrote what (using private `steps/state.json` seeds and opaque paper filenames), and no AI may score its own answer or issue. Run `npm test` after every change.
