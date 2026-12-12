// The deck format: templates and notes, and the cards they make. Pure data and functions, no DOM.
import { must } from "./must.js";
// JSON from storage, the network and files is `unknown` until a guard has looked at it.
const isObj = (v) => typeof v === "object" && v !== null;
const isStrArr = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");
const isTemplate = (v) => isObj(v) &&
    ["id", "name", "front", "back", "answerField"].every((k) => typeof v[k] === "string") &&
    isStrArr(v["requires"]) &&
    (v["pick"] === undefined || typeof v["pick"] === "string");
const isNote = (v) => isObj(v) &&
    typeof v["id"] === "string" &&
    isObj(v["fields"]) &&
    (v["weight"] === undefined || typeof v["weight"] === "number") &&
    (v["tags"] === undefined || isStrArr(v["tags"])) &&
    (v["similar"] === undefined || isStrArr(v["similar"]));
/** Whether a parsed JSON value is a deck. */
export const isDeck = (v) => isObj(v) &&
    typeof v["id"] === "string" &&
    typeof v["name"] === "string" &&
    Array.isArray(v["templates"]) &&
    v["templates"].every(isTemplate) &&
    Array.isArray(v["notes"]) &&
    v["notes"].every(isNote) &&
    (v["defaultTags"] === undefined || isStrArr(v["defaultTags"]));
/** Every card a deck makes: one per (note × template) whose `requires` the note's fields satisfy.
 *  That is how photo-less people keep text cards. */
export const buildCards = (d) => d.notes.flatMap((note) => d.templates
    .filter((t) => t.requires.every((f) => note.fields[f]))
    .map((t) => ({ id: `${note.id}::${t.id}`, note, tpl: t, weight: note.weight ?? 1 })));
const ENTITIES = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
};
/** Escape text for HTML, attributes included. */
export const esc = (s) => String(s).replaceAll(/[&<>"']/gu, (c) => must(ENTITIES[c]));
/** Fill a template's `{{field}}` slots. Templates are HTML authored by the deck (trusted); field values are
 *  escaped, since a deck you were handed is not. */
export const render = (tplStr, fields) => tplStr.replaceAll(/\{\{(\w+)\}\}/gu, (_, f) => esc(fields[f] ?? ""));
/** Every answer a template can have among `cards`: the closed set the matcher ranks against. */
export const answersFor = (cards, tpl) => [
    ...new Set(cards
        .filter((c) => c.tpl.id === tpl.id)
        .flatMap((c) => {
        const a = c.note.fields[tpl.answerField];
        return a ? [a] : [];
    })),
];
/** A pick card's options, shuffled: the right note plus wrong ones, the note's `similar` list first, then random,
 *  all from `cards` (the cards in play), so a filtered deck never offers someone filtered out. */
export function pickChoices(note, field, cards, count = 4) {
    const pool = new Map(cards
        .filter((c) => c.note.fields[field] && c.note.id !== note.id)
        .map((c) => [c.note.id, c.note]));
    const wrong = (note.similar ?? []).flatMap((id) => pool.get(id) ?? []).slice(0, count - 1);
    const rest = [...pool.values()]
        .filter((n) => !wrong.includes(n))
        .toSorted(() => Math.random() - 0.5);
    return [note, ...wrong, ...rest].slice(0, count).toSorted(() => Math.random() - 0.5);
}
//# sourceMappingURL=deck.js.map