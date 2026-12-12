// The server in-process, with a real SQLite database in memory and a fake token checker: a token "t-<user>" is that
// user; anything else is rejected, as an expired or forged Cognito token is.
import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { createApp, MAX_DECK_BYTES } from "./app.ts";

const verify = async (token: string): Promise<string> => {
  if (!token.startsWith("t-")) throw new Error("invalid token");
  return token.slice(2);
};
const fresh = () => createApp({ db: new DatabaseSync(":memory:"), verify, commit: "abc123" });
type App = ReturnType<typeof fresh>;
const as = (
  user: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
): RequestInit => ({
  method,
  headers: { authorization: `Bearer t-${user}`, "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const sync = async (app: App, user: string, deck: string, events: unknown[]) =>
  app.request(`/api/decks/${deck}/reviews`, as(user, { events }));
const DECK = {
  id: "people",
  name: "People",
  templates: [{ id: "who" }],
  notes: [{ id: "p1", fields: { name: "Ada" } }],
};

describe("health", () => {
  it("reports the deployed commit without a token", async () => {
    const res = await fresh().request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, commit: "abc123" });
  });
});

describe("sign-in", () => {
  it("refuses the API without a token, or with a bad one", async () => {
    const app = fresh();
    expect((await app.request("/api/decks")).status).toBe(401);
    expect(
      (await app.request("/api/decks", { headers: { authorization: "Bearer forged" } })).status,
    ).toBe(401);
  });
});

describe("review sync", () => {
  it("returns the union of what each device pushed, oldest first, and a re-push changes nothing", async () => {
    const app = fresh();
    await sync(app, "ann", "demo", [["c1", 200, 3]]);
    const res = await sync(app, "ann", "demo", [
      ["c2", 100, 1],
      ["c1", 200, 3],
    ]);
    expect(await res.json()).toEqual({
      events: [
        ["c2", 100, 1],
        ["c1", 200, 3],
      ],
    });
  });

  it("keeps two reviews of one card at different times, and the same time with different ratings", async () => {
    const app = fresh();
    const res = await sync(app, "ann", "demo", [
      ["c1", 100, 3],
      ["c1", 200, 3],
      ["c1", 100, 4],
    ]);
    expect(((await res.json()) as { events: unknown[] }).events).toHaveLength(3);
  });

  it("keeps each user's and each deck's log apart", async () => {
    const app = fresh();
    await sync(app, "ann", "demo", [["c1", 100, 3]]);
    await sync(app, "ann", "other", [["c9", 100, 3]]);
    expect(await (await sync(app, "bob", "demo", [])).json()).toEqual({ events: [] });
    expect(await (await sync(app, "ann", "demo", [])).json()).toEqual({ events: [["c1", 100, 3]] });
  });

  it("refuses a malformed event and stores none of the batch", async () => {
    const app = fresh();
    for (const bad of [
      ["c1", 100, 5],
      ["c1", -1, 3],
      ["c#1", 100, 3],
      ["c1", 1.5, 3],
      ["c1", 100],
    ]) {
      const res = await sync(app, "ann", "demo", [["ok", 50, 3], bad]);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(await (await sync(app, "ann", "demo", [])).json()).toEqual({ events: [] });
  });

  it("refuses more than 5000 events in one push", async () => {
    const events = Array.from({ length: 5001 }, (_, i) => ["c", i + 1, 3]);
    expect((await sync(fresh(), "ann", "demo", events)).status).toBe(400);
  });
});

describe("decks", () => {
  it("saves, lists and opens a deck for its owner only", async () => {
    const app = fresh();
    const put = await app.request("/api/decks/people", as("ann", DECK, "PUT"));
    expect(put.status).toBe(200);
    const listed = (await (await app.request("/api/decks", as("ann"))).json()) as {
      decks: { id: string; name: string }[];
    };
    expect(listed.decks.map((d) => [d.id, d.name])).toEqual([["people", "People"]]);
    expect(await (await app.request("/api/decks/people", as("ann"))).json()).toEqual(DECK);

    expect((await app.request("/api/decks/people", as("bob"))).status).toBe(404);
    expect(await (await app.request("/api/decks", as("bob"))).json()).toEqual({ decks: [] });
  });

  it("replaces a deck saved again under the same id", async () => {
    const app = fresh();
    await app.request("/api/decks/people", as("ann", DECK, "PUT"));
    await app.request("/api/decks/people", as("ann", { ...DECK, name: "People v2" }, "PUT"));
    const listed = (await (await app.request("/api/decks", as("ann"))).json()) as {
      decks: { name: string }[];
    };
    expect(listed.decks.map((d) => d.name)).toEqual(["People v2"]);
  });

  it("refuses a deck that isn't one, or whose id isn't the path's", async () => {
    const app = fresh();
    expect(
      (await app.request("/api/decks/people", as("ann", { id: "people", name: "x" }, "PUT")))
        .status,
    ).toBe(400);
    expect(
      (await app.request("/api/decks/people", as("ann", { ...DECK, id: "other" }, "PUT"))).status,
    ).toBe(400);
  });

  it("refuses a deck over 5 MB", async () => {
    const big = { ...DECK, notes: [{ id: "p1", fields: { blob: "x".repeat(MAX_DECK_BYTES) } }] };
    expect((await fresh().request("/api/decks/people", as("ann", big, "PUT"))).status).toBe(413);
  });
});

describe("API document", () => {
  it("describes every route", () => {
    const doc = fresh().getOpenAPI31Document({
      openapi: "3.1.0",
      info: { title: "Ingrain", version: "1" },
    });
    expect(Object.keys(doc.paths ?? {}).toSorted()).toEqual([
      "/api/decks",
      "/api/decks/{deckId}",
      "/api/decks/{deckId}/reviews",
      "/api/decks/{deckId}/settings",
      "/api/judge",
      "/api/judge/phrases",
      "/api/judge/settings",
      "/api/judge/test",
      "/api/judge/{id}/rating",
      "/health",
    ]);
  });
});

describe("deck settings", () => {
  const put = (app: App, user: string, deck: string, body: unknown) =>
    app.request(`/api/decks/${deck}/settings`, as(user, body, "PUT"));
  const get = async (app: App, user: string, deck: string) =>
    (await app.request(`/api/decks/${deck}/settings`, as(user))).json();

  it("keeps a goal and FSRS settings per account and deck, saved deck or not", async () => {
    const app = fresh();
    const settings = {
      goal: { retention: 0.95, by: 1_800_000_000_000 },
      fsrs: {
        request_retention: 0.88,
        maximum_interval: 90,
        enable_fuzz: false,
        learning_steps: ["1m", "1h"],
      },
    };
    expect(await get(app, "ann", "people")).toEqual({ settings: null });
    expect((await put(app, "ann", "people", settings)).status).toBe(200);
    expect(await get(app, "ann", "people")).toEqual({ settings });
    // another account, and another deck, see nothing of it
    expect(await get(app, "bob", "people")).toEqual({ settings: null });
    expect(await get(app, "ann", "other")).toEqual({ settings: null });
    // a later save replaces it whole
    await put(app, "ann", "people", {});
    expect(await get(app, "ann", "people")).toEqual({ settings: {} });
  });

  it("refuses settings FSRS couldn't use", async () => {
    const app = fresh();
    for (const bad of [
      { goal: { retention: 95, by: 1 } },
      { goal: { retention: 0.9 } },
      { fsrs: { maximum_interval: 0 } },
      { fsrs: { learning_steps: ["soon"] } },
    ])
      expect((await put(app, "ann", "people", bad)).status, JSON.stringify(bad)).toBe(400);
  });
});
