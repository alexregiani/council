// The result as a page to look at and as text for an agent to read. Only here do the names come back.
import { Marked } from "marked";
import type { QuoteMatch, Result, Round, RunTelemetry, TribunalIssue, TribunalResult } from "./types.ts";

const points = (score: number): number => Math.round(Math.max(0, Math.min(100, score)));
const short = (name: string): string => name.split(" ")[0];
const listed = (names: string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const verdict = ({ standings, close, names, stoppedEarly, winner, tied }: Result): string => {
  if (tied) return "Tied drafts. A human decision is required.";
  if (winner === null) return "No automatic winner. A human decision is required.";
  const [first, second] = standings;
  const earlyNote = stoppedEarly ? " Stopped early after Round 2 under --quick (unanimous high-confidence consensus)." : "";
  if (standings.every(s => s.wrongFor.length)) return "All drafts require review.";
  if (standings.length === 2 && second.wrongFor.length) return "Only one draft cleared the correctness threshold.";
  if (standings.length === 2) {
    return close
      ? `Only two answers were left, and their authors do not agree on which is better. Read both.${earlyNote}`
      : `Only two answers were left, and both authors would give you this one.${earlyNote}`;
  }
  const ahead = points(first.final) > points(second.final);
  const why = ahead
    ? ""
    : second.wrongFor.length > first.wrongFor.length
      ? `, which ${listed(second.wrongFor.map((id) => names[id]))} found wrong`
      : first.pickedBy.length > second.pickedBy.length
        ? ", but more of the others would give you this one"
        : "";
  return `${points(first.final)} points, against ${points(second.final)} for ${names[second.seat]}${why}.${close ? " A close call, so read both." : ""}${earlyNote}`;
};

const agreement = ({ agreed }: Result): string => {
  if (agreed.first) return "Working alone, they came to the same conclusion.";
  return agreed.final
    ? "They started from different conclusions and ended on the same one."
    : "They still come to different conclusions.";
};

const warnings = ({ absent, replaced = [], names, standings, conflictedVeto }: Result): string[] => [
  ...absent.map(({ seat, reason }) => {
    const wrote = standings.some((each) => each.seat === seat) ? " Its last answer stayed in the race." : "";
    return `${names[seat] ?? seat} had to stop before the end: ${reason}${wrote}`;
  }),
  ...replaced.map(
    ({ originalSeat, replacementSeat, reason }) =>
      `Failover: ${names[replacementSeat] ?? replacementSeat} replaced ${names[originalSeat] ?? originalSeat} (${reason}).`,
  ),
  ...(conflictedVeto
    ? [
        `${names[conflictedVeto.beneficiary] ?? conflictedVeto.beneficiary} reached first place only via its own uncorroborated correctness veto against ${listed(conflictedVeto.displaced.map((id) => names[id] ?? id))}. Automatic win withheld for human review.`,
      ]
    : []),
  ...(standings[0].wrongFor.length === 0
    ? []
    : [`${listed(standings[0].wrongFor.map((id) => names[id]))} would not rely on the highest-ranked draft.`]),
];

const councilHow = (seatCount: number): string =>
  seatCount === 2
    ? "Each score comes only from the other AI, never from the author. With two raters, strictness bias cannot be separated from answer quality. Being right counts for half. Nobody knew whose answer they were rating. It is what AIs think of each other's work, not proof: AIs from different companies still make some of the same mistakes."
    : "Each score comes only from the other AIs, never from the author, and is evened out for strict and lenient raters. Being right counts for half. Nobody knew whose answer they were rating. It is what AIs think of each other's work, not proof: AIs from different companies still make some of the same mistakes.";

const TRIBUNAL_HOW =
  "Each panelist worked blind under an orthogonal specialist lens, cross-examined anonymized peer claims under grounded evidence gates, and filed evidence-gated rebuttals on contested items. A decoupled Arbiter evaluated the anonymized Blackboard without knowing which company, model, or role wrote which argument.";

const TAKEN = { right: "Accepted", "partly right": "Accepted in part", wrong: "Turned down" } as const;

const quoteMatchLabel = (quote: string, match?: QuoteMatch): string => {
  if (!quote.trim()) return "";
  if (!match) return "";
  if (match.kind === "exact") return `text match: exact (${match.file ?? "dossier"})`;
  if (match.kind === "excerpts") {
    return `text match: excerpts (${match.file ?? "dossier"}${match.omitted ? `; omitted: "${match.omitted}"` : ""})`;
  }
  return "text match: not found";
};

const peerSummaryText = (iss: TribunalIssue): string => {
  const c = iss.peerCounts;
  const r2 = `${c.verify}V/${c.strengthen}S/${c.challenge}C`;
  const r3 = c.support + c.amend + c.oppose > 0 ? ` · R3 ${c.support}S/${c.amend}A/${c.oppose}O` : "";
  return `${r2}${r3}`;
};

// --- Classic Council Text ---

export const text = (result: Result): string => {
  const { title, answer, unsure, winner, standings, confrontation, disputed, names, rounds, rigor, tied, conflictedVeto } = result;
  const section = (heading: string, lines: string[]) => (lines.length === 0 ? [] : [`# ${heading}`, lines.join("\n")]);
  const lead =
    conflictedVeto
      ? `No clear winner (conflicted unilateral veto — human review required). ${verdict(result)} ${agreement(result)}`
      : tied || (standings.length === 2 && result.close && winner)
        ? `No clear winner. ${verdict(result)} ${agreement(result)}`
        : winner ? `Best answer: ${names[winner]}. ${verdict(result)} ${agreement(result)}`
        : "No eligible answer. Human review required.";
  return `${[
    `# ${title}`,
    lead,
    ...warnings(result),
    "# The answer",
    answer,
    ...section("Check before relying on it", unsure.map((each) => `- ${each}`)),
    ...section(
      "Still disputed",
      disputed.map(({ from, problem, reply, why }) => `- ${names[from]}: ${problem} The author: ${reply} Still: ${why}`),
    ),
    ...section(
      "Scores",
      standings.map(
        ({ seat, first, final, pickedBy, wrongFor }) =>
          [
            `- ${names[seat]}: ${points(final)} (${points(first)} before the confrontation)`,
            ...(pickedBy.length === 0 ? [] : [`picked by ${listed(pickedBy.map((id) => names[id]))}`]),
            ...(wrongFor.length === 0 ? [] : [`found wrong by ${listed(wrongFor.map((id) => names[id]))}`]),
          ].join(", "),
      ),
    ),
    ...section("Why they picked what they picked", rounds.final.picks.map(({ rater, pick, why }) => `- ${names[rater]} picked ${rater === pick ? "its own" : names[pick]}: ${why}`)),
    ...section(
      "Anti-sycophancy alerts",
      (rigor?.alerts ?? []).map((a) => `- [${a.code}] ${names[a.seat] ?? a.seat} (${a.round}): ${a.message}`),
    ),
    ...confrontation.flatMap(({ author, exchanges }) =>
      section(
        `Criticism of ${names[author]}'s answer`,
        exchanges.map(({ from, problem, criticism, reply }) => `- ${names[from]}: ${problem} ${TAKEN[criticism]}: ${reply}`),
      ),
    ),
  ].join("\n\n")}\n`;
};

// --- Tribunal Text & Blackboard Markdown ---

export const blackboardText = (result: TribunalResult): string => {
  const lines = [
    `# Shared Blackboard Ledger — ${result.title}`,
    `- Mode: Adversarial Tribunal${result.preset ? ` (${result.preset})` : ""}`,
    `- Context ID: \`${result.contextId}\``,
    `- Arbiter: ${result.arbiter.name}`,
    `- Claims: ${result.metrics.totalIssues} total (${result.metrics.adoptedIssues} adopted/modified, ${result.metrics.escalatedIssues} escalated in ${result.metrics.escalationCards} card(s), ${result.metrics.rejectedIssues} rejected, ${result.metrics.concededIssues} conceded)`,
    "",
    "## Panel Lineup",
    ...Object.entries(result.aliases).map(
      ([seat, alias]) => `- **${alias}** — ${result.names[seat] ?? seat} (*${result.roles[seat]?.title ?? "Panelist"}*)`,
    ),
    "",
    "## Issue Ledger",
    ...result.issues.flatMap((iss) => [
      "",
      `### ${iss.issueId} [${iss.severity}] — ${iss.title}`,
      `- Raised by: ${iss.authorAlias} (${result.names[iss.authorSeat] ?? iss.authorSeat}) | Round ${iss.originRound} | Status: ${iss.status}`,
      `- Anchor: ${iss.anchor}${iss.quote ? ` | ${quoteMatchLabel(iss.quote, iss.quoteMatch)}` : ""}`,
      ...(iss.triggeredBy?.length ? [`- Triggered by: ${iss.triggeredBy.join(", ")}`] : []),
      `- Peers: ${peerSummaryText(iss)} | Author confidence: ${iss.initialConfidence}% -> ${iss.currentConfidence}% | Support: ${Math.round(iss.supportScore * 100)}% | Disagreement split: ${Math.round(iss.disagreementScore * 100)}%`,
      `- Claim: ${iss.claim}`,
      ...(iss.remedyEditedInR3
        ? [
            `- Initial remedy (reviewed in R2): ${iss.initialRemedy}`,
            `- R3 revised remedy (unreviewed by peers): ${iss.currentRemedy}`,
          ]
        : [`- Remedy: ${iss.currentRemedy}`]),
      ...(iss.crossExaminations.length === 0
        ? []
        : [
            "- Cross-examinations:",
            ...iss.crossExaminations.map(
              (c) =>
                `  - ${c.reviewerAlias} (${result.names[c.reviewerSeat] ?? c.reviewerSeat}) [${c.stance.toUpperCase()}]: ${c.rationale}${c.counterRemedy.trim() ? ` (Counter-remedy: ${c.counterRemedy})` : ""}`,
            ),
          ]),
      ...(iss.rebuttal
        ? [`- Rebuttal [${iss.rebuttal.positionDelta.toUpperCase()}]: ${iss.rebuttal.rebuttalArgument}`]
        : []),
      ...(iss.boardVotes.length === 0
        ? []
        : [
            "- R3 Votes:",
            ...iss.boardVotes.map(
              (v) =>
                `  - ${v.voterAlias} (${result.names[v.voterSeat] ?? v.voterSeat}) [${v.vote.toUpperCase()}]: ${v.rationale}${v.preferredRemedy.trim() ? ` (Preferred remedy: ${v.preferredRemedy})` : ""}`,
            ),
          ]),
      ...(iss.adjudication
        ? [`- Arbiter Ruling [${iss.adjudication.ruling.toUpperCase()}]: ${iss.adjudication.finalAction} — ${iss.adjudication.rationale}`]
        : []),
    ]),
  ];
  return `${lines.join("\n")}\n`;
};

