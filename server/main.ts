// Starts Ingrain: checks its settings, opens the database, verifies Cognito tokens, serves the page and the API.
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { z } from "zod";
import { createApp } from "./app.ts";

const env = z
  .object({
    COGNITO_USER_POOL_ID: z.string().min(1),
    COGNITO_CLIENT_ID: z.string().min(1),
    COGNITO_DOMAIN: z.url(),
    DATA_DIR: z.string().default("data"),
    PORT: z.coerce.number().int().default(8080),
    GIT_SHA: z.string().default("dev"),
    STATIC_DIR: z.string().default("dist"),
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
} = env.data;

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
