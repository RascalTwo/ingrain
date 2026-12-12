// The Ingrain app: one host of the library. The core schedules, <ingrain-drill> shows and grades; this page loads
// decks, saves each deck's review log in the browser, syncs it to the account, and holds the deck's goal.
import {
  accessToken,
  finishSignIn,
  loadConfig,
  signIn,
  signedIn,
  signOut,
  type Config,
} from "./auth.ts";
import {
  BUCKETS,
  bucketOf,
  buildCards,
  esc,
  eventsAt,
  isDeck,
  isDue,
  mergeEvents,
  Schedule,
  type Card,
  type Deck,
  type FsrsSettings,
  type Goal,
  type Note,
  type ReviewEvent,
} from "./core/index.ts";
import { must } from "./core/must.ts";
import "./element/index.ts";
import DEMO from "./demo-deck.json";

interface Recent {
  id: string;
  name: string;
  file: string | null;
  at: number;
}
/** A deck's settings, kept per deck in the browser and on the account: its goal and FSRS's own settings. */
interface DeckSettings {
  goal?: Goal;
  fsrs?: Pick<
    FsrsSettings,
    "request_retention" | "maximum_interval" | "enable_fuzz" | "learning_steps"
  >;
}

const $ = (s: string): HTMLElement => {
  const el = document.querySelector<HTMLElement>(s);
  if (!el) throw new Error(`missing element ${s}`);
  return el;
};
const $input = (s: string): HTMLInputElement => {
  const el = $(s);
  if (!(el instanceof HTMLInputElement)) throw new TypeError(`${s} is not an input`);
  return el;
};
/** Start async work nobody waits on; a failure is reported rather than lost. */
const fire = (work: Promise<unknown>): void => {
  work.catch((e: unknown) => console.error(e));
};
const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// JSON from storage, the network and files is `unknown` until a guard has looked at it.
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isRecent = (v: unknown): v is Recent =>
  isObj(v) &&
  typeof v["id"] === "string" &&
  typeof v["name"] === "string" &&
  (v["file"] === null || typeof v["file"] === "string") &&
  typeof v["at"] === "number";
const readRecents = (): Recent[] => {
  const list: unknown = JSON.parse(localStorage.getItem("ingrain:recents") ?? "[]");
  return Array.isArray(list) ? list.filter(isRecent) : [];
};
const isShare = (v: unknown): v is number => typeof v === "number" && v > 0 && v < 1;
/** A learning step as ts-fsrs takes it: minutes, hours or days. */
const STEP = /^\d+[mhd]$/u;
type Steps = NonNullable<FsrsSettings["learning_steps"]>;
const isSteps = (v: unknown): v is Steps =>
  Array.isArray(v) && v.every((s) => typeof s === "string" && STEP.test(s));
/** Settings from storage or the account, keeping only the fields that make sense. */
function toSettings(v: unknown): DeckSettings {
  const out: DeckSettings = {};
  if (!isObj(v)) return out;
  const g = v["goal"];
  if (isObj(g) && isShare(g["retention"]) && typeof g["by"] === "number")
    out.goal = { retention: g["retention"], by: g["by"] };
  const f = v["fsrs"];
  if (isObj(f)) {
    const fsrs: NonNullable<DeckSettings["fsrs"]> = {};
    if (isShare(f["request_retention"])) fsrs.request_retention = f["request_retention"];
    if (typeof f["maximum_interval"] === "number" && f["maximum_interval"] >= 1)
      fsrs.maximum_interval = Math.floor(f["maximum_interval"]);
    if (typeof f["enable_fuzz"] === "boolean") fsrs.enable_fuzz = f["enable_fuzz"];
    if (isSteps(f["learning_steps"])) fsrs.learning_steps = f["learning_steps"];
    if (Object.keys(fsrs).length > 0) out.fsrs = fsrs;
  }
  return out;
}

const drill = must(document.querySelector("ingrain-drill"), "<ingrain-drill>");
let deck: Deck & { __file?: string };
let allCards: Card[] = []; // every card the deck can produce
let schedule = new Schedule();
let settings: DeckSettings = {};

const logKey = (deckId: string) => `ingrain:${deckId}:log`;
const settingsKey = (deckId: string) => `ingrain:${deckId}:settings`;
const storedLog = (deckId: string): ReviewEvent[] => {
  try {
    return eventsAt(JSON.parse(localStorage.getItem(logKey(deckId)) ?? "[]"));
  } catch {
    return [];
  }
};

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