export const tribunalText = (result: TribunalResult): string => {
  const section = (heading: string, lines: string[]) => (lines.length === 0 ? [] : [`# ${heading}`, lines.join("\n")]);
  return `${[
    `# ${result.title}`,
    `Adversarial Tribunal Verdict (${result.overallConfidence}% confidence, adjudicated by ${result.arbiter.name}): ${result.executiveVerdict}`,
    ...result.absent.map(({ seat, reason }) => `${result.names[seat] ?? seat} stopped early: ${reason}`),
    ...(result.replaced ?? []).map(
      ({ originalSeat, replacementSeat, reason }) =>
        `Failover: ${result.names[replacementSeat] ?? replacementSeat} replaced ${result.names[originalSeat] ?? originalSeat} (${reason}).`,
    ),
    "# Final Deliverable",
    result.answer,
    ...(result.verification && result.verification.status !== "skipped"
      ? [
          "# Post-Synthesis Verification",
          `- Status: **${result.verification.status.toUpperCase()}** (${result.verification.approvals}/${result.verification.reviewers} immediate approvals)`,
          ...(result.verification.reasons ?? []).map(reason => "- " + reason),
          ...(result.verification.finalReview ? [`- Final approvals: ${result.verification.finalReview.approvals}/${result.verification.finalReview.reviewers}`] : []),
          ...(result.verification.resolutions ?? []).map(
            (r) => `- ${r.id} [${r.action.toUpperCase()}] (${r.summary}): ${r.explanation}`,
          ),
        ]
      : []),
    ...(result.swarm
      ? [
          "# Sharded Swarm Pre-Scan",
          `- Scanned ${result.swarm.shardCount} semantic shards and surfaced ${result.swarm.candidateCount} localized candidate(s) prior to Blind Discovery.`,
        ]
      : []),
    ...(result.artifacts && (result.artifacts.files.length > 0 || result.artifacts.checks.length > 0)
      ? [
          "# Exported Deliverables & Deterministic Checks",
          ...result.artifacts.files.map((f) => `- File (${f.kind.toUpperCase()}): \`${f.path}\``),
          ...result.artifacts.checks.map((c) => `- [${c.passed ? "PASS" : "FAIL"}] ${c.target}: ${c.detail}`),
        ]
      : []),
    ...section(
      "Human Decisions Needed",
      result.humanEscalations.map(
        (e) =>
          `- **${e.issueIds.join(", ")} — ${e.question}**\n  - Option A: ${e.optionA}\n  - Option B: ${e.optionB}\n  - Recommendation: ${e.arbiterRecommendation}`,
      ),
    ),
    ...section(
      "Epistemic Rigor Rubric (1-5)",
      result.rubricScores.map(
        (r) =>
          `- ${result.names[r.seat] ?? r.seat} (${r.alias}, ${result.roles[r.seat]?.title ?? "Panelist"}): **${r.average.toFixed(2)}/5** (Independence ${r.score.epistemicIndependence}, Falsification ${r.score.falsificationRigor}, Grounding ${r.score.evidenceGrounding}, Coherence ${r.score.logicalCoherence}) — ${r.score.assessment}`,
      ),
    ),
    ...section(
      "Non-Negotiable Dissents",
      result.dissents.map((d) => `- ${result.names[d.seat] ?? d.seat} on ${d.issueId}: ${d.principle} (Risk: ${d.riskIfIgnored})`),
    ),
    ...section(
      "Anti-Sycophancy Alerts",
      result.rigor.alerts.map((a) => `- [${a.code}] ${result.names[a.seat] ?? a.seat} (${a.round}): ${a.message}`),
    ),
  ].join("\n\n")}\n`;
};

// --- Shared XSS-Safe HTML Helpers ---

const escape = (words: string): string => words.replace(/[&<>"']/g, (mark) => `&#${mark.charCodeAt(0)};`);
const p = (words: string, kind = ""): string => (words === "" ? "" : `<p${kind === "" ? "" : ` class="${kind}"`}>${escape(words)}</p>`);

