// <ingrain-drill>: shows a card, takes a typed answer (or a pick of four), and grades it. It never stores anything:
// it records reviews on its Schedule, and the host saves `schedule.log` when the element fires `change`.
import { answersFor, buildCards, isDeck, pickChoices, render, esc, } from "../core/deck.js";
import { matches } from "../core/match.js";
import { Rating, Schedule } from "../core/schedule.js";
/**
 * The look. Every colour is a custom property, so a host re-skins the element with one rule
 * (`ingrain-drill { --ingrain-accent: hotpink }`); `::part(card | front | back | answer | rating | choice)` reaches
 * the rest. Text and font are inherited from the host page.
 */
export const theme = new CSSStyleSheet();
theme.replaceSync(`
  :host {
    --ingrain-border: #4b5561; --ingrain-panel: #8881; --ingrain-accent: #58a6ff; --ingrain-muted: #b7c0ca;
    --ingrain-right: #4ade80; --ingrain-wrong: #f87171; --ingrain-gap: 1rem;
    display: block;
  }
  :host([hidden]), .hidden { display: none !important; }
  .card { border: 1px solid var(--ingrain-border); border-radius: .8rem; padding: 1.5rem clamp(1rem, 4vw, 1.5rem);
          min-height: 20rem; display: flex; flex-direction: column; align-items: center; justify-content: center;
          gap: .8rem; text-align: center; }
  @media (max-width: 600px) { .card { min-height: 14rem; } }
  button { font: inherit; padding: .45rem .8rem; border-radius: .4rem; cursor: pointer; color: inherit;
           border: 1px solid var(--ingrain-border); background: var(--ingrain-panel); }
  button:hover { filter: brightness(1.25); }
  button[aria-pressed="true"] { outline: 2px solid var(--ingrain-accent); }
  .row { display: flex; gap: var(--ingrain-gap); align-items: center; flex-wrap: wrap; justify-content: center; }
  .prompt { font-size: 1.8rem; font-weight: 600; }
  .answer { font-size: 2rem; font-weight: 700; }
  .hooks, .sub, .hint { color: var(--ingrain-muted); font-size: .95rem; }
  .hint { min-height: 1.2em; }
  .hint kbd { font: inherit; border: 1px solid var(--ingrain-border); border-radius: .25rem; padding: 0 .3rem; }
  #answer { font: inherit; font-size: 1.2rem; padding: .5rem .7rem; width: min(24rem, 90vw); max-width: 100%;
            box-sizing: border-box; border-radius: .4rem; border: 1px solid var(--ingrain-border);
            background: var(--ingrain-panel); color: inherit; text-align: center; }
  #answer::placeholder { color: var(--ingrain-muted); }
  #answer:focus::placeholder { color: transparent; }
  #answer:focus-visible { outline: 2px solid color-mix(in srgb, var(--ingrain-accent) 60%, transparent);
                          outline-offset: 1px; }
  .verdict.right { color: var(--ingrain-right); }
  .verdict.wrong { color: var(--ingrain-wrong); }
  .portrait { width: 260px; height: 260px; object-fit: cover; border-radius: .6rem; background: #8882; }
  .choices { display: grid; grid-template-columns: repeat(4, 1fr); gap: .6rem; width: 100%; }
  .choice { position: relative; padding: .25rem; border: 3px solid transparent; border-radius: .8rem;
            background: none; }
  .choice .portrait { width: 100%; height: auto; aspect-ratio: 1; }
  .choice kbd { position: absolute; top: .5rem; left: .5rem; }
  .choice.right { border-color: var(--ingrain-right); }
  .choice.wrong { border-color: var(--ingrain-wrong); }
`);
const SHELL = `
  <div class="card" part="card">
    <div id="front" part="front"></div>
    <div id="back" part="back" class="hidden"></div>
    <div id="verdict" class="verdict"></div>
    <slot name="judged"></slot>
    <input id="answer" part="answer" placeholder="Your answer (Enter to reveal)" aria-label="Your answer"
           autocomplete="off" autocapitalize="off" spellcheck="false">
    <div class="hint" id="hint"></div>
    <div class="row" id="rating" part="rating"></div>
  </div>`;
const DONE = `<slot name="done"><div class="prompt">Nothing due 🎉</div>
  <div class="sub">Every card in play is seen and none is due yet. Come back when one is.</div></slot>`;
