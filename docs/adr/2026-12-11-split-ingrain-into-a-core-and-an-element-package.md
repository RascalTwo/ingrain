# Split Ingrain into a core and an element package

Status: Accepted, 2026-12-11

## Context and Problem Statement

The Claude certification study site ran its own Leitner-box scheduler while Ingrain ran FSRS, and Joseph wanted one engine, so that Ingrain's features reach every site that embeds it instead of being forked. Ingrain was one page script (`src/app.ts`, ~1,500 lines) mixing the deck model, FSRS replay, the answer matcher, the card UI, sync, sign-in and settings. Another site could not use any of it without copying it.

## Decision

The repo is the package `@rascaltwo/ingrain`, laid out as `RascalTwo/pairwise-sorter` is, and the Ingrain app is one host of it:

- `"."` (`src/core/`) is the logic core, with no DOM and no storage: the deck model and its guard, cards, the closed-set matcher, the retention buckets, the log merge used for sync, and `Schedule`, which replays an append-only log of `[itemId, ts, rating]` events through FSRS. `Schedule` schedules any item with an `id`, so a host can schedule skills (and serve a fresh question from the due one) as well as cards. It never stores anything: it fires `change` and the host saves `schedule.log` however it likes.
- `"./element"` (`src/element/`) registers `<ingrain-drill>`: it shows a card, takes a typed answer or a pick of four, grades it, and fires `change`, `shown`, `reveal`, `review` and `done`. It takes a core `Schedule` (`.schedule`), so the app's status line, buckets and sync share the schedule the drill records on. It lives in shadow DOM, themed by `--ingrain-*` custom properties and `::part()`.
- The app (`src/app.ts`) keeps loading decks, the browser log, sync, the account, the deck library and the goal panel. Deck ids, card ids (`<note>::<template>`) and the review-log format are unchanged, so every existing history carries over.
- As in pairwise-sorter, the compiled `dist/` is committed and the manifest has no script npm treats as a build step, so `npm i github:RascalTwo/ingrain` copies files and builds nothing. The app's `build` script became `site`, and the app now builds into `site/` (served by the server and copied into the image), since `dist/` holds the library. `tests/package.test.ts` fails when `dist/` is stale, and checks that a packed copy imports in plain Node.
- `sideEffects` lists `src/element/index.ts` as well as its `dist/` twin: the app imports the source, and without it the bundler drops the import that registers the element.
- TypeDoc API docs and a minimal external host (`docs/demo/`, which imports the package by name) are built into `site/docs/` and served at `/docs/` on the app. TypeDoc 0.28 can't load TypeScript 7, which this repo is on, so it runs from `tools/typedoc/` with its own TypeScript 6.

The AI judge stays in the app and out of the library (Joseph: the library must not have to configure or use it). The element only offers an optional hook: it fires `reveal` with the matcher's verdict, shows whatever the host puts in its `judged` slot, and `suggest(cardId, rating)` moves the highlighted rating. The app's judge client listens for it; a host that ignores it keeps the matcher's suggestion. Answering by voice is gone altogether (see its ADR).

Accepted trade-offs: a generated folder in git and `npm run compile` after every library change (the test keeps it honest); a git install also installs the server's runtime dependencies (hono, zod, OpenTelemetry), which a host never imports; a second, tiny package for TypeDoc.

## Alternatives Considered

- A separate repo for the library: a clean dependency list, but every Ingrain change would span two repos and two releases, and the app is the library's main user.
- npm workspaces (`packages/core`, `packages/element`, `apps/ingrain`): the textbook monorepo, but a git URL can't install a workspace member, which is how pairwise-sorter's consumers install.
- Export `src/*.ts` instead of a committed `dist/`: Node won't strip types under `node_modules`, so plain Node hosts couldn't import it.
- The judge client inside the element: every host would get it, but it needs an Ingrain account, the server's saved tokens and the `JUDGE_USERS` allowlist, so no other host could use it.
- Element owns its log (a `log` property in, `change` out): simpler for a one-view host, but the app would replay a second copy for its status, buckets and sync.
- Light DOM for the element, so page CSS styles it: themeable by any rule, but the page's styles would also leak into the card and break it on other sites.
- Move server dependencies to devDependencies to keep installs lean: the image prunes devDependencies, so the server would lose them; revisit if the server moves to its own package.

## More Information

- Pattern: pairwise-sorter's `docs/adr/2026-11-22-commit-the-compiled-dist-so-git-installs-need-no-build.md`; npm's rule for building git dependencies is in pacote's `lib/git.js` (`scripts.build`, `prepare`, `prepack`, the install scripts).
- Goal and FSRS settings: [2026-12-11-schedule-toward-a-goal-and-pass-fsrs-settings-through.md](2026-12-11-schedule-toward-a-goal-and-pass-fsrs-settings-through.md).
- Revisit the TypeDoc workaround when TypeDoc supports TypeScript 7.