/** Answers come from AIs that read other people's files, so nothing in one may run or load. */
const markdown = new Marked({
  gfm: true,
  renderer: {
    html: ({ text: raw }) => escape(raw),
    image: ({ href, text: words }) => escape(words || href),
    link({ href, tokens }) {
      const words = this.parser.parseInline(tokens);
      return /^(?:https?:|mailto:)/i.test(href) ? `<a href="${escape(href)}" target="_blank" rel="noopener">${words}</a>` : words;
    },
  },
});
const rendered = (words: string): string =>
  (markdown.parse(words, { async: false }) as string).replace(/<table>/g, '<div class="wide"><table>').replace(/<\/table>/g, "</table></div>");

const scoreboard = ({ standings, names, winner, roles, tied }: Result): string => `<div class="board">
${standings
  .map(({ seat, first, final, pickedBy, wrongFor }) => {
    const [was, now] = [points(first), points(final)];
    const by = (said: string, ids: string[]) => (ids.length === 0 ? "" : `<small>${said} by ${escape(listed(ids.map((id) => short(names[id]))))}</small>`);
    const roleLine = roles?.[seat] ? `<small>${escape(roles[seat].title)}</small>` : "";
    return `<div class="row${!tied && seat === winner ? " won" : ""}"><span class="who">${escape(names[seat])}${roleLine}${by("picked", pickedBy)}${by("found wrong", wrongFor)}</span><div class="track"><i class="move" style="left:${Math.min(was, now)}%;width:${Math.abs(was - now)}%"></i><i class="was" style="left:${was}%"></i><i class="now" style="left:${now}%"></i></div><span class="score">${now}<small>was ${was}</small></span></div>`;
  })
  .join("\n")}
<div class="row scale"><span></span><div class="ends"><span>0</span><span>100</span></div><span></span></div>
</div>
<p class="key"><i class="was"></i>before the confrontation <i class="now"></i>after it</p>`;