function refreshStatus() {
  const state = schedule.states();
  const now = Date.now();
  const due = drill.cards.filter((c) => isDue(state.get(c.id), now)).length;
  $("#status").textContent =
    `${drill.cards.length} cards · ${state.size} seen · ${due} due now · ${schedule.introducedSince(startOfToday())} new today`;
}

// ─── retention overview ──────────────────────────────────────────────────────
function drawBuckets() {
  const state = schedule.states();
  const groups = BUCKETS.map((): Card[] => []);
  for (const c of drill.cards) must(groups[bucketOf(state.get(c.id))]).push(c);
  const max = Math.max(1, ...groups.map((g) => g.length));

  $("#buckets").innerHTML = "";
  BUCKETS.forEach(([label], i) => {
    const group = must(groups[i]);
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.addEventListener("click", () => {
      $("#peek").textContent =
        group.length > 0
          ? group.map((c) => c.note.fields[c.tpl.answerField] ?? c.id).join(" · ")
          : "(empty)";
    });
    const bar = document.createElement("div");
    bar.className = "bucket-bar";
    bar.style.width = `${(group.length / max) * 100}%`;
    bar.dataset["vizId"] = `bucket-${i}`;
    bar.dataset["label"] = `${group.length} cards ${label}`;
    const n = document.createElement("span");
    n.textContent = String(group.length);
    $("#buckets").append(btn, bar, n);
  });
}

// ─── sync: signed in, your history follows your account ──────────────────────
// Signed out, history stays in this browser (Export/Import move it). Signed in, the log syncs to the server: push
// what is new, take back the union. Events are keyed by their content, so re-pushing is safe and the high-water
// mark can be sloppy without ever losing a review.
//
// The first time an account meets a deck in this browser, reviews made here while signed out are not pushed until
// the learner says so: "This browser has N reviews not in your account. Add them?" (they may be someone else's).
let config: Config | null = null;
const account = (): { email: string; user: string } | null => (config ? signedIn() : null);
const syncedKey = (deckId: string, user: string) => `ingrain:${deckId}:synced:${user}`;
const askedKey = (deckId: string, user: string) => `ingrain:${deckId}:asked:${user}`;

const syncSays = (m: string) => {
  $("#sync").textContent = m;
};
let syncTimer: ReturnType<typeof setTimeout> | undefined;

async function authed(path: string, init: RequestInit = {}): Promise<Response> {
  const token = config && (await accessToken(config));
  if (!token) throw new Error("signed out");
  const res = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

/** POST a batch of this deck's events; the account's whole log for the deck comes back. */
async function pushEvents(deckId: string, events: readonly ReviewEvent[]): Promise<ReviewEvent[]> {
  const res = await authed(`/api/decks/${encodeURIComponent(deckId)}/reviews`, {
    method: "POST",
    body: JSON.stringify({ events }),
  });
  return eventsAt(await res.json(), "events");
}

/** This browser's log for a deck: the live one for the open deck, the stored one for any other. */
const logOf = (deckId: string): readonly ReviewEvent[] =>
  deckId === deck.id ? schedule.log : storedLog(deckId);

/** Add the account's events to the deck's log in this browser; how many were new here. */
function takeUnion(deckId: string, events: ReviewEvent[]): number {
  // The learner may have switched decks while a request was in flight: file the answer under the deck it was asked for.
  if (deckId === deck.id) {
    const added = schedule.merge(events);
    if (added) drill.next();
    return added;
  }
  const mine = storedLog(deckId);
  const added = mergeEvents(mine, events);
  if (added) localStorage.setItem(logKey(deckId), JSON.stringify(mine));
  return added;
}

/** Ask once per account and deck whether this browser's own reviews join the account. */
function askToMerge(deckId: string, user: string, extra: number, newest: number): void {
  const row = $("#merge");
  row.replaceChildren();
  const q = document.createElement("span");
  q.textContent = `This browser has ${extra} review${extra === 1 ? "" : "s"} not in your account. Add them?`;
  const yes = document.createElement("button");
  yes.textContent = "Add them";
  const no = document.createElement("button");
  no.textContent = "Keep them here only";
  const answer = (add: boolean) => {
    localStorage.setItem(askedKey(deckId, user), add ? "added" : "kept");
    // Kept: everything up to now stays in this browser only; only newer reviews will be pushed.
    if (!add) localStorage.setItem(syncedKey(deckId, user), String(newest));
    row.replaceChildren();
    row.hidden = true;
    fire(syncNow());
  };
  yes.addEventListener("click", () => answer(true));
  no.addEventListener("click", () => answer(false));
  row.append(q, yes, no);
  row.hidden = false;
}

async function syncNow() {
  const who = account();
  if (!deck || !who) return;
  const asked = deck.id;
  try {
    if (!localStorage.getItem(askedKey(asked, who.user))) {
      syncSays("syncing…");
      const theirs = await pushEvents(asked, []);
      const held = new Set(theirs.map((e) => e.join("|")));
      const extra = logOf(asked).filter((e) => !held.has(e.join("|")));
      takeUnion(asked, theirs);
      if (extra.length) {
        syncSays("");
        askToMerge(asked, who.user, extra.length, Math.max(...extra.map((e) => e[1])));
        return;
      }
      localStorage.setItem(askedKey(asked, who.user), "nothing-to-add");
    }
    const mark = Number(localStorage.getItem(syncedKey(asked, who.user)) ?? 0);
    const fresh = logOf(asked).filter((e) => e[1] > mark);
    syncSays("syncing…");
    const added = takeUnion(asked, await pushEvents(asked, fresh));
    let newest = mark;
    for (const e of fresh) newest = Math.max(newest, e[1]);
    localStorage.setItem(syncedKey(asked, who.user), String(newest));
    syncSays(
      added
        ? `synced — pulled ${added} review${added === 1 ? "" : "s"} from another device`
        : "synced",
    );
  } catch (e) {
    // Never fatal. The log on this device is the source of truth until it is pushed; losing the server must not
    // cost a study session.
    syncSays(`offline — reviews are saved here and will sync later (${errMessage(e)})`);
    // "Later" has to mean something: retry, or reviews wait until the next grade or reload (and Safari evicts
    // storage after 7 days).
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => fire(syncNow()), 30000);
  }
}

