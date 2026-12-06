# Ingrain: notes for agents

Read `README.md` for layout and commands, and `docs/adr/` before changing hosting, sign-in, the name or the player's stack. `npm run check` must pass before a push; a push to `main` deploys.

- Tests find things by role or the page's ids; the browser tests never touch the network (see `tests/helpers.ts`).
- Server rows are keyed by the token's `sub`; never take a user id from a request.
- Storage keys start with `ingrain:`.

## Terms

- **deck**: a JSON file of templates and notes the learner brings (or saves to their account); its `id` keys its history.
- **note**: one thing to learn (a person, a fact), with fields; each template that its fields satisfy makes one card from it.
- **card**: a note shown through a template; its id is `<note>::<template>`.
- **pick card**: a card answered by choosing the right note's image out of four, the wrong ones from the note's `similar` list.
- **review event**: `[cardId, timestamp, rating]`, appended to a deck's review log; an event's identity is its content, so syncing is a union.
- **merge ask**: the one-time question when an account first meets a deck in a browser holding reviews the account lacks: "This browser has N reviews not in your account. Add them?"
- **wake word**: "ingrain" (or a known mishearing of it) anywhere in what is said; the words after it are a command for the assistant, not an answer.
