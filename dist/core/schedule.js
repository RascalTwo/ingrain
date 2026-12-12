// Progress is an append-only log of review events, replayed through FSRS. Immutable events mean merging two
// devices is a union, not conflict resolution, and they are what an FSRS parameter optimiser trains on.
// The library never stores the log: a host saves `schedule.log` whenever the schedule fires `change`.
import { createEmptyCard, fsrs, generatorParameters, State, } from "ts-fsrs";
import { must } from "./must.js";
export { Rating, State } from "ts-fsrs";
const DAY = 86_400_000;
const isObj = (v) => typeof v === "object" && v !== null;
/** Whether a value is a review event; anything else in a log is dropped. */
export const isReviewEvent = (v) => Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === "string" &&
    typeof v[1] === "number" &&
    typeof v[2] === "number";
/** The review events under `key` of a JSON value (the value itself when `key` is omitted); anything malformed is
 *  dropped. */
export const eventsAt = (body, key) => {
    const list = key === undefined ? body : isObj(body) ? body[key] : undefined;
    return Array.isArray(list) ? list.filter(isReviewEvent) : [];
};
/** Add `events` to `log` in place, skipping any already there (an event's identity is its content), and keep it in
 *  time order. Returns how many were new. */
export function mergeEvents(log, events) {
    const seen = new Set(log.map((e) => e.join("|")));
    let added = 0;
    for (const e of events)
        if (!seen.has(e.join("|"))) {
            seen.add(e.join("|"));
            log.push(e);
            added++;
        }
    if (added)
        log.sort((a, b) => a[1] - b[1]);
    return added;
}
/**
 * The FSRS settings a goal adds for a review made at `ts`: until the goal's time, FSRS is asked for the goal's
 * retention and no interval may run past that time (the longest is the whole days left, at least 1). From then on,
 * nothing: the schedule's own settings again.
 */
export function goalSettings(ts, goal) {
    if (!goal || !(goal.by > ts))
        return {};
    return {
        request_retention: goal.retention,
        maximum_interval: Math.max(1, Math.floor((goal.by - ts) / DAY)),
    };
}
const schedulers = new Map();
function schedulerFor(settings) {
    const key = JSON.stringify(settings);
    let s = schedulers.get(key);
    if (!s)
        schedulers.set(key, (s = fsrs(generatorParameters(settings))));
    return s;
}
export const settingsAt = (fsrsSettings = {}, goal) => (ts) => ({
    enable_fuzz: true,
    ...(typeof fsrsSettings === "function" ? fsrsSettings(ts) : fsrsSettings),
    ...goalSettings(ts, goal),
});
/** Fold a log into each item's current FSRS state. Each review is scheduled with the settings in force when it was
 *  made, so a state never shifts just because time passed. */
export function replay(log, fsrsSettings, goal) {
    const settings = settingsAt(fsrsSettings, goal);
    const byItem = new Map();
    for (const [id, ts, rating] of log) {
        const prev = byItem.get(id) ?? createEmptyCard(new Date(ts));
        let card = schedulerFor(settings(ts)).next(prev, new Date(ts), rating).card;
        // ts-fsrs keeps Hard < Good < Easy by pushing past maximum_interval, so the goal's time is enforced here too.
        if (goal && goal.by > ts && +card.due > goal.by)
            card = { ...card, due: new Date(goal.by), scheduled_days: Math.floor((goal.by - ts) / DAY) };
        byItem.set(id, card);
    }
    return byItem;
}
/** Whether an item's state says it is due at `now`. */
export const isDue = (state, now) => !!state && state.due.getTime() <= now;
/** The next item to study: due ones first (most overdue leads), then unseen ones by weight; null when nothing is. */
export function pickNext(items, states, now) {
    const due = items
        .filter((c) => isDue(states.get(c.id), now))
        .toSorted((a, b) => +must(states.get(a.id)).due - +must(states.get(b.id)).due);
    if (due[0])
        return due[0];
    const fresh = items
        .filter((c) => !states.has(c.id))
        .toSorted((a, b) => (b.weight ?? 1) - (a.weight ?? 1));
    return fresh[0] ?? null;
}
/** The retention overview's rows, from never seen to solid for months, each with the test for a state in it. */
export const BUCKETS = [
    ["never seen", (s) => !s],
    ["learning", (s) => !!s && s.state !== State.Review],
    ["< 1 day", (s) => must(s).scheduled_days < 1],
    ["1–7 days", (s) => must(s).scheduled_days < 7],
    ["1–4 weeks", (s) => must(s).scheduled_days < 30],
    ["1–6 months", (s) => must(s).scheduled_days < 180],
    ["6 months +", () => true],
];
/** The index of the first {@link BUCKETS} row a state belongs in. */
export const bucketOf = (state) => BUCKETS.findIndex(([, has]) => has(state));
/**
 * One learner's schedule over one review log. Events: `change` (the log grew: save `schedule.log`; `detail` is
 * `{ log, added }`).
 *
 * ```ts
 * const log = JSON.parse(localStorage.getItem("log") ?? "[]");
 * const schedule = new Schedule({ log, goal: { retention: 0.95, by: Date.parse("2027-03-01T09:00") } });
 * schedule.addEventListener("change", () => localStorage.setItem("log", JSON.stringify(schedule.log)));
 * const item = schedule.next(items);   // cards, skills: anything with an id
 * schedule.review(item.id, Rating.Good);
 * ```
 */
export class Schedule extends EventTarget {
    #log;
    /** ts-fsrs settings; change them any time. */
    fsrs;
    /** The goal being studied for, if any; change it any time. */
    goal;
    constructor(opts = {}) {
        super();
        this.#log = eventsAt(opts.log ?? []).toSorted((a, b) => a[1] - b[1]);
        this.fsrs = opts.fsrs;
        this.goal = opts.goal;
    }
    /** Every review, oldest first. Save it on `change`. */
    get log() {
        return this.#log;
    }
    /** Each reviewed item's FSRS state. */
    states() {
        return replay(this.#log, this.fsrs, this.goal);
    }
    /** The next of `items` to study, or null when none is due or new. */
    next(items, now = Date.now()) {
        return pickNext(items, this.states(), now);
    }
    /** Record a review. */
    review(itemId, rating, now = Date.now()) {
        const event = [itemId, now, rating];
        this.#log.push(event);
        this.#changed([event]);
        return event;
    }
    /** Add reviews from elsewhere (another device, an import); returns how many were new. */
    merge(events) {
        const before = new Set(this.#log);
        const added = mergeEvents(this.#log, events);
        if (added)
            this.#changed(this.#log.filter((e) => !before.has(e)));
        return added;
    }
    /** How many items were first reviewed at or after `since`. */
    introducedSince(since) {
        const first = new Map();
        for (const [id, ts] of this.#log)
            if (!first.has(id))
                first.set(id, ts);
        return [...first.values()].filter((ts) => ts >= since).length;
    }
    #changed(added) {
        this.dispatchEvent(new CustomEvent("change", { detail: { log: this.#log, added } }));
    }
}
//# sourceMappingURL=schedule.js.map