const table = (head: string[], rows: string[][]): string =>
  `<div class="wide"><table><thead><tr>${head.map((cell) => `<th>${escape(cell)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell, at) => (at === 0 ? `<th>${escape(cell)}</th>` : `<td>${escape(cell)}</td>`)).join("")}</tr>`)
    .join("")}</tbody></table></div>`;

const matrix = (heading: string, { given, picks }: Round, { standings, names }: Result): string => {
  const authors = standings.map(({ seat }) => seat);
  return `<h4>${heading}</h4>${table(
    ["Rated by", ...authors.map((id) => short(names[id])), "Would hand over"],
    picks.map(({ rater, pick }) => [
      short(names[rater]),
      ...authors.map((author) => {
        const rating = given.find((each) => each.rater === rater && each.author === author);
        return rating === undefined ? "–" : String(points(rating.total));
      }),
      pick === rater ? "its own" : `${short(names[pick])}'s`,
    ]),
  )}`;
};

const byCriterion = ({ rounds: { final }, standings, names, criteria }: Result): string => {
  const authors = standings.map(({ seat }) => seat);
  return `<h4>What each was good at, out of 10</h4>${table(
    ["", ...authors.map((id) => short(names[id]))],
    criteria.map(({ id, name }) => [
      name,
      ...authors.map((author) => {
        const scores = final.given.filter((each) => each.author === author).map((each) => each.scores[id]);
        return (scores.reduce((sum, score) => sum + score, 0) / scores.length).toFixed(1);
      }),
    ]),
  )}`;
};

const confrontations = ({ confrontation, names }: Result): string =>
  confrontation
    .map(({ author, exchanges, changes }) => {
      const counts = (["right", "partly right", "wrong"] as const).flatMap((is) => {
        const many = exchanges.filter(({ criticism }) => criticism === is).length;
        return many === 0 ? [] : [`${many} ${TAKEN[is].toLowerCase()}`];
      });
      return `<details><summary><span>${escape(names[author])}<small>${exchanges.length === 0 ? "No criticism" : `${exchanges.length} criticism${exchanges.length === 1 ? "" : "s"}: ${counts.join(", ")}`}</small></span></summary><div class="inside">
${changes.length === 0 ? "" : `<h4>What it changed</h4><ul>${changes.map((each) => `<li>${escape(each)}</li>`).join("")}</ul>`}
${exchanges
  .map(
    ({ from, quote, problem, criticism, reply }) =>
      `<div class="exchange">${quote === "" ? "" : `<blockquote>${escape(quote)}</blockquote>`}<p><b>${escape(short(names[from]))}</b> ${escape(problem)}</p><p class="reply"><b>${TAKEN[criticism]}</b> ${escape(reply)}</p></div>`,
  )
  .join("")}