/** Grading fires this; a burst of cards should cost one request, not twenty. */
function syncSoon() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => fire(syncNow()), 4000);
}

// ─── recents: what you have studied, and which file it came from ─────────────
// A page cannot reopen a file it was handed, so this is a reminder, not a link: it tells you which file to pick
// again on a machine that has your history but not your deck.
function remember(fileName: string | null | undefined) {
  const list = readRecents().filter((r) => r.id !== deck.id);
  list.unshift({ id: deck.id, name: deck.name, file: fileName ?? null, at: Date.now() });
  localStorage.setItem("ingrain:recents", JSON.stringify(list.slice(0, 12)));
  drawRecents();
}

function drawRecents() {
  const list = readRecents();
  $("#recents").innerHTML =
    list.length > 0
      ? "Studied before: " +
        list
          .map((r) => `${esc(r.name)}${r.file ? ` <span class="dim">(${esc(r.file)})</span>` : ""}`)
          .join(" · ")
      : "";
}

// ─── the goal: retain this much by then, plus FSRS's own settings ────────────
const pct = (share: number | undefined) =>
  share === undefined ? "" : String(Math.round(share * 100));
/** A time as a datetime-local input shows it, in the learner's time zone. */
const localInput = (ms: number) =>
  new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const goalSays = (m: string) => {
  $("#gSays").textContent = m;
};

/** Use these settings for the open deck: the schedule, the panel, and what the page shows. */
function applySettings(s: DeckSettings) {
  settings = s;
  schedule.goal = s.goal;
  schedule.fsrs = s.fsrs;
  const g = s.goal;
  const days = g ? Math.ceil((g.by - Date.now()) / 86_400_000) : 0;
  $("#goalSummary").textContent = g
    ? `Goal: ${pct(g.retention)}% by ${new Date(g.by).toLocaleString()} (${
        days > 0 ? `${days} day${days === 1 ? "" : "s"} left` : "passed"
      })`
    : "Goal";
  $input("#gRetention").value = pct(g?.retention);
  $input("#gBy").value = g ? localInput(g.by) : "";
  $input("#fRetention").value = pct(s.fsrs?.request_retention);
  $input("#fMax").value = s.fsrs?.maximum_interval ? String(s.fsrs.maximum_interval) : "";
  $input("#fFuzz").checked = s.fsrs?.enable_fuzz ?? true;
  $input("#fSteps").value = s.fsrs?.learning_steps?.join(" ") ?? "";
  drawBuckets();
  refreshStatus();
}

