# Council

Multi-provider deliberation engine in T3 Code supporting two modes on one shared foundation:
- **`council` (default):** Three AIs from different companies answer independently, rate and criticize each other anonymously with bias-corrected scoring, improve, and hand back the best answer.
- **`tribunal` (`--mode tribunal`):** Orthogonal specialists (e.g. `lawyers`, `accountants`, `implementation`, `strategy`, or custom `--role` seats) perform blind discovery, anonymized forced-falsification cross-examination, evidence-gated rebuttal, and decoupled Arbiter synthesis with Human Escalation Cards.

- Your message starts with `[council seat]`: you are one of the panelists or the arbiter. Follow that message and nothing else in this file. Never start a council.
- Someone brings a question, a contract, financial numbers, an RFC, or a document: use the `council` skill.
- `cases/` holds the user's own material. Never copy it out of this folder or commit it.

## Changing the system

- `seats.json`: primary seats (2–5), decoupled `arbiter`, and `fallbacks` (used with `--failover`).
- `lib/council.ts`: classic competitive rounds. `lib/tribunal.ts`: 4-phase Adversarial Blackboard + Decoupled Arbiter rounds.
- `lib/presets.ts`: orthogonal role presets (`lawyers`, `accountants`, `implementation`, `strategy`, `custom`).
- `lib/rigor.ts`: anti-sycophancy linter and ReConcile confidence-weighted consensus math.
- `lib/briefs.ts`: prompts. `lib/rating.ts`: bias-corrected scoring. `lib/report.ts`: HTML/Markdown reports.
- What AIs read between rounds must never reveal who wrote what, and no AI may score its own answer or issue. Run `npm test` after every change.