const RATINGS = [
    ["Again", Rating.Again],
    ["Hard", Rating.Hard],
    ["Good", Rating.Good],
    ["Easy", Rating.Easy],
];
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
export class IngrainDrill extends HTMLElement {
    static observedAttributes = ["src"];
    #root = this.attachShadow({ mode: "open" });
    #deck = null;
    #cards = [];
    #schedule = new Schedule();
    #listening = new AbortController();
    #current = null;
    #revealed = false;
    #choices = [];
    #candidates = [];
    #refresh = false;
    constructor() {
        super();
        this.#root.adoptedStyleSheets = [theme];
        this.#root.innerHTML = SHELL;
        this.#listen();
        this.#$("answer").addEventListener("keydown", (e) => {
            if (e.key !== "Enter")
                return;
            e.preventDefault(); // or this same Enter also presses the rating button reveal() just focused
            if (this.#revealed)
                this.#grade(Rating.Good);
            else
                this.#reveal(this.#$("answer").value);
        });
        this.#$("rating").addEventListener("keydown", (e) => {
            const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
            if (!step)
                return;
            e.preventDefault();
            const buttons = [...this.#$("rating").querySelectorAll("button")];
            const i = buttons.indexOf(this.#root.activeElement);
            buttons[Math.min(buttons.length - 1, Math.max(0, i + step))]?.focus();
        });
    }
    connectedCallback() {
        document.addEventListener("keydown", this.#onKey);
    }
    disconnectedCallback() {
        document.removeEventListener("keydown", this.#onKey);
    }
    attributeChangedCallback(_name, _old, src) {
        if (!src)
            return;
        fetch(src)
            .then(async (r) => {
            const got = await r.json();
            if (!isDeck(got))
                throw new TypeError(`${src} is not a deck`);
            this.deck = got;
        })
            .catch((e) => {
            this.#$("front").textContent =
                `Couldn't load the deck: ${e instanceof Error ? e.message : String(e)}`;
            this.#fire("error", { message: String(e) });
        });
    }
    /** The deck being drilled. Setting it puts every card it makes in play. */
    get deck() {
        return this.#deck;
    }
    set deck(d) {
        this.#deck = d;
        this.#cards = d ? buildCards(d) : [];
        this.#soon();
    }
    /** The cards in play. Narrow it to a subset of `buildCards(deck)` to filter. */
    get cards() {
        return this.#cards;
    }
    set cards(c) {
        this.#cards = c;
        this.#soon();
    }
    /** Where reviews are recorded. Give each deck its own, built from the log you saved. */
    get schedule() {
        return this.#schedule;
    }
    set schedule(s) {
        this.#schedule = s;
        this.#listen();
        this.#soon();
    }
    /** The card on screen, or null when nothing is due. */
    get card() {
        return this.#current;
    }
    /** Whether the card on screen has been answered and is waiting for a rating. */
    get revealed() {
        return this.#revealed;
    }
    /** Replace the matcher's suggestion with a judge's: clear its verdict and move the highlight (and Enter) to
     *  `rating`. Does nothing, and returns false, once `cardId` is no longer the card waiting for a rating. */
    suggest(cardId, rating) {
        if (!this.#revealed || this.#current?.id !== cardId)
            return false;
        this.#$("verdict").textContent = "";
        const buttons = [...this.#$("rating").querySelectorAll("button")];
        buttons.forEach((b, i) => {
            if (i === rating - 1)
                b.setAttribute("aria-pressed", "true");
            else
                b.removeAttribute("aria-pressed");
        });
        buttons[rating - 1]?.focus();
        return true;
    }
    /** Show the next card now (after the host changed the schedule's log or settings, say). */
    next() {
        this.#refresh = false;
        const next = this.#deck ? this.#schedule.next(this.#cards) : null;
        if (next)
            this.#show(next);
        else if (this.#deck)
            this.#done();
    }
    #listen() {
        this.#listening.abort();
        this.#listening = new AbortController();
        this.#schedule.addEventListener("change", (e) => this.#fire("change", e.detail), { signal: this.#listening.signal });
    }
    /** Several setters in a row (deck, then schedule, then cards) show one card, not three. */
    #soon() {
        if (this.#refresh)
            return;
        this.#refresh = true;
        queueMicrotask(() => {
            if (this.#refresh)
                this.next();
        });
    }
    #$(id) {
        return this.#root.getElementById(id);
    }
    #fire(type, detail) {
        this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
    }
    #show(card) {
        this.#current = card;
        this.#revealed = false;
        this.#candidates = answersFor(this.#cards, card.tpl);
        this.#$("front").innerHTML = render(card.tpl.front, card.note.fields);
        this.#$("back").innerHTML = render(card.tpl.back, card.note.fields);
        this.#$("back").classList.add("hidden");
        this.#choices = card.tpl.pick ? pickChoices(card.note, card.tpl.pick, this.#cards) : [];
        if (card.tpl.pick)
            this.#$("front").append(this.#choiceGrid(card.tpl.pick));
        this.#$("verdict").textContent = "";
        this.#$("verdict").className = "verdict";
        this.#$("answer").value = "";
        this.#$("rating").innerHTML = "";
        this.#$("answer").classList.toggle("hidden", this.#choices.length > 0);
        if (this.#choices.length === 0)
            this.#$("answer").focus();
        this.#hint();
        this.#fire("shown", { card, front: this.#$("front").textContent.trim() });
    }
    #choiceGrid(field) {
        const grid = document.createElement("div");
        grid.className = "choices";
        this.#choices.forEach((n, i) => {
            const b = document.createElement("button");
            b.className = "choice";
            b.part.add("choice");
            b.dataset["vizId"] = `choice-${i + 1}`;
            b.dataset["label"] = `Choose option ${i + 1}`;
            b.innerHTML = `<img class="portrait" src="${esc(n.fields[field] ?? "")}" alt="Option ${i + 1}"><kbd>${i + 1}</kbd>`;
            b.addEventListener("click", () => this.#choose(i));
            grid.append(b);
        });
        return grid;
    }
    #onKey = (e) => {
        if (this.#revealed || this.#choices.length === 0 || !/^[1-4]$/u.test(e.key))
            return;
        this.#choose(Number(e.key) - 1);
    };
    #choose(i) {
        const picked = this.#choices[i];
        const card = this.#current;
        if (this.#revealed || !card || !picked)
            return;
        this.#root.querySelectorAll(".choice").forEach((b, j) => {
            b.classList.toggle("right", this.#choices[j]?.id === card.note.id);
            b.classList.toggle("wrong", j === i && picked.id !== card.note.id);
        });
        this.#reveal((picked.fields[card.tpl.answerField] ?? "").trim(), picked.id === card.note.id);
    }
    #reveal(said, picked) {
        const card = this.#current;
        if (this.#revealed || !card)
            return;
        this.#revealed = true;
        const right = picked ?? matches(said, card.note.fields[card.tpl.answerField] ?? "", this.#candidates);
        this.#$("back").classList.remove("hidden");
        this.#$("answer").classList.add("hidden");
        if (said.trim()) {
            this.#$("verdict").textContent = right
                ? "✓ correct"
                : picked === undefined
                    ? `✗ you said “${said.trim()}”`
                    : `✗ that was ${said.trim()}`;
            this.#$("verdict").className = `verdict ${right ? "right" : "wrong"}`;
        }
        // Auto-graded, but never silently: every rating stays one click away.
        const suggest = right ? Rating.Good : Rating.Again;
        for (const [label, r] of RATINGS) {
            const b = document.createElement("button");
            b.textContent = label;
            b.dataset["vizId"] = `rate-${label.toLowerCase()}`;
            b.dataset["label"] = `Grade this card ${label}`;
            if (r === suggest)
                b.setAttribute("aria-pressed", "true");
            b.addEventListener("click", () => this.#grade(r));
            this.#$("rating").append(b);
        }
        // The answer box just hid, taking focus with it: hand it to the suggestion so Enter accepts it.
        this.#$("rating").querySelector('[aria-pressed="true"]')?.focus();
        this.#hint();
        this.#fire("reveal", { card, said, right, picked: picked !== undefined });
    }
    #grade(rating) {
        const card = this.#current;
        if (!card)
            return;
        const event = this.#schedule.review(card.id, rating);
        this.#fire("review", { card, rating, event });
        this.next();
    }
    #done() {
        this.#current = null;
        this.#choices = [];
        this.#$("front").innerHTML = DONE;
        this.#$("back").classList.add("hidden");
        this.#$("answer").classList.add("hidden");
        this.#$("rating").innerHTML = "";
        this.#$("verdict").textContent = "";
        this.#hint();
        this.#fire("done");
    }
    /** Says what to do right now: it differs by card kind and by whether the card is face-up. */
    #hint() {
        this.#$("hint").innerHTML = !this.#current
            ? ""
            : this.#revealed
                ? "How hard was that? Pick one — the highlighted button is the suggestion."
                : this.#choices.length > 0
                    ? "Click a face, or press <kbd>1</kbd>–<kbd>4</kbd>."
                    : "Type it and press <kbd>Enter</kbd>, or press <kbd>Enter</kbd> alone to give up.";
    }
}
//# sourceMappingURL=drill.js.map