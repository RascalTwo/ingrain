// Ingrain's server: the built page, plus each signed-in user's review log and decks.
//
// The review log is append-only and an event's identity is its content (deck, time, card, rating), so syncing is
// "push what I have, take back the union": re-pushing changes nothing, and two devices can't disagree.
// Decks are owner-only: every row is keyed by the token's `sub`, and no route takes a user id from the request.
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import type { DatabaseSync } from "node:sqlite";

/** Checks a bearer token; resolves to the user's id or rejects. Cognito in production, a fake in tests. */
export type Verify = (token: string) => Promise<string>;

export const MAX_DECK_BYTES = 5 * 1024 * 1024;
const MAX_EVENTS = 5000;

// Ids never contain "#" or control characters, as the old sync server required.
const Id = z.string().regex(/^[^#\p{Cc}]{1,200}$/u);
const Event = z.tuple([Id, z.number().int().positive(), z.number().int().min(1).max(4)]);
const Events = z.object({ events: z.array(Event) });
const Err = z.object({ error: z.string() });
const DeckBody = z
  .object({
    id: Id,
    name: z.string().min(1),
    templates: z.array(z.object({}).loose()),
    notes: z.array(z.object({}).loose()),
  })
  .loose();
const DeckSummary = z.object({
  id: z.string(),
  name: z.string(),
  bytes: z.number(),
  updatedAt: z.number(),
});

const auth = { security: [{ bearer: [] }] };
const routes = {
  health: createRoute({
    method: "get",
    path: "/health",
    responses: {
      200: {
        description: "Up",
        content: {
          "application/json": { schema: z.object({ ok: z.literal(true), commit: z.string() }) },
        },
      },
    },
  }),
  sync: createRoute({
    method: "post",
    path: "/api/decks/{deckId}/reviews",
    ...auth,
    request: {
      params: z.object({ deckId: Id }),
      body: {
        content: {
          "application/json": { schema: z.object({ events: z.array(Event).max(MAX_EVENTS) }) },
        },
      },
    },
    responses: {
      200: {
        description: "Every review the account holds for this deck, oldest first",
        content: { "application/json": { schema: Events } },
      },
    },
  }),
  listDecks: createRoute({
    method: "get",
    path: "/api/decks",
    ...auth,
    responses: {
      200: {
        description: "Your decks",
        content: { "application/json": { schema: z.object({ decks: z.array(DeckSummary) }) } },
      },
    },
  }),
  getDeck: createRoute({
    method: "get",
    path: "/api/decks/{deckId}",
    ...auth,
    request: { params: z.object({ deckId: Id }) },
    responses: {
      200: { description: "The deck", content: { "application/json": { schema: DeckBody } } },
      404: {
        description: "No such deck of yours",
        content: { "application/json": { schema: Err } },
      },
    },
  }),
  putDeck: createRoute({
    method: "put",
    path: "/api/decks/{deckId}",
    ...auth,
    request: {
      params: z.object({ deckId: Id }),
      body: { content: { "application/json": { schema: DeckBody } } },
    },
    responses: {
      200: { description: "Saved", content: { "application/json": { schema: DeckSummary } } },
      400: {
        description: "The body's id isn't the path's",
        content: { "application/json": { schema: Err } },
      },
    },
  }),
};

export function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reviews (
      user TEXT NOT NULL, deck TEXT NOT NULL, ts INTEGER NOT NULL, card TEXT NOT NULL, rating INTEGER NOT NULL,
      PRIMARY KEY (user, deck, ts, card, rating)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS decks (
      user TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY (user, id)
    ) WITHOUT ROWID;
  `);
}

export function createApp({
  db,
  verify,
  commit,
}: {
  db: DatabaseSync;
  verify: Verify;
  commit: string;
}) {
  migrate(db);
  const app = new OpenAPIHono<{ Variables: { user: string } }>({
    defaultHook: (result, c) =>
      result.success
        ? undefined
        : c.json(
            {
              error: result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
            },
            400,
          ),
  });
  app.openAPIRegistry.registerComponent("securitySchemes", "bearer", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
  });

  app.use(
    "/api/*",
    bodyLimit({
      maxSize: MAX_DECK_BYTES,
      onError: (c) => c.json({ error: "body over 5 MB" }, 413),
    }),
  );
  app.use("/api/*", async (c, next) => {
    const token = /^Bearer (.+)$/u.exec(c.req.header("authorization") ?? "")?.[1];
    if (!token) return c.json({ error: "sign in first" }, 401);
    try {
      c.set("user", await verify(token));
    } catch {
      return c.json({ error: "sign-in expired or invalid" }, 401);
    }
    return next();
  });

  const addReview = db.prepare(
    "INSERT OR IGNORE INTO reviews (user, deck, ts, card, rating) VALUES (?, ?, ?, ?, ?)",
  );
  const readReviews = db.prepare(
    "SELECT card, ts, rating FROM reviews WHERE user = ? AND deck = ? ORDER BY ts, card",
  );
  const listDecks = db.prepare(
    "SELECT id, name, length(CAST(body AS BLOB)) AS bytes, updated AS updatedAt FROM decks WHERE user = ? ORDER BY updated DESC",
  );
  const readDeck = db.prepare("SELECT body FROM decks WHERE user = ? AND id = ?");
  const saveDeck = db.prepare(
    "INSERT INTO decks (user, id, name, body, updated) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user, id) DO UPDATE SET name = excluded.name, body = excluded.body, updated = excluded.updated",
  );

  return app
    .openapi(routes.health, (c) => c.json({ ok: true as const, commit }, 200))
    .openapi(routes.sync, (c) => {
      const user = c.get("user");
      const { deckId } = c.req.valid("param");
      db.exec("BEGIN");
      try {
        for (const [card, ts, rating] of c.req.valid("json").events)
          addReview.run(user, deckId, ts, card, rating);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      const rows = readReviews.all(user, deckId) as { card: string; ts: number; rating: number }[];
      return c.json(
        { events: rows.map((r): [string, number, number] => [r.card, r.ts, r.rating]) },
        200,
      );
    })
    .openapi(routes.listDecks, (c) => {
      const decks = listDecks.all(c.get("user")) as {
        id: string;
        name: string;
        bytes: number;
        updatedAt: number;
      }[];
      return c.json({ decks }, 200);
    })
    .openapi(routes.getDeck, (c) => {
      const row = readDeck.get(c.get("user"), c.req.valid("param").deckId) as
        | { body: string }
        | undefined;
      if (!row) return c.json({ error: "no such deck" }, 404);
      return c.json(JSON.parse(row.body) as z.infer<typeof DeckBody>, 200);
    })
    .openapi(routes.putDeck, (c) => {
      const { deckId } = c.req.valid("param");
      const deck = c.req.valid("json");
      if (deck.id !== deckId)
        return c.json({ error: `body's id "${deck.id}" isn't "${deckId}"` }, 400);
      const body = JSON.stringify(deck);
      const updatedAt = Date.now();
      saveDeck.run(c.get("user"), deckId, deck.name, body, updatedAt);
      return c.json(
        { id: deckId, name: deck.name, bytes: Buffer.byteLength(body), updatedAt },
        200,
      );
    });
}
