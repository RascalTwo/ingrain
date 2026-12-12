// Shared by the Ingrain tests. `open()` takes Playwright's page and adds stand-ins for everything the page reaches
// outside itself for, so no test touches the network or the real sync server:
//
//   the server   Ingrain's own API: a WORKING FAKE that keeps each deck's review log as a union of events, as the
//                real one does ("an event is keyed by its own content"), plus the account's decks and /config.json
//   sign-in      a session already in the browser (a signed-in learner) unless the test says otherwise; Cognito's
//                login page and token endpoint at https://login.test, for the test that signs in
//   clipboard    an in-memory one (a headless browser has no system clipboard to grant)
//
//   const page = await open(pw, { log: [["d3::q-a", daysAgo(30), 3]] });   // the demo deck, one card reviewed 30 days ago
//   await page.locator("#answer").pressSequentially("This browser"); await page.keyboard.press("Enter");

import { expect, test, type Page } from "@playwright/test";
import { must } from "../src/core/must.ts";

export const deferred = (): { promise: Promise<void>; release: () => void } => {
  let release!: () => void;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, release };
};
export type LogEvent = [cardId: string, ts: number, rating: 1 | 2 | 3 | 4];
export const AGAIN = 1,
  HARD = 2,
  GOOD = 3,
  EASY = 4;
export const daysAgo = (d: number): number => Date.now() - d * 86_400_000;

/** The server: what it holds per deck for the signed-in account, and what it was sent. */
export interface Server {
  logs: Record<string, LogEvent[]>;
  decks: Record<string, unknown>;
  down: boolean;
  /** sync requests wait for this before they are answered */ gate: Promise<void> | null;
  posts: { deckId: string; events: LogEvent[]; auth: string }[];
  /** the form bodies sent to Cognito's token endpoint */
  tokenRequests: URLSearchParams[];
  /** each deck's settings (its goal and FSRS settings), as the account holds them */
  settings: Record<string, unknown>;
  /** what the page sent to the AI judge, by route ("phrases", "judge", "settings", "rating") */
  judge: { route: string; body: unknown }[];
}
/** The AI judge as the fake server plays it. */
export interface FakeJudge {
  settings?: Partial<{
    allowed: boolean;
    url: string;
    model: string;
    extra: string;
    hasKey: boolean;
    hasClaude: boolean;
  }>;
  phrases?: string[];
  /** null: no step could judge */
  judgement?: unknown;
  step?: string;
}
export const LOGIN = "https://login.test";
export const TOKEN = "token-ann";

export type DrillPage = Page & { server: Server; errors: string[] };

export interface Options {
  /** the review log the browser already holds for the demo deck */
  log?: LogEvent[];
  /** what the account already holds for the demo deck */
  remote?: LogEvent[];
  down?: boolean;
  /** "in" (default): a signed-in learner; "out": signed out; "none": the server has no sign-in (a static copy) */
  account?: "in" | "out" | "none";
  /** the learner hasn't yet been asked whether the demo deck's reviews in this browser join the account */
  ask?: boolean;
  /** what the account already holds as each deck's settings (goal, FSRS settings) */
  settings?: Record<string, unknown>;
  hash?: string;
  /** The AI judge; omitted: off for this account, as for anyone not on the server's list */
  judge?: FakeJudge;
}

const isPost = (v: unknown): v is { events: LogEvent[] } =>
  typeof v === "object" && v !== null && "events" in v && Array.isArray(v.events);
/** A JWT-shaped token carrying these claims (the page reads them; only the server verifies). */
export const jwt = (claims: object): string =>
  ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");

