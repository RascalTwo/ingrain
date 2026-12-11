# Ingrain

Spaced repetition in a browser tab: answer out loud or by typing, and the FSRS scheduler decides when you next see each card. Signed out, progress stays in the browser; signed in, your review history and decks follow your account. Live at https://ingrain.rascaltwo.com.

## Run it

```sh
npm ci
npm run dev        # the page alone, browser-only (no server, so no sign-in)
npm run check      # format, lint, types, server tests, build, browser tests
```

The server needs Cognito settings: `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_DOMAIN` (`npm run build && npm start`). Their values are the outputs of `tofu -chdir=infra output`.

Optional: the AI judge needs `JUDGE_KEY` (32 random bytes, base64; it encrypts saved tokens) and `JUDGE_USERS` (comma-separated Cognito `sub`s allowed to use it). Tracing needs `PHOENIX_URL` (and `PHOENIX_API_KEY` when Phoenix has auth on). Without them the app runs with the matcher only and no tracing.

## Layout

- `index.html`, `src/`: the page (vanilla TypeScript, built by Vite). `src/auth.ts` is sign-in.
- `server/`: the API and static host (Hono, SQLite via `node:sqlite`); tests run it in-process.
- `tests/`: Playwright against `vite preview`, with fakes for the API, Cognito, speech and the on-device model.
- `infra/`: the Cognito pool in OpenTofu (`aws sso login --profile homelab` first).
- `docs/adr/`: why it is built this way.

## Deploy

Every push to `main` runs CI; once it passes, the image moves to `ghcr.io/rascaltwo/ingrain:latest` and a signed notice tells the home lab to pull it. `/health` reports the running commit.
