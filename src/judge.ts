// The page's side of the AI judge: which cards it judges, and the judgement view (the back with each key phrase
// marked by how well it was said, and what you said with the matching and wrong words marked).
// The judging itself happens on the server (server/judge.ts); a card it can't judge keeps the matcher's verdict.

export type Verdict = "hit" | "partial" | "missed";
export interface Judgement {
  points: Verdict[];
  spans: (string | null)[];
  wrong: boolean;
  wrongSpan: string | null;
  hedged: boolean;
  rating: 1 | 2 | 3 | 4;
}
export type Step = "endpoint" | "claude" | "none";

/** A sentence answer is always the judge's; a shorter one only when the matcher (nearest of the deck's answers) rejects it. */
export const judgeable = (answer: string): boolean => answer.trim().split(/\s+/u).length >= 4;

const esc = (s: string) => s.replaceAll(/[&<>"']/gu, (c) => `&#${c.codePointAt(0)};`);

/** `text`, escaped, with each mark's first case-insensitive occurrence wrapped; overlaps and misses are skipped. */
export function highlight(
  text: string,
  marks: { phrase: string; cls: string; n?: number }[],
): string {
  const lower = text.toLowerCase();
  const found = marks
    .map((m) => ({ ...m, at: m.phrase ? lower.indexOf(m.phrase.toLowerCase()) : -1 }))
    .filter((m) => m.at >= 0)
    .toSorted((a, b) => a.at - b.at);
  let out = "",
    i = 0;
  for (const m of found) {
    if (m.at < i) continue;
    const end = m.at + m.phrase.length;
    const num = m.n === undefined ? "" : `<span class="num ${m.cls}"><b>${m.n}</b></span>`;
    out += `${esc(text.slice(i, m.at))}<mark class="${m.cls}">${esc(text.slice(m.at, end))}</mark>${num}`;
    i = end;
  }
  return out + esc(text.slice(i));
}

const LABEL = { hit: "you said it", partial: "partly", missed: "missed" } as const;
const RATING = ["", "Again", "Hard", "Good", "Easy"];
const BY = { endpoint: "your endpoint", claude: "Claude", none: "" } as const;

/** The judgement as HTML, for the card's #judged box. */
export function judgementView(
  back: string,
  said: string,
  phrases: string[],
  j: Judgement,
  step: Step,
): string {
  const onBack = highlight(
    back,
    phrases.map((p, i) => ({ phrase: p, cls: j.points[i] ?? "missed", n: i + 1 })),
  );
  const onSaid = highlight(said, [
    ...j.spans.map((s, i) => ({ phrase: s ?? "", cls: "right", n: i + 1 })),
    { phrase: j.wrongSpan ?? "", cls: "wrong" },
  ]);
  const hits = j.points.filter((p) => p === "hit").length;
  const list = phrases
    .map((p, i) => {
      const v = j.points[i] ?? "missed";
      return `<li class="${v}"><span class="num ${v}"><b>${i + 1}</b></span> ${esc(p)} <span class="sub">${LABEL[v]}</span></li>`;
    })
    .join("");
  const notes = [
    `${hits} of ${phrases.length} key point${phrases.length === 1 ? "" : "s"}`,
    j.wrong ? "something wrong" : "",
    j.hedged ? "you sounded unsure" : "",
  ].filter(Boolean);
  return `<div class="judge-note sub">Judged by ${BY[step]}: ${notes.join(", ")}. Suggests <b>${RATING[j.rating]}</b>.</div>
    <div class="judge-face"><div class="judge-label">The back</div><div class="judge-text">${onBack}</div></div>
    <div class="judge-face"><div class="judge-label">What you said</div><div class="judge-text">${onSaid}</div></div>
    <ol class="judge-points">${list}</ol>`;
}