export async function open(page: Page, o: Options = {}): Promise<DrillPage> {
  const server: Server = {
    logs: o.remote ? { demo: o.remote } : {},
    decks: {},
    down: !!o.down,
    gate: null,
    posts: [],
    tokenRequests: [],
    settings: { ...o.settings },
    judge: [],
  };
  const judgeSettings = {
    allowed: !!o.judge,
    url: "",
    model: "",
    extra: "",
    hasKey: false,
    hasClaude: false,
    ...o.judge?.settings,
  };
  const account = o.account ?? "in";
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const base = new URL(must(test.info().project.use.baseURL, "baseURL"));

  // Everything the page asks for goes through here: its own files pass, its API and Cognito are fakes, the rest is refused.
  const json = (status: number, body: unknown) => ({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === LOGIN) {
      // Cognito's login page: the learner signs in and is sent back with a code and the page's own state
      if (url.pathname === "/oauth2/authorize") {
        const back = new URL(must(url.searchParams.get("redirect_uri"), "redirect_uri"));
        back.search = new URLSearchParams({
          code: "the-code",
          state: url.searchParams.get("state") ?? "",
        }).toString();
        await route.fulfill({ status: 302, headers: { location: back.toString() } });
        return;
      }
      if (url.pathname === "/oauth2/token") {
        server.tokenRequests.push(new URLSearchParams(req.postData() ?? ""));
        await route.fulfill({
          ...json(200, {
            access_token: jwt({ sub: "u-ann", exp: Math.floor(Date.now() / 1000) + 3600 }),
            id_token: jwt({ email: "ann@example.com" }),
            refresh_token: "refresh",
          }),
          headers: { "access-control-allow-origin": "*" },
        });
        return;
      }
    }
    if (url.origin !== base.origin) {
      await route.abort("blockedbyclient");
      return;
    }
    if (url.pathname === "/config.json") {
      await route.fulfill(
        account === "none"
          ? { status: 404 }
          : json(200, { clientId: "client", loginDomain: LOGIN }),
      );
      return;
    }
    const judge = /^\/api\/judge(?:\/(settings|phrases|test)|\/(\d+)\/rating)?$/u.exec(
      url.pathname,
    );
    if (judge) {
      const body: unknown = JSON.parse(req.postData() ?? "null");
      const name = judge[1] ?? (judge[2] ? "rating" : "judge");
      if (name === "settings" && req.method() === "GET") {
        await route.fulfill(json(200, judgeSettings));
        return;
      }
      server.judge.push({ route: name, body });
      if (!o.judge) await route.fulfill(json(403, { error: "not enabled" }));
      else if (name === "settings") {
        const b = body as Record<string, unknown>;
        Object.assign(judgeSettings, {
          ...(typeof b["url"] === "string" ? { url: b["url"] } : {}),
          ...(typeof b["model"] === "string" ? { model: b["model"] } : {}),
          ...(typeof b["extra"] === "string" ? { extra: b["extra"] } : {}),
          ...("key" in b ? { hasKey: !!b["key"] } : {}),
          ...("claude" in b ? { hasClaude: !!b["claude"] } : {}),
        });
        await route.fulfill(json(200, judgeSettings));
      } else if (name === "phrases")
        await route.fulfill(json(200, { phrases: o.judge.phrases ?? [], step: "endpoint" }));
      else if (name === "judge")
        await route.fulfill(
          json(200, {
            judgement: o.judge.judgement ?? null,
            step: o.judge.step ?? "endpoint",
            id: o.judge.judgement ? 7 : null,
          }),
        );
      else if (name === "rating") await route.fulfill({ status: 204 });
      else
        await route.fulfill(
          json(200, { endpoint: { ok: true, ms: 1600, detail: "judged it Easy" }, claude: null }),
        );
      return;
    }
    const api = /^\/api\/decks(?:\/([^/]+))?(\/reviews|\/settings)?$/u.exec(url.pathname);
    if (api) {
      await server.gate;
      if (server.down) {
        await route.fulfill({ status: 503, contentType: "text/plain", body: "down" });
        return;
      }
      const auth = req.headers()["authorization"] ?? "";
      if (!auth.startsWith("Bearer ")) {
        await route.fulfill(json(401, { error: "sign in first" }));
        return;
      }
      const deckId = api[1] === undefined ? undefined : decodeURIComponent(api[1]);
      const body: unknown = JSON.parse(req.postData() ?? "null");
      if (deckId && api[2] === "/settings") {
        if (req.method() === "PUT") server.settings[deckId] = body;
        await route.fulfill(json(200, { settings: server.settings[deckId] ?? null }));
      } else if (deckId && api[2]) {
        if (!isPost(body)) {
          await route.fulfill(json(400, { error: "bad request" }));
          return;
        }
        server.posts.push({ deckId, events: body.events, auth });
        const held = (server.logs[deckId] ??= []);
        const has = new Set(held.map((e) => e.join("|")));
        for (const e of body.events) if (!has.has(e.join("|"))) held.push(e);
        held.sort((a, b) => a[1] - b[1]);
        await route.fulfill(json(200, { events: held }));
      } else if (deckId && req.method() === "PUT") {
        server.decks[deckId] = body;
        await route.fulfill(json(200, { id: deckId }));
      } else if (deckId) {
        await route.fulfill(
          deckId in server.decks
            ? json(200, server.decks[deckId])
            : json(404, { error: "no such deck" }),
        );
      } else {
        const decks = Object.entries(server.decks).map(([id, d]) => ({
          id,
          name: typeof d === "object" && d !== null && "name" in d ? String(d.name) : id,
          bytes: JSON.stringify(d).length,
          updatedAt: 0,
        }));
        await route.fulfill(json(200, { decks }));
      }
      return;
    }
    await route.continue();
  });

  if (account === "in")
    await page.addInitScript(
      ({ session, ask }) => {
        // a learner already signed in: set once, so a test can sign out and reload
        if (localStorage.getItem("ingrain:signed-in-once")) return;
        localStorage.setItem("ingrain:signed-in-once", "1");
        localStorage.setItem("ingrain:session", JSON.stringify(session));
        if (!ask) localStorage.setItem("ingrain:demo:asked:u-ann", "added");
      },
      {
        session: {
          access: TOKEN,
          refresh: "refresh",
          expires: Date.now() + 3_600_000,
          email: "ann@example.com",
          user: "u-ann",
        },
        ask: !!o.ask,
      },
    );
  await page.addInitScript((log) => {
    // the log the browser already holds: set once, so a reload keeps what the page wrote since
    if (log && !localStorage.getItem("ingrain:demo:log"))
      localStorage.setItem("ingrain:demo:log", JSON.stringify(log));
    // an in-memory clipboard
    let held = "";
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (t: string) => {
          held = t;
        },
        readText: async () => held,
      },
    });
  }, o.log ?? null);
  await page.goto(new URL(o.hash ? `/#${o.hash}` : "/", base).href);
  return Object.assign(page, { server, errors });
}

