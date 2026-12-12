// Progress is an append-only log of review events, replayed through FSRS. Immutable events mean merging two
// devices is a union, not conflict resolution, and they are what an FSRS parameter optimiser trains on.
// The library never stores the log: a host saves `schedule.log` whenever the schedule fires `change`.
import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  State,
  type Card as FsrsCard,
  type FSRS,
  type FSRSParameters,
  type Grade,
} from "ts-fsrs";
import { must } from "./must.ts";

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

const DAY = 86_400_000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
/** Whether a value is a review event; anything else in a log is dropped. */
export const isReviewEvent = (v: unknown): v is ReviewEvent =>
  Array.isArray(v) &&
  v.length === 3 &&
  typeof v[0] === "string" &&
  typeof v[1] === "number" &&
  typeof v[2] === "number";
/** The review events under `key` of a JSON value (the value itself when `key` is omitted); anything malformed is
 *  dropped. */
export const eventsAt = (body: unknown, key?: string): ReviewEvent[] => {
  const list = key === undefined ? body : isObj(body) ? body[key] : undefined;
  return Array.isArray(list) ? list.filter(isReviewEvent) : [];
};

/** Add `events` to `log` in place, skipping any already there (an event's identity is its content), and keep it in
 *  time order. Returns how many were new. */
export function mergeEvents(log: ReviewEvent[], events: readonly ReviewEvent[]): number {
  const seen = new Set(log.map((e) => e.join("|")));
  let added = 0;
  for (const e of events)
    if (!seen.has(e.join("|"))) {
      seen.add(e.join("|"));
      log.push(e);
      added++;
    }
  if (added) log.sort((a, b) => a[1] - b[1]);
  return added;
}

/**
 * The FSRS settings a goal adds for a review made at `ts`: until the goal's time, FSRS is asked for the goal's
 * retention and no interval may run past that time (the longest is the whole days left, at least 1). From then on,
 * nothing: the schedule's own settings again.
 */
export function goalSettings(ts: number, goal?: Goal): FsrsSettings {
  if (!goal || !(goal.by > ts)) return {};
  return {
    request_retention: goal.retention,
    maximum_interval: Math.max(1, Math.floor((goal.by - ts) / DAY)),
  };
}

const schedulers = new Map<string, FSRS>();
function schedulerFor(settings: FsrsSettings): FSRS {
  const key = JSON.stringify(settings);
  let s = schedulers.get(key);
  if (!s) schedulers.set(key, (s = fsrs(generatorParameters(settings))));
  return s;
}

/** The FSRS settings for a review made at `ts`: fuzz on (as Ingrain always had it), then the host's settings, then
 *  the goal's while it is ahead. */
export type SettingsAt = (ts: number) => FsrsSettings;
export const settingsAt =
  (fsrsSettings: FsrsSettings | SettingsAt = {}, goal?: Goal): SettingsAt =>
  (ts) => ({
    enable_fuzz: true,
    ...(typeof fsrsSettings === "function" ? fsrsSettings(ts) : fsrsSettings),
    ...goalSettings(ts, goal),
  });

/** Fold a log into each item's current FSRS state. Each review is scheduled with the settings in force when it was
 *  made, so a state never shifts just because time passed. */
export function replay(
  log: readonly ReviewEvent[],
  fsrsSettings?: FsrsSettings | SettingsAt,
  goal?: Goal,
): Map<string, FsrsCard> {
  const settings = settingsAt(fsrsSettings, goal);
  const byItem = new Map<string, FsrsCard>();
  for (const [id, ts, rating] of log) {
    const prev: FsrsCard = byItem.get(id) ?? createEmptyCard(new Date(ts));
    let card = schedulerFor(settings(ts)).next(prev, new Date(ts), rating).card;
    // ts-fsrs keeps Hard < Good < Easy by pushing past maximum_interval, so the goal's time is enforced here too.
    if (goal && goal.by > ts && +card.due > goal.by)
      card = { ...card, due: new Date(goal.by), scheduled_days: Math.floor((goal.by - ts) / DAY) };
    byItem.set(id, card);
  }
  return byItem;
}

