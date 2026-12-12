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
/** Whether a parsed JSON value is a deck. */
export declare const isDeck: (v: unknown) => v is Deck;
/** Every card a deck makes: one per (note × template) whose `requires` the note's fields satisfy.
 *  That is how photo-less people keep text cards. */
export declare const buildCards: (d: Deck) => Card[];
/** Escape text for HTML, attributes included. */
export declare const esc: (s: unknown) => string;
/** Fill a template's `{{field}}` slots. Templates are HTML authored by the deck (trusted); field values are
 *  escaped, since a deck you were handed is not. */
export declare const render: (tplStr: string, fields: Record<string, string>) => string;
/** Every answer a template can have among `cards`: the closed set the matcher ranks against. */
export declare const answersFor: (cards: Card[], tpl: Template) => string[];
/** A pick card's options, shuffled: the right note plus wrong ones, the note's `similar` list first, then random,
 *  all from `cards` (the cards in play), so a filtered deck never offers someone filtered out. */
export declare function pickChoices(note: Note, field: string, cards: Card[], count?: number): Note[];
