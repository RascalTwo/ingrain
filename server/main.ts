// Starts Ingrain: checks its settings, opens the database, verifies Cognito tokens, serves the page and the API.
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { z } from "zod";
import { trace } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createApp } from "./app.ts";
import { realLlm } from "./judge.ts";

const env = z
  .object({
    COGNITO_USER_POOL_ID: z.string().min(1),
    COGNITO_CLIENT_ID: z.string().min(1),
    COGNITO_DOMAIN: z.url(),
    DATA_DIR: z.string().default("data"),
    PORT: z.coerce.number().int().default(8080),
    GIT_SHA: z.string().default("dev"),
    STATIC_DIR: z.string().default("site"),
    // The AI judge: off unless JUDGE_KEY is set (32 bytes, base64; it encrypts saved tokens).
    JUDGE_KEY: z
      .base64()
      .refine((k) => Buffer.from(k, "base64").length === 32, "must be 32 bytes")
      .optional(),
    JUDGE_USERS: z.string().default(""),
    // Phoenix's base URL; traces go to PHOENIX_URL/v1/traces. Unset: no tracing.
    PHOENIX_URL: z.url().optional(),
    // A Phoenix system API key, when Phoenix has auth on (its default).
    PHOENIX_API_KEY: z.string().min(1).optional(),
  })
  .safeParse(process.env);
if (!env.success) {
  console.error(
    `ingrain: bad settings: ${env.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
  );
  process.exit(1);
}
const {
  COGNITO_USER_POOL_ID,
  COGNITO_CLIENT_ID,
  COGNITO_DOMAIN,
  DATA_DIR,
  PORT,
  GIT_SHA,
  STATIC_DIR,
  JUDGE_KEY,
  JUDGE_USERS,
  PHOENIX_URL,
  PHOENIX_API_KEY,
} = env.data;

if (PHOENIX_URL) {
  // Batched and sent in the background: Phoenix being down loses traces, never a judgement.
  const exporter = new OTLPTraceExporter({
    url: `${PHOENIX_URL.replace(/\/$/u, "")}/v1/traces`,
    ...(PHOENIX_API_KEY ? { headers: { authorization: `Bearer ${PHOENIX_API_KEY}` } } : {}),
  });
  trace.setGlobalTracerProvider(
    new TracerProvider({
      resource: resourceFromAttributes({
        "service.name": "ingrain",
        "openinference.project.name": "ingrain",
      }),
      spanProcessors: [new BatchSpanProcessor({ exporter })],
    }),
  );
}

const verifier = CognitoJwtVerifier.create({
  userPoolId: COGNITO_USER_POOL_ID,
  clientId: COGNITO_CLIENT_ID,
  tokenUse: "access",
});
const db = new DatabaseSync(path.join(DATA_DIR, "ingrain.db"));
db.exec("PRAGMA journal_mode = WAL");

const app = createApp({
  db,
  commit: GIT_SHA,
  ...(JUDGE_KEY
    ? {
        judge: {
          key: Buffer.from(JUDGE_KEY, "base64"),
          users: JUDGE_USERS.split(",")
            .map((u) => u.trim())
            .filter(Boolean),
          llm: realLlm,
          tracer: trace.getTracer("ingrain"),
        },
      }
    : {}),
  verify: async (token) => (await verifier.verify(token)).sub,
});
// What the page needs to sign in; all of it is public.
app.get("/config.json", (c) =>
  c.json({ clientId: COGNITO_CLIENT_ID, loginDomain: COGNITO_DOMAIN }),
);
app.use("/*", serveStatic({ root: STATIC_DIR }));

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`ingrain ${GIT_SHA} on :${info.port}`);
});
