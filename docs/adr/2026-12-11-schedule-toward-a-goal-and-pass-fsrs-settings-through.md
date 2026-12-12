# Schedule toward a goal, and pass FSRS's settings through

Status: Accepted, 2026-12-11

## Context and Problem Statement

Ingrain used ts-fsrs's defaults (fuzz on). The study site wanted to prepare for an exam on a date, and the first idea was an exam date that caps intervals and ramps the requested retention up over the last weeks. Joseph asked instead for something more general: "I want to have this percentage retained by this date (and time)", with FSRS's own settings open to callers so they can get whatever they want.

## Decision

- `Schedule` takes `fsrs`: any ts-fsrs settings, passed through, or a function of a review's time for anything time-dependent (a ramp, say). Ingrain's fuzz-on default stays underneath.
- A **goal** is `{ retention, by }`. From any review before `by`, FSRS is asked for the goal's retention and no interval may be longer than the whole days left; after `by`, the schedule's own settings apply again. The retention is asked for from the moment the goal is set, not ramped: that is what the learner said, and a host that wants a ramp passes `fsrs` as a function.
- ts-fsrs keeps Hard < Good < Easy by pushing intervals past its own `maximum_interval` (Easy can land two days past a one-day cap), so `replay` also moves any due date past the goal's time back to it.
- Each review is replayed with the settings in force at its own time, so a card's state doesn't shift from one day to the next just because time passed.
- In the app, a deck's goal and four FSRS settings (requested retention, maximum interval, fuzz, learning steps) sit in a folded Goal panel. They are kept per deck in the browser and, signed in, in a `deck_settings` row per account and deck (`GET`/`PUT /api/decks/:id/settings`), whether or not the deck is saved to the account, as review history is. On opening a deck the account's settings win; where it has none, the browser's go up to it. The last save wins.

## Alternatives Considered

- An exam date with a 30-day ramp to a higher retention: fewer reviews far out, but a fixed window to tune, and it answers a narrower question than the one asked.
- Only `maximum_interval` (no clamp): ts-fsrs's ordering rule breaks the promise near the goal.
- Replaying every review with today's settings: simpler, but every state moves daily as the days left shrink.
- The goal inside the saved deck JSON: no new table, but only for saved decks, and "Save this deck" would overwrite it.
- Settings only in the browser: no server change, but the goal would have to be typed again on each device.

## More Information

- Code: `src/core/schedule.ts` (`goalSettings`, `settingsAt`, `replay`), `src/app.ts` (the panel, `saveSettings`, `pullSettings`), `server/app.ts` (`deck_settings`).
- Part of [2026-12-11-split-ingrain-into-a-core-and-an-element-package.md](2026-12-11-split-ingrain-into-a-core-and-an-element-package.md).
