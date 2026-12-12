# Ingrain

Spaced repetition in a browser tab: type the answer, and the FSRS scheduler decides when you next see each card. Set a goal ("95% by March 1, 9:00") and nothing is scheduled past it. Signed out, progress stays in the browser; signed in, your review history and decks follow your account. Live at https://ingrain.rascaltwo.com.

## Use it as a library

```sh
npm i github:RascalTwo/ingrain
```

Installing from GitHub needs no build: the compiled `dist/` is committed. Pin a commit (`github:RascalTwo/ingrain#<sha>`) for a stable API.

```js
import { Schedule, Rating } from "@rascaltwo/ingrain";
import "@rascaltwo/ingrain/element"; // registers <ingrain-drill>

const saved = JSON.parse(localStorage.getItem("log") ?? "[]");
const schedule = new Schedule({
  log: saved,
  goal: { retention: 0.95, by: Date.parse("2027-03-01T09:00") },
});

const drill = document.querySelector("ingrain-drill");
drill.addEventListener("change", () => localStorage.setItem("log", JSON.stringify(schedule.log))); // the library stores nothing
drill.schedule = schedule;
drill.deck = deck; // { id, name, templates, notes }: the deck format

// or schedule anything with an id yourself, a skill say, and serve your own question for it
const next = schedule.next([{ id: "skill:mcp" }, { id: "skill:agents", weight: 2 }]);
schedule.review(next.id, Rating.Good);
```

Any ts-fsrs setting passes through (`new Schedule({ fsrs: { request_retention: 0.92 } })`, or a function of the review's time). Theme the element with `--ingrain-*` custom properties and `::part()`. To bring your own answer judge, listen for the element's `reveal` event and call `drill.suggest(cardId, rating)`; without one, the closed-set matcher suggests the rating. API reference and a minimal host: <https://ingrain.rascaltwo.com/docs/api/> and <https://ingrain.rascaltwo.com/docs/demo/>.

## Run it

```sh
npm ci
npm run dev        # the page alone, browser-only (no server, so no sign-in)
npm ci --prefix tools/typedoc   # once: TypeDoc, with the TypeScript 6 it needs
npm run check      # format, lint, types, unit tests, site build, browser tests
npm run compile    # after changing src/core or src/element: rebuild dist/ and commit it
```

The server needs Cognito settings: `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_DOMAIN` (`npm run site && npm start`). Their values are the outputs of `tofu -chdir=infra output`.

Optional: the AI judge needs `JUDGE_KEY` (32 random bytes, base64; it encrypts saved tokens) and `JUDGE_USERS` (comma-separated Cognito `sub`s allowed to use it). Tracing needs `PHOENIX_URL` (and `PHOENIX_API_KEY` when Phoenix has auth on). Without them the app runs with the matcher only and no tracing.

## Layout

- `src/core/`, `src/element/`: the library, compiled into the committed `dist/`. `docs/demo/` is a minimal host of it.
- `index.html`, `src/app.ts`: the Ingrain app, one host of the library (vanilla TypeScript, built by Vite into `site/` with the API docs). `src/auth.ts` is sign-in.
- `server/`: the API and static host (Hono, SQLite via `node:sqlite`): review logs, decks and deck settings; tests run it in-process.
- `tests/`: Playwright against `vite preview`, with fakes for the API and Cognito; `tests/package.test.ts` checks the package as a host installs it.
- `infra/`: the Cognito pool in OpenTofu (`aws sso login --profile homelab` first).
- `docs/adr/`: why it is built this way.

## Deploy

Every push to `main` runs CI; once it passes, the image moves to `ghcr.io/rascaltwo/ingrain:latest` and a signed notice tells the home lab to pull it. `/health` reports the running commit.
