// Ingrain's server: the built page, plus each signed-in user's review log and decks.
//
// The review log is append-only and an event's identity is its content (deck, time, card, rating), so syncing is
// "push what I have, take back the union": re-pushing changes nothing, and two devices can't disagree.
// Decks are owner-only: every row is keyed by the token's `sub`, and no route takes a user id from the request.
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import type { DatabaseSync } from "node:sqlite";
import type { Tracer } from "@opentelemetry/api";
import {
  extractPhrases,
  judgeAnswer,
  seal,
  unseal,
  type Endpoint,
  type Llm,
  type Settings,
} from "./judge.ts";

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

// A deck's settings: its goal and FSRS's own settings, the shapes the page's DeckSettings guard accepts.
const Share = z.number().gt(0).lt(1);
const DeckSettings = z.object({
  goal: z.object({ retention: Share, by: z.number().int().positive() }).optional(),
  fsrs: z
    .object({
      request_retention: Share.optional(),
      maximum_interval: z.number().int().min(1).max(36_500).optional(),
      enable_fuzz: z.boolean().optional(),
      learning_steps: z
        .array(z.string().regex(/^\d+[mhd]$/u))
        .max(20)
        .optional(),
    })
    .optional(),
});

// ─── the AI judge's shapes ───
const Text = z.string().min(1).max(20_000);
const JudgeSettings = z.object({
  allowed: z.boolean().describe("Whether this account may use the AI judge at all"),
  url: z.string(),
  model: z.string(),
  extra: z.string().describe("JSON merged into every request to the endpoint"),
  hasKey: z.boolean(),
  hasClaude: z.boolean(),
});
const SettingsPut = z.object({
  url: z.union([z.url({ protocol: /^https?$/u }), z.literal("")]).optional(),
  model: z.string().max(200).optional(),
  extra: z
    .string()
    .max(5000)
    .refine((t) => {
      if (!t.trim()) return true;
      try {
        const v: unknown = JSON.parse(t);
        return typeof v === "object" && v !== null && !Array.isArray(v);
      } catch {
        return false;
      }
    }, "must be a JSON object")
    .optional(),
  key: z.string().max(2000).nullable().optional().describe("Omit to keep, null to clear"),
  claude: z.string().max(2000).nullable().optional().describe("Omit to keep, null to clear"),
});
const Session = z.string().min(1).max(100);
const Step = z.enum(["endpoint", "claude", "none"]);
const Verdict = z.enum(["hit", "partial", "missed"]);
const JudgementBody = z.object({
  points: z.array(Verdict),
  spans: z.array(z.string().nullable()),
  wrong: z.boolean(),
  wrongSpan: z.string().nullable(),
  hedged: z.boolean(),
  rating: z.number().int().min(1).max(4),
});
const Probe = z.object({ ok: z.boolean(), ms: z.number(), detail: z.string() }).nullable();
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
  getDeckSettings: createRoute({
    method: "get",
    path: "/api/decks/{deckId}/settings",
    ...auth,
    request: { params: z.object({ deckId: Id }) },
    responses: {
      200: {
        description: "This deck's goal and FSRS settings, or null when none are saved",
        content: {
          "application/json": { schema: z.object({ settings: DeckSettings.nullable() }) },
        },
      },
    },
  }),
  putDeckSettings: createRoute({
    method: "put",
    path: "/api/decks/{deckId}/settings",
    ...auth,
    request: {
      params: z.object({ deckId: Id }),
      body: { content: { "application/json": { schema: DeckSettings } } },
    },
    responses: {
      200: {
        description: "Saved",
        content: { "application/json": { schema: z.object({ settings: DeckSettings }) } },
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

const judgeRoutes = {
  getSettings: createRoute({
    method: "get",
    path: "/api/judge/settings",
    ...auth,
    responses: {
      200: {
        description:
          "Your AI judge settings; tokens are never sent back, only whether one is saved",
        content: { "application/json": { schema: JudgeSettings } },
      },
    },
  }),
  putSettings: createRoute({
    method: "put",
    path: "/api/judge/settings",
    ...auth,
    request: { body: { content: { "application/json": { schema: SettingsPut } } } },
    responses: {
      200: { description: "Saved", content: { "application/json": { schema: JudgeSettings } } },
      403: { description: "Not enabled for you", content: { "application/json": { schema: Err } } },
    },
  }),
  test: createRoute({
    method: "post",
    path: "/api/judge/test",
    ...auth,
    responses: {
      200: {
        description: "Each step tried on a sample answer: whether it judged, and how long it took",
        content: { "application/json": { schema: z.object({ endpoint: Probe, claude: Probe }) } },
      },
      403: { description: "Not enabled for you", content: { "application/json": { schema: Err } } },
    },
  }),
  phrases: createRoute({
    method: "post",
    path: "/api/judge/phrases",
    ...auth,
    request: {
      body: {
        content: {
          "application/json": { schema: z.object({ front: Text, back: Text, session: Session }) },
        },
      },
    },
    responses: {
      200: {
        description: "The back's key ideas, as exact phrases of it",
        content: {
          "application/json": { schema: z.object({ phrases: z.array(z.string()), step: Step }) },
        },
      },
      403: { description: "Not enabled for you", content: { "application/json": { schema: Err } } },
    },
  }),
  judge: createRoute({
    method: "post",
    path: "/api/judge",
    ...auth,
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              front: Text,
              back: Text,
              phrases: z.array(Text).min(1).max(6),
              said: Text,
              session: Session,
              deck: Id,
              card: Id,
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description:
          "The judgement (null when no step could judge), which step gave it, and its id",
        content: {
          "application/json": {
            schema: z.object({
              judgement: JudgementBody.nullable(),
              step: Step,
              id: z.number().int().nullable(),
            }),
          },
        },
      },
      403: { description: "Not enabled for you", content: { "application/json": { schema: Err } } },
    },
  }),
  rated: createRoute({
    method: "post",
    path: "/api/judge/{id}/rating",
    ...auth,
    request: {
      params: z.object({ id: z.coerce.number().int().positive() }),
      body: {
        content: {
          "application/json": { schema: z.object({ rating: z.number().int().min(1).max(4) }) },
        },
      },
    },
    responses: {
      204: { description: "Recorded beside the suggestion" },
    },
  }),
};

/** What the AI judge needs from the outside; without it (no JUDGE_KEY) the judge is off for everyone. */
export interface JudgeDeps {
  key: Buffer;
  /** Accounts (Cognito `sub`) allowed to use it: the server fetches whatever endpoint URL they save. */
  users: string[];
  llm: Llm;
  tracer: Tracer;
}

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
    -- One row per deck the account has settings for (a goal, FSRS settings), whether or not the deck is saved.
    CREATE TABLE IF NOT EXISTS deck_settings (
      user TEXT NOT NULL, deck TEXT NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY (user, deck)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS judge_settings (
      user TEXT PRIMARY KEY, url TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
      extra TEXT NOT NULL DEFAULT '', key_sealed TEXT, claude_sealed TEXT
    ) WITHOUT ROWID;
    -- One row per AI judgement: what it suggested, and (once graded) what the learner picked.
    CREATE TABLE IF NOT EXISTS judgements (
      id INTEGER PRIMARY KEY, user TEXT NOT NULL, deck TEXT NOT NULL, card TEXT NOT NULL, at INTEGER NOT NULL,
      step TEXT NOT NULL, suggested INTEGER NOT NULL, picked INTEGER, trace TEXT
    );
  `);
}

export function createApp({
  db,
  verify,
  commit,
  judge,
}: {
  db: DatabaseSync;
  verify: Verify;
  commit: string;
  judge?: JudgeDeps;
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

  const readDeckSettings = db.prepare("SELECT body FROM deck_settings WHERE user = ? AND deck = ?");
  const writeDeckSettings = db.prepare(
    "INSERT INTO deck_settings (user, deck, body, updated) VALUES (?, ?, ?, ?) ON CONFLICT (user, deck) DO UPDATE SET body = excluded.body, updated = excluded.updated",
  );

  const readSettings = db.prepare("SELECT * FROM judge_settings WHERE user = ?");
  const writeSettings = db.prepare(
    "INSERT INTO judge_settings (user, url, model, extra, key_sealed, claude_sealed) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (user) DO UPDATE SET url = excluded.url, model = excluded.model, extra = excluded.extra, key_sealed = excluded.key_sealed, claude_sealed = excluded.claude_sealed",
  );
  const addJudgement = db.prepare(
    "INSERT INTO judgements (user, deck, card, at, step, suggested, trace) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const setPicked = db.prepare("UPDATE judgements SET picked = ? WHERE id = ? AND user = ?");
  type Row = {
    url: string;
    model: string;
    extra: string;
    key_sealed: string | null;
    claude_sealed: string | null;
  };
  const rowOf = (user: string): Row =>
    (readSettings.get(user) as Row | undefined) ?? {
      url: "",
      model: "",
      extra: "",
      key_sealed: null,
      claude_sealed: null,
    };
  const allowed = (user: string) => !!judge?.users.includes(user);
  const view = (user: string) => {
    const r = rowOf(user);
    return {
      allowed: allowed(user),
      url: r.url,
      model: r.model,
      extra: r.extra,
      hasKey: !!r.key_sealed,
      hasClaude: !!r.claude_sealed,
    };
  };
  /** The saved settings with secrets opened, ready for the chain. */
  const settingsOf = (j: JudgeDeps, user: string): Settings => {
    const r = rowOf(user);
    const endpoint: Endpoint | undefined =
      r.url && r.model
        ? {
            url: r.url,
            model: r.model,
            extra: r.extra.trim() ? (JSON.parse(r.extra) as Record<string, unknown>) : {},
            ...(r.key_sealed ? { key: unseal(j.key, r.key_sealed) } : {}),
          }
        : undefined;
    return {
      ...(endpoint ? { endpoint } : {}),
      ...(r.claude_sealed ? { claudeToken: unseal(j.key, r.claude_sealed) } : {}),
    };
  };
  const NOT_ENABLED = { error: "the AI judge isn't enabled for this account" };

  return app
    .openapi(judgeRoutes.getSettings, (c) => c.json(view(c.get("user")), 200))
    .openapi(judgeRoutes.putSettings, (c) => {
      const user = c.get("user");
      if (!judge || !allowed(user)) return c.json(NOT_ENABLED, 403);
      const b = c.req.valid("json");
      const r = rowOf(user);
      const secret = (v: string | null | undefined, old: string | null) =>
        v === undefined ? old : v === null || !v.trim() ? null : seal(judge.key, v.trim());
      writeSettings.run(
        user,
        b.url ?? r.url,
        b.model ?? r.model,
        b.extra ?? r.extra,
        secret(b.key, r.key_sealed),
        secret(b.claude, r.claude_sealed),
      );
      return c.json(view(user), 200);
    })
    .openapi(judgeRoutes.test, async (c) => {
      const user = c.get("user");
      if (!judge || !allowed(user)) return c.json(NOT_ENABLED, 403);
      const s = settingsOf(judge, user);
      const card = {
        front: "Why is the sky blue?",
        back: "Air scatters blue light more than red light.",
      };
      const phrases = ["scatters blue light more than red"];
      const who = { user, session: "settings-test" };
      // Each step alone, so Test says which of them works rather than only whether the chain did.
      const probe = async (only: Settings) => {
        const t0 = Date.now();
        const r = await judgeAnswer(
          judge.llm,
          judge.tracer,
          only,
          who,
          card,
          phrases,
          "the air scatters blue light more",
        );
        const ms = Date.now() - t0;
        return r.judgement
          ? {
              ok: true,
              ms,
              detail: `judged it ${["", "Again", "Hard", "Good", "Easy"][r.judgement.rating]}`,
            }
          : { ok: false, ms, detail: "no judgement: see Phoenix for why" };
      };
      return c.json(
        {
          endpoint: s.endpoint ? await probe({ endpoint: s.endpoint }) : null,
          claude: s.claudeToken ? await probe({ claudeToken: s.claudeToken }) : null,
        },
        200,
      );
    })
    .openapi(judgeRoutes.phrases, async (c) => {
      const user = c.get("user");
      if (!judge || !allowed(user)) return c.json(NOT_ENABLED, 403);
      const { front, back, session } = c.req.valid("json");
      const r = await extractPhrases(
        judge.llm,
        judge.tracer,
        settingsOf(judge, user),
        { user, session },
        { front, back },
      );
      return c.json({ phrases: r.phrases, step: r.step }, 200);
    })
    .openapi(judgeRoutes.judge, async (c) => {
      const user = c.get("user");
      if (!judge || !allowed(user)) return c.json(NOT_ENABLED, 403);
      const b = c.req.valid("json");
      const r = await judgeAnswer(
        judge.llm,
        judge.tracer,
        settingsOf(judge, user),
        { user, session: b.session },
        { front: b.front, back: b.back },
        b.phrases,
        b.said,
      );
      const id = r.judgement
        ? Number(
            addJudgement.run(user, b.deck, b.card, Date.now(), r.step, r.judgement.rating, r.trace)
              .lastInsertRowid,
          )
        : null;
      return c.json({ judgement: r.judgement, step: r.step, id }, 200);
    })
    .openapi(judgeRoutes.rated, (c) => {
      setPicked.run(c.req.valid("json").rating, c.req.valid("param").id, c.get("user"));
      return c.body(null, 204);
    })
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
    .openapi(routes.getDeckSettings, (c) => {
      const row = readDeckSettings.get(c.get("user"), c.req.valid("param").deckId) as
        | { body: string }
        | undefined;
      return c.json(
        { settings: row ? (JSON.parse(row.body) as z.infer<typeof DeckSettings>) : null },
        200,
      );
    })
    .openapi(routes.putDeckSettings, (c) => {
      const settings = c.req.valid("json");
      writeDeckSettings.run(
        c.get("user"),
        c.req.valid("param").deckId,
        JSON.stringify(settings),
        Date.now(),
      );
      return c.json({ settings }, 200);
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
