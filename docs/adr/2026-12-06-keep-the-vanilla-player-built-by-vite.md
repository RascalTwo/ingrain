# Keep the vanilla TypeScript player, built by Vite

Status: Accepted, 2026-12-06

## Context and Problem Statement

Joseph's house stack for a browser app is React 19 + Vite + TypeScript. The player arrived as ~1,200 lines of vanilla TypeScript built by the viz toolchain, with 58 browser tests covering its hard parts: voice answers, FSRS scheduling, answer matching, pick cards. Moving it into its own repo forced a choice of how it is built.

## Decision

Keep the player's code as vanilla TypeScript (no framework) and build it with Vite; its browser tests moved from the viz harness (puppeteer + vitest) to Playwright against `vite preview`, per the house testing rule. Joseph asked for speed of delivery first; the rewrite would have re-earned behaviour the tests already prove.

Accepted trade-off: new screens are written with DOM calls rather than components. Not adopted yet from the house stack, for the same reason: coverage merging, Allure, given/when/then step helpers and screenshot baselines.

## Alternatives Considered

- Rewrite in React 19 per the house stack: consistent with Joseph's other apps, but a rewrite of every working, tested behaviour for no user-visible gain.

## More Information

Revisit (and move to React) if the app grows real screens beyond sign-in and the deck list.