/** Whether an item's state says it is due at `now`. */
export const isDue = (state: FsrsCard | undefined, now: number): boolean =>
  !!state && state.due.getTime() <= now;

/** The next item to study: due ones first (most overdue leads), then unseen ones by weight; null when nothing is. */
export function pickNext<T extends Item>(
  items: readonly T[],
  states: Map<string, FsrsCard>,
  now: number,
): T | null {
  const due = items
    .filter((c) => isDue(states.get(c.id), now))
    .toSorted((a, b) => +must(states.get(a.id)).due - +must(states.get(b.id)).due);
  if (due[0]) return due[0];
  const fresh = items
    .filter((c) => !states.has(c.id))
    .toSorted((a, b) => (b.weight ?? 1) - (a.weight ?? 1));
  return fresh[0] ?? null;
}

/** The retention overview's rows, from never seen to solid for months, each with the test for a state in it. */
export const BUCKETS: readonly (readonly [
  label: string,
  has: (s: FsrsCard | undefined) => boolean,
])[] = [
  ["never seen", (s) => !s],
  ["learning", (s) => !!s && s.state !== State.Review],
  ["< 1 day", (s) => must(s).scheduled_days < 1],
  ["1–7 days", (s) => must(s).scheduled_days < 7],
  ["1–4 weeks", (s) => must(s).scheduled_days < 30],
  ["1–6 months", (s) => must(s).scheduled_days < 180],
  ["6 months +", () => true],
];
/** The index of the first {@link BUCKETS} row a state belongs in. */
export const bucketOf = (state: FsrsCard | undefined): number =>
  BUCKETS.findIndex(([, has]) => has(state));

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
export class Schedule extends EventTarget {
  readonly #log: ReviewEvent[];
  /** ts-fsrs settings; change them any time. */
  fsrs: FsrsSettings | SettingsAt | undefined;
  /** The goal being studied for, if any; change it any time. */
  goal: Goal | undefined;

  constructor(opts: ScheduleOptions = {}) {
    super();
    this.#log = eventsAt(opts.log ?? []).toSorted((a, b) => a[1] - b[1]);
    this.fsrs = opts.fsrs;
    this.goal = opts.goal;
  }

  /** Every review, oldest first. Save it on `change`. */
  get log(): readonly ReviewEvent[] {
    return this.#log;
  }

  /** Each reviewed item's FSRS state. */
  states(): Map<string, FsrsCard> {
    return replay(this.#log, this.fsrs, this.goal);
  }

  /** The next of `items` to study, or null when none is due or new. */
  next<T extends Item>(items: readonly T[], now = Date.now()): T | null {
    return pickNext(items, this.states(), now);
  }

  /** Record a review. */
  review(itemId: string, rating: Grade, now = Date.now()): ReviewEvent {
    const event: ReviewEvent = [itemId, now, rating];
    this.#log.push(event);
    this.#changed([event]);
    return event;
  }

  /** Add reviews from elsewhere (another device, an import); returns how many were new. */
  merge(events: readonly ReviewEvent[]): number {
    const before = new Set(this.#log);
    const added = mergeEvents(this.#log, events);
    if (added) this.#changed(this.#log.filter((e) => !before.has(e)));
    return added;
  }

  /** How many items were first reviewed at or after `since`. */
  introducedSince(since: number): number {
    const first = new Map<string, number>();
    for (const [id, ts] of this.#log) if (!first.has(id)) first.set(id, ts);
    return [...first.values()].filter((ts) => ts >= since).length;
  }

  #changed(added: ReviewEvent[]) {
    this.dispatchEvent(new CustomEvent("change", { detail: { log: this.#log, added } }));
  }
}