// ---- driving the page --------------------------------------------------------------------------------

export const clean = (s: string | null | undefined): string =>
  (s ?? "").replaceAll(/\s+/gu, " ").trim();
export const text = async (page: Page, sel: string): Promise<string> =>
  clean(await page.locator(sel).textContent());
/** The page has loaded the demo deck and shown a card. */
export const ready = async (page: Page): Promise<void> => {
  await expect(page.locator("#front .prompt")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#buckets button").first()).toBeVisible();
};

/** What the card in front of the user says. */
export const prompt = (page: Page): Promise<string> => text(page, "#front .prompt");
export const status = (page: Page): Promise<string> => text(page, "#status");
export const verdict = async (page: Page): Promise<{ text: string; kind: string }> => ({
  text: await text(page, "#verdict"),
  kind: await page.locator("#verdict").evaluate((e) => e.className.replace("verdict", "").trim()),
});
/** The rating buttons, and which one is suggested. */
export const ratings = (page: Page): Promise<(readonly [string | null, boolean])[]> =>
  page
    .locator("#rating button")
    .evaluateAll((bs) =>
      bs.map((b) => [b.textContent, b.getAttribute("aria-pressed") === "true"] as const),
    );
/** The name of the rating button that is suggested. */
export const suggested = async (page: Page): Promise<string | null | undefined> =>
  (await ratings(page)).find(([, on]) => on)?.[0];

/** The back of the card is showing. */
export const revealed = async (page: Page): Promise<void> => {
  await expect(page.locator("#back")).not.toHaveClass(/hidden/u);
};

/** Type an answer and press Enter. */
export async function answer(page: Page, said: string): Promise<void> {
  await page.locator("#answer").pressSequentially(said);
  await page.keyboard.press("Enter");
  await revealed(page);
}
/** Reveal the card by pressing Enter on an empty box, as a learner who gives up does. */
export const giveUp = async (page: Page): Promise<void> => {
  await page.keyboard.press("Enter");
  await revealed(page);
};
/** Grade the revealed card with the button of that name, and wait for the next card (or the end). */
export async function grade(page: Page, label: "Again" | "Hard" | "Good" | "Easy"): Promise<void> {
  const before = await text(page, "#front");
  await page.locator("#rating button", { hasText: new RegExp(`^${label}$`, "u") }).click();
  await expect(page.locator("#front")).not.toHaveText(before);
}
/** The log the page holds for the demo deck, as saved in the browser. */
export const savedLog = async (page: Page, deck = "demo"): Promise<LogEvent[]> =>
  JSON.parse(await page.evaluate((d) => localStorage.getItem(`ingrain:${d}:log`) ?? "[]", deck));

/** Wait for the sync line to say something other than "syncing…". */
export const synced = async (page: Page, want: RegExp | string): Promise<void> => {
  await expect(page.locator("#sync")).toContainText(want, { timeout: 10_000 });
};

/** A bucket row in "How well do you know this deck?": its label and card count. */
export const buckets = (page: Page): Promise<Record<string, number>> =>
  page
    .locator("#buckets > button")
    .evaluateAll((bs) =>
      Object.fromEntries(
        bs.map((b): [string, number] => [
          b.textContent ?? "",
          Number(b.nextElementSibling?.nextElementSibling?.textContent),
        ]),
      ),
    );

// ---- decks -------------------------------------------------------------------------------------------

export interface DeckFile {
  id: string;
  name: string;
  templates: object[];
  notes: object[];
  defaultTags?: string[];
}
/** A JSON value as the file a user would pick. */
export const jsonFile = (name: string, value: unknown) => ({
  name,
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(value)),
});
/** Hand a deck to the file picker, as the user does. */
export async function loadDeckFile(
  page: Page,
  deck: DeckFile,
  name = "people.json",
): Promise<void> {
  await page.locator("input#file").setInputFiles(jsonFile(name, deck));
  await expect(page.locator("#recents")).toContainText(deck.name);
}

/** A deck of people: a name-to-photo-less template, tags, one note that lacks the field the template requires. */
export const PEOPLE: DeckFile = {
  id: "people",
  name: "People",
  templates: [
    {
      id: "who",
      name: "Who",
      front: '<div class="prompt">Who is {{role}}?</div>',
      back: '<div class="answer">{{name}}</div>',
      answerField: "name",
      requires: ["role", "name"],
    },
  ],
  notes: [
    {
      id: "p1",
      weight: 1,
      tags: ["alumni"],
      fields: { role: "the founder", name: "Ada Lovelace" },
    },
    {
      id: "p2",
      weight: 3,
      tags: ["staff", "loc:iowa"],
      fields: { role: "the <b>CTO</b>", name: "Grace Hopper" },
    },
    { id: "p3", weight: 2, tags: ["staff"], fields: { role: "the designer", name: "Alan Turing" } },
    { id: "p4", weight: 5, tags: ["alumni", "loc:iowa"], fields: { name: "Nobody Special" } },
  ],
};