</div></details>`;
    })
    .join("\n");

const STYLE = `
:root {
  color-scheme: light dark;
  --ink: var(--foreground, light-dark(#18181b, #f4f4f5));
  --dim: var(--muted-foreground, light-dark(#5f5f68, #a6a6af));
  --rule: var(--border, light-dark(#e2e2e6, #37373e));
  --wash: var(--muted, light-dark(#f4f4f5, #27272b));
  --card-bg: var(--card, light-dark(#ffffff, #1e1e22));
  --paper: var(--background, Canvas);
  --mine: var(--accent, light-dark(#2563eb, #7ea6ff));
  --ok: var(--success, light-dark(#15803d, #4ade80));
  --care: var(--warning, light-dark(#d97706, #fbbf24));
  --bad: var(--destructive, light-dark(#dc2626, #f87171));
}
body { max-width: 860px; margin-inline: auto; color: var(--ink); font: 15px/1.6 var(--font-sans, system-ui, sans-serif); overflow-wrap: anywhere; }
h1, h2, h4, p { margin: 0; }
h1 { font-size: 26px; line-height: 1.25; font-weight: 650; letter-spacing: -0.01em; text-wrap: balance; }
h2 { font-size: 18px; font-weight: 650; margin: 32px 0 10px; }
h4 { font-size: 13px; font-weight: 600; color: var(--dim); margin: 16px 0 6px; }
small { display: block; font-size: 13px; line-height: 1.4; color: var(--dim); font-weight: 400; }
a { color: var(--mine); }
.dim { color: var(--dim); }
.won-by { font-size: 17px; font-weight: 550; margin: 10px 0 2px; }
.warning { border-left: 3px solid var(--care); padding: 2px 0 2px 12px; margin: 12px 0; }
.board { margin-top: 20px; }
.row { display: grid; grid-template-columns: 180px 1fr 56px; gap: 18px; align-items: center; min-height: 48px; }
.row.won .who, .row.won .score { font-weight: 650; }
.track { position: relative; height: 14px; }
.track::before { content: ""; position: absolute; left: 0; right: 0; top: 50%; height: 1px; background: var(--rule); }
.track i { position: absolute; top: 50%; }
.move { height: 2px; margin-top: -1px; background: var(--dim); }
.was, .now { width: 11px; height: 11px; border-radius: 50%; box-sizing: border-box; transform: translate(-50%, -50%); }
.was { border: 2px solid var(--dim); background: var(--paper); }
.now { background: var(--ink); box-shadow: 0 0 0 2px var(--paper); }
.won .now { background: var(--mine); }
.score { font-size: 20px; font-variant-numeric: tabular-nums; line-height: 1.2; }
.scale { min-height: 0; }
.ends { display: flex; justify-content: space-between; font-size: 12px; color: var(--dim); }
.key { font-size: 13px; color: var(--dim); margin-top: 6px; }
.key i { display: inline-block; transform: none; margin: 0 6px 0 0; vertical-align: -1px; }
.key i + i, .key .now { margin-left: 14px; }
.answer { border-top: 1px solid var(--rule); border-bottom: 1px solid var(--rule); padding: 6px 0 18px; margin-top: 20px; }
.answer > *:first-child, .inside > *:first-child { margin-top: 14px; }
.answer h1, .answer h2, .answer h3, .inside h1, .inside h2, .inside h3 { font-size: 16px; line-height: 1.35; font-weight: 650; letter-spacing: 0; margin: 22px 0 6px; }
.answer p, .answer ul, .answer ol, .inside > p, .inside ul, .inside ol { margin: 10px 0; }
ul, ol { padding-left: 22px; }
li { margin: 4px 0; }
pre { background: var(--wash); border-radius: var(--radius, 10px); padding: 12px 16px; overflow-x: auto; font: 13px/1.5 var(--font-mono, ui-monospace, monospace); overflow-wrap: normal; }
code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.92em; }
.wide { overflow-x: auto; }
table { border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; margin: 4px 0; overflow-wrap: normal; width: 100%; }
th, td { text-align: left; font-weight: 400; padding: 7px 16px 7px 0; border-bottom: 1px solid var(--rule); vertical-align: top; }
thead th { color: var(--dim); font-size: 12.5px; text-transform: uppercase; letter-spacing: 0.03em; }
details { border-top: 1px solid var(--rule); }
summary { cursor: pointer; list-style: none; display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 0; font-weight: 550; }
summary::-webkit-details-marker { display: none; }
summary::after { content: ""; flex: none; width: 7px; height: 7px; margin-right: 4px; border: solid var(--dim); border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
details[open] > summary::after { transform: rotate(225deg); }
.inside { padding-bottom: 18px; }
blockquote { margin: 0 0 6px; padding-left: 12px; border-left: 2px solid var(--rule); color: var(--dim); }
.exchange { padding: 12px 0; border-top: 1px solid var(--rule); }
.exchange .reply { margin-top: 6px; padding-left: 14px; }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 16px 0; }
.kpi, .card { background: var(--card-bg); border: 1px solid var(--rule); border-radius: var(--radius, 10px); padding: 14px 16px; }
.kpi-val { font-size: 22px; font-weight: 650; font-variant-numeric: tabular-nums; margin-top: 2px; }
.esc-card { border-left: 3px solid var(--care); margin: 10px 0; }
.opt-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin: 10px 0; }
.opt { background: var(--wash); border-radius: var(--radius, 8px); padding: 10px 12px; font-size: 13.5px; }
.pill { display: inline-block; font-size: 11px; font-weight: 600; font-family: var(--font-mono, monospace); padding: 2px 7px; border-radius: 999px; border: 1px solid var(--rule); white-space: nowrap; }
.pill-ok { color: var(--ok); border-color: var(--ok); }
.pill-warn { color: var(--care); border-color: var(--care); }
.pill-bad { color: var(--bad); border-color: var(--bad); }
.bar-wrap { margin: 10px 0; }
.bar-head { display: flex; justify-content: space-between; font-size: 13.5px; margin-bottom: 4px; }
.bar-track { height: 9px; background: var(--wash); border-radius: 999px; overflow: hidden; }
.bar-fill { height: 100%; background: var(--mine); border-radius: 999px; }
footer { margin-top: 32px; padding-top: 14px; border-top: 1px solid var(--rule); color: var(--dim); font-size: 13px; }
footer p + p { margin-top: 6px; }
@media (max-width: 560px) {
  .row { grid-template-columns: 1fr auto; gap: 2px 12px; padding: 8px 0; }
  .track { grid-column: 1 / -1; grid-row: 2; }
  .scale span:empty { display: none; }
  .ends { grid-column: 1 / -1; }
}
`;

const renderTelemetryHtml = (telemetry?: RunTelemetry): string => {
  if (!telemetry || telemetry.steps.length === 0) return "";
  const s = telemetry.summary;
  const totalSpanMs = Math.max(1, s.calendarSpanMs);
  const rowH = 26;
  const svgH = Math.max(80, telemetry.steps.length * rowH + 28);
  const ganttRows = telemetry.steps
    .map((st, i) => {
      const y = 18 + i * rowH;
      const x = 190 + (st.startOffsetMs / totalSpanMs) * 430;
      const w = Math.max(4, (st.durationMs / totalSpanMs) * 430);
      const fill = st.status === "failed" ? "#dc2626" : st.status === "retried_ok" ? "#d97706" : "#2563eb";
      return `<g>
        <text x="182" y="${y + 13}" text-anchor="end" font-size="11" fill="currentColor">${escape(st.step)}</text>
        <rect x="${x.toFixed(1)}" y="${y + 2}" width="${w.toFixed(1)}" height="14" rx="3" fill="${fill}" opacity="0.85" />
        <text x="${(x + w + 6).toFixed(1)}" y="${y + 13}" font-size="10.5" fill="currentColor">${(st.durationMs / 1000).toFixed(1)}s · ~${st.estTotalTokens.toLocaleString()} tok</text>
      </g>`;
    })
    .join("");

  const phaseRows = telemetry.phases
    .map(
      (ph) =>
        `<tr><td><code>${escape(ph.phaseName)}</code></td><td>${ph.callsCount}</td><td>${(ph.wallClockMs / 1000).toFixed(1)}s</td><td>${(ph.cumulativeComputeMs / 1000).toFixed(1)}s</td><td><b>${ph.parallelismFactor == null ? "N/A" : ph.parallelismFactor.toFixed(2) + "x"}</b></td><td>${escape(ph.stragglerSeat)}</td><td>${ph.estTotalTokens.toLocaleString()}</td></tr>`,
    )
    .join("");

  const seatRows = telemetry.seats
    .map(
      (se) =>
        `<tr><td><b>${escape(se.seatName)}</b> <small>${escape(se.model)} (${escape(se.modelFamily)}) · ${escape(se.roleKey)}</small></td><td>${se.turnsSucceeded}/${se.turnsRun}</td><td>${se.validationRetries}</td><td>${(se.totalComputeMs / 1000).toFixed(1)}s</td><td>${se.estTotalTokens.toLocaleString()}</td><td>${se.challengesIssued}C/${se.strengthensIssued}S/${se.verificationsIssued}V</td></tr>`,
    )
    .join("");

  return `<details><summary><span>Hard Telemetry &amp; Execution Gantt<small>${s.wallClockSec}s active · ${s.calendarSpanSec}s elapsed · ${s.computeOverlap == null ? "N/A" : s.computeOverlap + "x"} overlap · ${s.totalCalls} steps · ${s.t3Turns ?? "unknown"} T3 dispatches · ~${s.estTotalTokens.toLocaleString()} est. tokens (CSV + .xlsx in deliverables/)</small></span></summary><div class="inside">
    <div class="card" style="margin-top:10px">
      <svg viewBox="0 0 740 ${svgH}" style="width:100%;height:auto;display:block" role="img">
        <line x1="190" y1="12" x2="620" y2="12" stroke="#94a3b8" />
        <text x="190" y="9" font-size="10" fill="currentColor">0s</text>
        <text x="620" y="9" font-size="10" fill="currentColor" text-anchor="end">${s.calendarSpanSec}s</text>
        ${ganttRows}
      </svg>
    </div>
    <h4>Phase Latency &amp; Parallelism Waterfall</h4>
    <div class="wide"><table><thead><tr><th>Phase</th><th>Steps</th><th>Wall-Clock</th><th>Sum Compute</th><th>Overlap</th><th>Straggler</th><th>Est. Tokens</th></tr></thead><tbody>${phaseRows}</tbody></table></div>
    <h4>Per-Seat Compute, Tokens &amp; Rigor</h4>
    <div class="wide"><table><thead><tr><th>Seat &amp; Model</th><th>Steps</th><th>Retries</th><th>Compute</th><th>Est. Tokens</th><th>R2 Stances</th></tr></thead><tbody>${seatRows}</tbody></table></div>
  </div></details>`;
};

const renderArtifactsHtml = (artifacts?: Result["artifacts"]): string => {
  if (!artifacts || (artifacts.files.length === 0 && artifacts.checks.length === 0)) return "";
  const filesList =
    artifacts.files.length === 0
      ? ""
      : `<p><b>Exported files:</b> ${artifacts.files.map((f) => `<code>${escape(f.path)}</code>`).join(" · ")}</p>`;
  const checksList =
    artifacts.checks.length === 0
      ? ""
      : `<ul>${artifacts.checks
          .map(
            (c) =>
              `<li><span class="pill ${c.passed ? "pill-ok" : "pill-bad"}">${c.passed ? "PASS" : "FAIL"}</span> <b>${escape(c.target)}:</b> ${escape(c.detail)}</li>`,
          )
          .join("")}</ul>`;
  return `<h2>Deliverable Files &amp; Deterministic Checks</h2><div class="card">${filesList}${checksList}</div>`;
};

export const page = (result: Result): string => {
  const { title, answer, unsure, winner, disputed, others, names, rounds, contextId, rigor, standings, close, tied, conflictedVeto, artifacts } = result;
  const heading = conflictedVeto
    ? "No clear winner (conflicted veto — human review required)"
    : tied || (standings.length === 2 && close && winner) ? "No clear winner"
    : winner ? `Best answer: ${names[winner]}` : "No eligible answer";
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${escape(title)}</h1>
${p(heading, "won-by")}
${p(`${verdict(result)} ${agreement(result)}`, "dim")}
${warnings(result).map((line) => p(line, "warning")).join("")}
${scoreboard(result)}
<div class="answer">${rendered(answer)}</div>
${renderArtifactsHtml(artifacts)}
${renderTelemetryHtml(result.telemetry)}
${unsure.length === 0 ? "" : `<h2>Check before you rely on it</h2><ul>${unsure.map((each) => `<li>${escape(each)}</li>`).join("")}</ul>`}
${
  disputed.length === 0
    ? ""
    : `<h2>Still disputed</h2>${disputed
        .map(
          ({ from, problem, reply, why }) =>
            `<div class="exchange"><p><b>${escape(names[from])}</b> ${escape(problem)}</p>${reply === "" ? "" : `<p class="reply"><b>${escape(winner ? names[winner] : "Reviewer")}</b> ${escape(reply)}</p>`}<p class="reply dim">${escape(why)}</p></div>`,
        )
        .join("")}`
}
${
  !rigor || rigor.alerts.length === 0
    ? ""
    : `<h2>Anti-sycophancy alerts</h2><ul>${rigor.alerts
        .map((a) => `<li><code>${escape(a.code)}</code> <b>${escape(names[a.seat] ?? a.seat)}</b> (${escape(a.round)}): ${escape(a.message)}</li>`)
        .join("")}</ul>`
}
<h2>How they confronted each other</h2>
${confrontations(result)}
<details><summary><span>Who gave what<small>Every rating, before and after</small></span></summary><div class="inside">${matrix("After the confrontation", rounds.final, result)}${matrix("Before it", rounds.first, result)}${byCriterion(result)}</div></details>
<h2>The other answers</h2>
${others.map(({ seat, answer: words }) => `<details><summary><span>${escape(names[seat])}</span></summary><div class="inside">${rendered(words)}</div></details>`).join("\n")}
<footer>
${p(councilHow(standings.length))}
${p(`All of them worked from the same files (context ${contextId}).`)}
</footer>
</body>
</html>
`;
};

export const tribunalPage = (result: TribunalResult): string => {
  const {
    title,
    executiveVerdict,
    overallConfidence,
    answer,
    arbiter,
    names,
    roles,
    rubricScores,
    issues,
    humanEscalations,
    dissents,
    swarm,
    verification,
    artifacts,
    metrics,
    rigor,
    absent,
    replaced = [],
    contextId,
  } = result;

  const rulingPill = (ruling: string) => {
    const cls =
      ruling === "adopted" || ruling === "adopted_as_modified"
        ? "pill-ok"
        : ruling === "escalate_to_human"
          ? "pill-warn"
          : "pill-bad";
    return `<span class="pill ${cls}">${escape(ruling.toUpperCase())}</span>`;
  };

  const sevPill = (sev: string) => {
    const cls = sev === "CRITICAL" ? "pill-bad" : sev === "MAJOR" ? "pill-warn" : "";
    return `<span class="pill ${cls}">${escape(sev)}</span>`;
  };

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} — Adversarial Tribunal</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${escape(title)}</h1>
${p(`Decoupled Arbiter Verdict — ${arbiter.name} (${overallConfidence}% confidence)`, "won-by")}
${p(executiveVerdict, "dim")}
${absent.map((a) => p(`${names[a.seat] ?? a.seat} stopped early: ${a.reason}`, "warning")).join("")}
${replaced.map((r) => p(`Failover: ${names[r.replacementSeat] ?? r.replacementSeat} replaced ${names[r.originalSeat] ?? r.originalSeat} (${r.reason}).`, "warning")).join("")}

<div class="kpis">
  <div class="kpi"><small>Panelists + Arbiter</small><div class="kpi-val">${Object.keys(result.aliases).length} + 1</div><small>${escape(result.preset ?? "custom")} panel</small></div>
  <div class="kpi"><small>Total Claims</small><div class="kpi-val">${metrics.totalIssues}</div><small>Mean confidence ${metrics.meanConfidence}%</small></div>
  <div class="kpi"><small>Adopted / Modified</small><div class="kpi-val">${metrics.adoptedIssues}</div><small>${metrics.rejectedIssues} rejected · ${metrics.concededIssues} conceded</small></div>
  <div class="kpi"><small>Human Escalations</small><div class="kpi-val">${metrics.escalatedIssues}</div><small>${metrics.escalationCards} decision card(s)</small></div>
</div>

${
  humanEscalations.length === 0
    ? ""
    : `<h2>Human Decisions Needed</h2>${humanEscalations
        .map(
          (e) => `<div class="card esc-card">
            <p>${e.issueIds.map((id) => `<span class="pill pill-warn">${escape(id)}</span>`).join(" ")} <b>${escape(e.question)}</b></p>
            <div class="opt-grid">
              <div class="opt"><b>Option A</b><p>${escape(e.optionA)}</p></div>
              <div class="opt"><b>Option B</b><p>${escape(e.optionB)}</p></div>
            </div>
            <p><b>Arbiter recommendation:</b> ${escape(e.arbiterRecommendation)}</p>
          </div>`,
        )
        .join("")}`
}

<h2>Final Synthesized Deliverable</h2>
${
  verification && verification.status !== "skipped"
    ? `<p class="dim"><span class="pill ${(verification.status === "panel_approved" || (verification.status === "panel_repaired" && verification.finalReview?.approvals === verification.reviewers)) && !result.humanEscalations.length && !result.artifacts?.checks.some(c => !c.passed) ? "pill-ok" : "pill-warn"}">${escape(verification.status.toUpperCase().replaceAll("_"," "))}</span> Independent assertions passed ${verification.evidence?.assertionsPassed??0} of ${verification.evidence?.assertionsChecked??0}. No human authorization recorded. Reviewed by ${verification.reviewers} panelist(s) (${verification.approvals} initial approval(s)) ${verification.finalReview ? `Final approvals: ${verification.finalReview.approvals}/${verification.finalReview.reviewers}.` : ""} ${escape((verification.reasons ?? []).join(" "))}${swarm ? ` · Swarm pre-scan: ${swarm.shardCount} shards, ${swarm.candidateCount} candidate(s)` : ""}.</p>`
    : swarm
      ? `<p class="dim"><span class="pill pill-ok">SWARM PRE-SCAN</span> ${swarm.shardCount} semantic shards · ${swarm.candidateCount} candidate(s).</p>`
      : ""
}
<div class="answer">${rendered(answer)}</div>
${
  verification?.resolutions && verification.resolutions.length > 0
    ? `<h2>Phase 6 Post-Synthesis Repairs</h2><div class="card"><ul>${verification.resolutions
        .map(
          (r) =>
            `<li><span class="pill ${r.action === "fixed" ? "pill-ok" : "pill-warn"}">${escape(r.action.toUpperCase())}</span> <b>${escape(r.id)} (${escape(r.summary)}):</b> ${escape(r.explanation)}</li>`,
        )
        .join("")}</ul></div>`
    : ""
}
${renderArtifactsHtml(artifacts)}
${renderTelemetryHtml(result.telemetry)}

${
  rubricScores.length === 0
    ? ""
    : `<h2>Anti-Sycophancy &amp; Epistemic Rigor Rubric (1–5)</h2>
<div class="card">
${rubricScores
  .map((r) => {
    const pct = Math.round((r.average / 5) * 100);
    return `<div class="bar-wrap">
      <div class="bar-head"><span><b>${escape(names[r.seat] ?? r.seat)}</b> · ${escape(r.alias)} · ${escape(roles[r.seat]?.title ?? "Panelist")}</span><span><b>${r.average.toFixed(2)} / 5.00</b></span></div>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
      <small>Independence ${r.score.epistemicIndependence}/5 · Falsification ${r.score.falsificationRigor}/5 · Grounding ${r.score.evidenceGrounding}/5 · Coherence ${r.score.logicalCoherence}/5 — ${escape(r.score.assessment)}</small>
    </div>`;
  })
  .join("")}
</div>`
}

${
  rigor.alerts.length === 0
    ? ""
    : `<h2>Validator Anti-Sycophancy Alerts</h2><ul>${rigor.alerts
        .map((a) => `<li><code>${escape(a.code)}</code> <b>${escape(names[a.seat] ?? a.seat)}</b> (${escape(a.round)}): ${escape(a.message)}</li>`)
        .join("")}</ul>`
}

${
  dissents.length === 0
    ? ""
    : `<h2>Non-Negotiable Minority Dissents</h2>${dissents
        .map(
          (d) =>
            `<div class="exchange"><p><b>${escape(names[d.seat] ?? d.seat)}</b> on <code>${escape(d.issueId)}</code>: ${escape(d.principle)}</p><p class="reply dim">Risk if ignored: ${escape(d.riskIfIgnored)}</p></div>`,
        )
        .join("")}`
}

<h2>Shared Blackboard Claim &amp; Adjudication Ledger</h2>
<div class="wide">
<table>
<thead><tr><th>ID</th><th>Severity</th><th>Claim &amp; Anchor</th><th>Peers / Split</th><th>Ruling</th><th>Adopted Action</th></tr></thead>
<tbody>
${issues
  .map((iss) => {
    const ruling = iss.adjudication?.ruling ?? iss.status;
    const matchInfo = quoteMatchLabel(iss.quote, iss.quoteMatch);
    return `<tr>
      <td><code>${escape(iss.issueId)}</code></td>
      <td>${sevPill(iss.severity)}</td>
      <td><b>${escape(iss.title)}</b><small>${escape(iss.anchor)} · ${escape(names[iss.authorSeat] ?? iss.authorAlias)}${matchInfo ? ` · ${escape(matchInfo)}` : ""}${iss.triggeredBy?.length ? ` · Triggered by ${escape(iss.triggeredBy.join(", "))}` : ""}</small></td>
      <td>${escape(peerSummaryText(iss))}<small>Split ${Math.round(iss.disagreementScore * 100)}%</small></td>
      <td>${rulingPill(ruling)}</td>
      <td>${escape(iss.adjudication?.finalAction ?? iss.currentRemedy)}</td>
    </tr>`;
  })
  .join("")}
</tbody>
</table>
</div>

<h2>Full Issue Audit Trail</h2>
${issues
  .map(
    (iss) => `<details><summary><span><code>${escape(iss.issueId)}</code> ${escape(iss.title)}<small>${escape(names[iss.authorSeat] ?? iss.authorAlias)} · ${escape(iss.anchor)}</small></span></summary><div class="inside">
      <p><b>Claim:</b> ${escape(iss.claim)}</p>
      <p><b>Evidence:</b> ${escape(iss.evidence)}</p>
      ${iss.triggeredBy?.length ? `<p><b>Triggered by:</b> ${escape(iss.triggeredBy.join(", "))}</p>` : ""}
      <p><b>Initial remedy (reviewed in R2):</b> ${escape(iss.initialRemedy)}</p>
      ${iss.remedyEditedInR3 ? `<p><b>R3 revised remedy (unreviewed by peers):</b> ${escape(iss.currentRemedy)}</p>` : ""}
      ${iss.crossExaminations
        .map(
          (c) =>
            `<div class="exchange"><p><b>${escape(names[c.reviewerSeat] ?? c.reviewerAlias)} [${escape(c.stance.toUpperCase())}]</b> ${escape(c.rationale)}</p><p class="reply dim">${escape(c.counterEvidence)}${c.counterRemedy.trim() ? ` · Counter-remedy: ${escape(c.counterRemedy)}` : ""}</p></div>`,
        )
        .join("")}
      ${iss.rebuttal ? `<div class="exchange"><p><b>Rebuttal [${escape(iss.rebuttal.positionDelta.toUpperCase())}]</b> ${escape(iss.rebuttal.rebuttalArgument)}</p><p class="reply dim">${escape(iss.rebuttal.decisiveEvidence)}</p></div>` : ""}
      ${iss.boardVotes
        .map(
          (v) =>
            `<div class="exchange"><p><b>Vote — ${escape(names[v.voterSeat] ?? v.voterAlias)} [${escape(v.vote.toUpperCase())}]</b> ${escape(v.rationale)}</p>${v.preferredRemedy.trim() ? `<p class="reply dim">Preferred remedy: ${escape(v.preferredRemedy)}</p>` : ""}</div>`,
        )
        .join("")}
      ${iss.adjudication ? `<div class="exchange"><p><b>Arbiter Ruling [${escape(iss.adjudication.ruling.toUpperCase())}]</b> ${escape(iss.adjudication.finalAction)}</p><p class="reply dim">${escape(iss.adjudication.rationale)}</p></div>` : ""}
    </div></details>`,
  )
  .join("\n")}

<footer>
${p(TRIBUNAL_HOW)}
${p(`All panelists worked from the same locked dossier (context ${contextId}).`)}
</footer>
</body>
</html>
`;
};