/** The panel's fields as settings, or the reason they aren't valid. */
function readPanel(): DeckSettings | string {
  const out: DeckSettings = {};
  const gr = $input("#gRetention").value.trim();
  const by = $input("#gBy").value;
  if (gr || by) {
    const retention = Number(gr) / 100;
    const at = new Date(by).getTime();
    if (!isShare(retention)) return "The goal's retention is a percentage between 1 and 99.";
    if (!Number.isFinite(at)) return "The goal needs a date and time.";
    out.goal = { retention, by: at };
  }
  const fsrs: NonNullable<DeckSettings["fsrs"]> = {};
  const fr = $input("#fRetention").value.trim();
  if (fr) {
    const r = Number(fr) / 100;
    if (!isShare(r)) return "Requested retention is a percentage between 1 and 99.";
    fsrs.request_retention = r;
  }
  const max = $input("#fMax").value.trim();
  if (max) {
    if (!(Number(max) >= 1)) return "The maximum interval is a number of days, 1 or more.";
    fsrs.maximum_interval = Math.floor(Number(max));
  }
  if (!$input("#fFuzz").checked) fsrs.enable_fuzz = false;
  const steps = $input("#fSteps").value.trim().split(/\s+/u).filter(Boolean);
  if (steps.length) {
    if (!isSteps(steps)) return "Learning steps are like 1m 10m 1h 1d (minutes, hours, days).";
    fsrs.learning_steps = steps;
  }
  if (Object.keys(fsrs).length > 0) out.fsrs = fsrs;
  return out;
}

/** Keep a deck's settings in this browser and, signed in, on the account. */
async function saveSettings(deckId: string, s: DeckSettings) {
  localStorage.setItem(settingsKey(deckId), JSON.stringify(s));
  if (deckId === deck.id) applySettings(s);
  if (!account()) return "saved in this browser";
  await authed(`/api/decks/${encodeURIComponent(deckId)}/settings`, {
    method: "PUT",
    body: JSON.stringify(s),
  });
  return "saved";
}

/** The account's settings for the open deck win; where it has none, this browser's go up to it. */
async function pullSettings() {
  if (!account() || !deck) return;
  const deckId = deck.id;
  const body: unknown = await (
    await authed(`/api/decks/${encodeURIComponent(deckId)}/settings`)
  ).json();
  const theirs = isObj(body) && isObj(body["settings"]) ? toSettings(body["settings"]) : null;
  if (theirs) {
    localStorage.setItem(settingsKey(deckId), JSON.stringify(theirs));
    if (deckId === deck.id) applySettings(theirs);
  } else if (deckId === deck.id && (settings.goal || settings.fsrs))
    await saveSettings(deckId, settings);
}
const pullSettingsSafely = () =>
  pullSettings().catch((e: unknown) => goalSays(`couldn't load the goal (${errMessage(e)})`));

const saveFromPanel = (s: DeckSettings | string, done: string | null) => {
  if (typeof s === "string") return goalSays(s);
  fire(
    saveSettings(deck.id, s)
      .then((said) => goalSays(done ?? said))
      .catch((e: unknown) => goalSays(`couldn't save it to your account (${errMessage(e)})`)),
  );
};
$("#gSave").addEventListener("click", () => saveFromPanel(readPanel(), null));
$("#gClear").addEventListener("click", () => saveFromPanel({}, "cleared"));

// ─── deck loading ────────────────────────────────────────────────────────────
/** The cards a deck's default tags keep, or every card when they keep none: never strand the learner. */
function inPlay(): Card[] {
  const tags = deck.defaultTags ?? [];
  const kept = tags.length
    ? allCards.filter((c) => tags.some((t) => c.note.tags?.includes(t)))
    : allCards;
  return kept.length > 0 ? kept : allCards;
}

/** Notes no template could satisfy still exist; they are just unreviewable. Say so, rather than letting those
 *  people silently vanish from the deck. */
function drawGaps(cards: Card[]) {
  const live = new Set(cards.map((c) => c.note.id));
  const tags = deck.defaultTags ?? [];
  const shown = (n: Note) => tags.length === 0 || tags.some((t) => n.tags?.includes(t));
  const cardless = deck.notes.filter((n) => !live.has(n.id) && shown(n));
  const label = (n: Note) => Object.values(n.fields)[0] ?? n.id;
  $("#gaps").textContent =
    cardless.length > 0
      ? `${cardless.length} in this deck produce no card — a field some template requires is missing: ${cardless.map(label).join(", ")}`
      : "";
}

