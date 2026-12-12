import { type Card, type Deck } from "../core/deck.ts";
import { Schedule, type Grade } from "../core/schedule.ts";
/**
 * The look. Every colour is a custom property, so a host re-skins the element with one rule
 * (`ingrain-drill { --ingrain-accent: hotpink }`); `::part(card | front | back | answer | rating | choice)` reaches
 * the rest. Text and font are inherited from the host page.
 */
export declare const theme: CSSStyleSheet;
/**
 * A drill over one deck.
 *
 * - Attribute `src`: a deck JSON URL to load (or set `.deck`).
 * - Properties: `.deck`, `.schedule` (a core {@link Schedule}; one is made if none is given), `.cards` (the cards in
 *   play: every card of the deck unless the host narrows it, a tag filter for instance).
 * - Events (bubbling): `change` (the log grew: save `e.detail.log`), `shown` (`detail.card`, and `detail.front`,
 *   its front as text), `reveal` (the answer is in: `detail.card`, `detail.said`, `detail.right`, the matcher's
 *   verdict, and `detail.picked`, true for a pick card), `review` (`detail.card`, `detail.rating`, `detail.event`),
 *   `done` (nothing is due or new), `error` (`detail.message`).
 * - Slots: `done`, what to show when nothing is due; `judged`, anything the host shows under the verdict.
 * - A host with its own judge (the Ingrain app's AI judge) listens for `reveal` and calls `suggest()`; a host
 *   without one does nothing and the matcher's suggestion stands.
 */
export declare class IngrainDrill extends HTMLElement {
    #private;
    static readonly observedAttributes: string[];
    constructor();
    connectedCallback(): void;
    disconnectedCallback(): void;
    attributeChangedCallback(_name: string, _old: string | null, src: string | null): void;
    /** The deck being drilled. Setting it puts every card it makes in play. */
    get deck(): Deck | null;
    set deck(d: Deck | null);
    /** The cards in play. Narrow it to a subset of `buildCards(deck)` to filter. */
    get cards(): Card[];
    set cards(c: Card[]);
    /** Where reviews are recorded. Give each deck its own, built from the log you saved. */
    get schedule(): Schedule;
    set schedule(s: Schedule);
    /** The card on screen, or null when nothing is due. */
    get card(): Card | null;
    /** Whether the card on screen has been answered and is waiting for a rating. */
    get revealed(): boolean;
    /** Replace the matcher's suggestion with a judge's: clear its verdict and move the highlight (and Enter) to
     *  `rating`. Does nothing, and returns false, once `cardId` is no longer the card waiting for a rating. */
    suggest(cardId: string, rating: Grade): boolean;
    /** Show the next card now (after the host changed the schedule's log or settings, say). */
    next(): void;
}
