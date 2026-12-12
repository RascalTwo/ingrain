import { type Card as FsrsCard, type FSRSParameters, type Grade } from "ts-fsrs";
export { Rating, State, type Card as FsrsCard, type Grade } from "ts-fsrs";
/** One review: which item, when (ms since the epoch), and the rating (1 Again, 2 Hard, 3 Good, 4 Easy). */
export type ReviewEvent = [itemId: string, ts: number, rating: Grade];
/** Anything the scheduler can schedule: a card, or a skill the host serves questions for. */
export interface Item {
    id: string;
    /** Higher is introduced sooner. Default 1. */
    weight?: number;
}
/** A goal: retain this share of what you study by this time. */
export interface Goal {
    /** The share to retain, between 0 and 1 (FSRS's default request is 0.9). */
    retention: number;
    /** When, in ms since the epoch (`Date.parse("2027-03-01T09:00")`). */
    by: number;
}
/** Any of ts-fsrs's settings (`request_retention`, `maximum_interval`, `w`, `learning_steps`, …), passed through. */
export type FsrsSettings = Partial<FSRSParameters>;
/** Whether a value is a review event; anything else in a log is dropped. */
export declare const isReviewEvent: (v: unknown) => v is ReviewEvent;
/** The review events under `key` of a JSON value (the value itself when `key` is omitted); anything malformed is
 *  dropped. */
export declare const eventsAt: (body: unknown, key?: string) => ReviewEvent[];
/** Add `events` to `log` in place, skipping any already there (an event's identity is its content), and keep it in
 *  time order. Returns how many were new. */
export declare function mergeEvents(log: ReviewEvent[], events: readonly ReviewEvent[]): number;
/**
 * The FSRS settings a goal adds for a review made at `ts`: until the goal's time, FSRS is asked for the goal's
 * retention and no interval may run past that time (the longest is the whole days left, at least 1). From then on,
 * nothing: the schedule's own settings again.
 */
export declare function goalSettings(ts: number, goal?: Goal): FsrsSettings;
/** The FSRS settings for a review made at `ts`: fuzz on (as Ingrain always had it), then the host's settings, then
 *  the goal's while it is ahead. */
export type SettingsAt = (ts: number) => FsrsSettings;
export declare const settingsAt: (fsrsSettings?: FsrsSettings | SettingsAt, goal?: Goal) => SettingsAt;
/** Fold a log into each item's current FSRS state. Each review is scheduled with the settings in force when it was
 *  made, so a state never shifts just because time passed. */
export declare function replay(log: readonly ReviewEvent[], fsrsSettings?: FsrsSettings | SettingsAt, goal?: Goal): Map<string, FsrsCard>;
/** Whether an item's state says it is due at `now`. */
export declare const isDue: (state: FsrsCard | undefined, now: number) => boolean;
/** The next item to study: due ones first (most overdue leads), then unseen ones by weight; null when nothing is. */
export declare function pickNext<T extends Item>(items: readonly T[], states: Map<string, FsrsCard>, now: number): T | null;
/** The retention overview's rows, from never seen to solid for months, each with the test for a state in it. */
export declare const BUCKETS: readonly (readonly [
    label: string,
    has: (s: FsrsCard | undefined) => boolean
])[];
/** The index of the first {@link BUCKETS} row a state belongs in. */
export declare const bucketOf: (state: FsrsCard | undefined) => number;
export interface ScheduleOptions {
    /** The review log to start from, as the host saved it. Malformed events are dropped. */
    log?: readonly unknown[];
    /** ts-fsrs settings, or a function giving them for a review's time (for anything time-dependent). */
    fsrs?: FsrsSettings | SettingsAt;
    goal?: Goal;
}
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
export declare class Schedule extends EventTarget {
    #private;
    /** ts-fsrs settings; change them any time. */
    fsrs: FsrsSettings | SettingsAt | undefined;
    /** The goal being studied for, if any; change it any time. */
    goal: Goal | undefined;
    constructor(opts?: ScheduleOptions);
    /** Every review, oldest first. Save it on `change`. */
    get log(): readonly ReviewEvent[];
    /** Each reviewed item's FSRS state. */
    states(): Map<string, FsrsCard>;
    /** The next of `items` to study, or null when none is due or new. */
    next<T extends Item>(items: readonly T[], now?: number): T | null;
    /** Record a review. */
    review(itemId: string, rating: Grade, now?: number): ReviewEvent;
    /** Add reviews from elsewhere (another device, an import); returns how many were new. */
    merge(events: readonly ReviewEvent[]): number;
    /** How many items were first reviewed at or after `since`. */
    introducedSince(since: number): number;
}
