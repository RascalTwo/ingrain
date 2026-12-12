// The deck format: templates and notes, and the cards they make. Pure data and functions, no DOM.
import { must } from "./must.ts";

/** How a note is shown: HTML with `{{field}}` slots for the front and the back. */
export interface Template {
  id: string;
  name: string;
  front: string;
  back: string;
  /** The field the learner says or types. */
  answerField: string;
  /** Fields a note needs for this template to make a card from it. */
  requires: string[];
  /** A pick card: instead of typing, choose the note whose `pick` field (an image URL) is right. */
  pick?: string;
}
/** One thing to learn, with fields. */
export interface Note {
  id: string;
  /** Higher is introduced sooner. Default 1. */
  weight?: number;
  tags?: string[];
  fields: Record<string, string>;
  /** Note ids that are easy to confuse with this one, best first: a pick card's wrong options. */
  similar?: string[];
}
/** A deck: its `id` keys its review history, so keep it stable. */
export interface Deck {
  id: string;
  name: string;
  templates: Template[];
  notes: Note[];
  /** Tags studied by default (the Ingrain app filters to them on open). */
  defaultTags?: string[];
}
/** A note shown through a template. Its id, `<note>::<template>`, is what the review log records. */
export interface Card {
  id: string;
  note: Note;
  tpl: Template;
  weight: number;
}

// JSON from storage, the network and files is `unknown` until a guard has looked at it.
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isStrArr = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === "string");
const isTemplate = (v: unknown): v is Template =>
  isObj(v) &&
  ["id", "name", "front", "back", "answerField"].every((k) => typeof v[k] === "string") &&
  isStrArr(v["requires"]) &&
  (v["pick"] === undefined || typeof v["pick"] === "string");
const isNote = (v: unknown): v is Note =>
  isObj(v) &&
  typeof v["id"] === "string" &&
  isObj(v["fields"]) &&
  (v["weight"] === undefined || typeof v["weight"] === "number") &&
  (v["tags"] === undefined || isStrArr(v["tags"])) &&
  (v["similar"] === undefined || isStrArr(v["similar"]));
/** Whether a parsed JSON value is a deck. */
export const isDeck = (v: unknown): v is Deck =>
  isObj(v) &&
  typeof v["id"] === "string" &&
  typeof v["name"] === "string" &&
  Array.isArray(v["templates"]) &&
  v["templates"].every(isTemplate) &&
  Array.isArray(v["notes"]) &&
  v["notes"].every(isNote) &&
  (v["defaultTags"] === undefined || isStrArr(v["defaultTags"]));

/** Every card a deck makes: one per (note × template) whose `requires` the note's fields satisfy.
 *  That is how photo-less people keep text cards. */
export const buildCards = (d: Deck): Card[] =>
  d.notes.flatMap((note) =>
    d.templates
      .filter((t) => t.requires.every((f) => note.fields[f]))
      .map((t) => ({ id: `${note.id}::${t.id}`, note, tpl: t, weight: note.weight ?? 1 })),
  );

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
/** Escape text for HTML, attributes included. */
export const esc = (s: unknown): string =>
  String(s).replaceAll(/[&<>"']/gu, (c) => must(ENTITIES[c]));

/** Fill a template's `{{field}}` slots. Templates are HTML authored by the deck (trusted); field values are
 *  escaped, since a deck you were handed is not. */
export const render = (tplStr: string, fields: Record<string, string>): string =>
  tplStr.replaceAll(/\{\{(\w+)\}\}/gu, (_: string, f: string) => esc(fields[f] ?? ""));

/** Every answer a template can have among `cards`: the closed set the matcher ranks against. */
export const answersFor = (cards: Card[], tpl: Template): string[] => [
  ...new Set(
    cards
      .filter((c) => c.tpl.id === tpl.id)
      .flatMap((c) => {
        const a = c.note.fields[tpl.answerField];
        return a ? [a] : [];
      }),
  ),
];

/** A pick card's options, shuffled: the right note plus wrong ones, the note's `similar` list first, then random,
 *  all from `cards` (the cards in play), so a filtered deck never offers someone filtered out. */
export function pickChoices(note: Note, field: string, cards: Card[], count = 4): Note[] {
  const pool = new Map(
    cards
      .filter((c) => c.note.fields[field] && c.note.id !== note.id)
      .map((c) => [c.note.id, c.note]),
  );
  const wrong = (note.similar ?? []).flatMap((id) => pool.get(id) ?? []).slice(0, count - 1);
  const rest = [...pool.values()]
    .filter((n) => !wrong.includes(n))
    .toSorted(() => Math.random() - 0.5);
  return [note, ...wrong, ...rest].slice(0, count).toSorted(() => Math.random() - 0.5);
}