async function loadDeck(source: Deck & { __file?: string }) {
  deck = source;
  allCards = buildCards(deck);
  let stored: unknown = null;
  try {
    stored = JSON.parse(localStorage.getItem(settingsKey(deck.id)) ?? "null");
  } catch {
    /* unreadable settings are no settings */
  }
  schedule = new Schedule({ log: storedLog(deck.id) });
  drill.schedule = schedule;
  drill.deck = deck;
  const cards = inPlay();
  drill.cards = cards;
  drawGaps(cards);
  applySettings(toSettings(stored));
  remember(source.__file);
  await Promise.all([syncNow(), pullSettingsSafely()]);
}

// The library never stores anything: this page keeps the log, on every change.
drill.addEventListener("change", () => {
  localStorage.setItem(logKey(deck.id), JSON.stringify(schedule.log));
  drawBuckets();
  refreshStatus();
});
drill.addEventListener("review", syncSoon);
drill.addEventListener("shown", refreshStatus);
drill.addEventListener("done", refreshStatus);

// ─── wiring ──────────────────────────────────────────────────────────────────
$("#export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify({ v: 1, deckId: deck.id, log: schedule.log })], {
    type: "application/json",
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `ingrain-${deck.id}-progress.json`;
  a.click();
});
addEventListener("online", () => fire(syncNow()));
addEventListener("visibilitychange", () => {
  if (!document.hidden) fire(syncNow());
});

$("#importBtn").addEventListener("click", () => $("#import").click());

async function importLog() {
  const f = $input("#import").files?.[0];
  if (!f) return;
  // Events are immutable, so merging is dedupe-and-sort. No conflicts to resolve.
  schedule.merge(eventsAt(JSON.parse(await f.text()), "log"));
}
$("#import").addEventListener("change", () => {
  fire(importLog());
});

async function openDeckFile() {
  const f = $input("#file").files?.[0];
  if (!f) return;
  const parsed: unknown = JSON.parse(await f.text());
  if (!isDeck(parsed)) throw new TypeError(`${f.name} is not a deck`);
  // __file is for the recents hint only; it is never persisted to the deck.
  await loadDeck({ ...parsed, __file: f.name });
}
$("#file").addEventListener("change", () => {
  fire(openDeckFile());
});
$("#demoBtn").addEventListener("click", () => {
  fire(loadDeck(DEMO));
});

// ─── account: sign-in and the deck library ───────────────────────────────────
function drawAccount() {
  const who = account();
  $("#signin").hidden = !config || !!who;
  $("#signout").hidden = !who;
  $("#who").hidden = !who;
  $("#who").textContent = who ? `Signed in as ${who.email}` : "";
  $("#library").hidden = !who;
}

async function drawLibrary() {
  if (!account()) return;
  const body: unknown = await (await authed("/api/decks")).json();
  const list = isObj(body) && Array.isArray(body["decks"]) ? body["decks"].filter(isObj) : [];
  $("#decks").replaceChildren(
    ...list.map((d) => {
      const b = document.createElement("button");
      const id = String(d["id"]);
      b.textContent = String(d["name"]);
      b.title = "Open this deck from your account";
      b.addEventListener("click", () => {
        fire(
          (async () => {
            const got: unknown = await (
              await authed(`/api/decks/${encodeURIComponent(id)}`)
            ).json();
            if (!isDeck(got)) throw new TypeError(`${id} on your account is not a deck`);
            await loadDeck(got);
          })().catch((e: unknown) => syncSays(`couldn't open that deck (${errMessage(e)})`)),
        );
      });
      return b;
    }),
  );
  if (list.length === 0) $("#decks").textContent = "none yet";
}

$("#signin").addEventListener("click", () => {
  if (config) fire(signIn(config));
});
$("#signout").addEventListener("click", () => {
  if (config) signOut(config);
});
$("#saveDeck").addEventListener("click", () => {
  const { __file: _file, ...saved } = deck;
  fire(
    authed(`/api/decks/${encodeURIComponent(saved.id)}`, {
      method: "PUT",
      body: JSON.stringify(saved),
    })
      .then(async () => {
        syncSays(`saved "${saved.name}" to your account`);
        await drawLibrary();
      })
      .catch((e: unknown) => syncSays(`couldn't save the deck (${errMessage(e)})`)),
  );
});

async function startAccount() {
  config = await loadConfig();
  if (config)
    try {
      await finishSignIn(config);
    } catch (e) {
      syncSays(errMessage(e));
    }
  drawAccount();
  await Promise.all([syncNow(), drawLibrary(), pullSettingsSafely()]);
}

fire(loadDeck(DEMO));
fire(startAccount());
