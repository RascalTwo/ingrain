# Remove answering by voice and the assistant

Status: Accepted, 2026-12-11

## Context and Problem Statement

Ingrain answered by voice (Chrome's speech recognition, on-device where available, with "lock it in" to commit and spoken ratings) and had an assistant behind the wake word "ingrain" (Chrome's on-device model narrowing the deck by tag). Splitting the app into a library raised whether `<ingrain-drill>` should carry voice. Joseph no longer sees the value of answering by voice and uses neither feature.

## Decision

Voice, the wake word and the assistant are removed from the app and are not in the library. Answers are typed, or picked (click or keys 1–4) on pick cards. A deck's `defaultTags` still narrows what is studied when it opens; there is no way left to change the tag filter mid-session.

## Alternatives Considered

- Keep voice in `<ingrain-drill>`: every host would get it for free, but it is the most code and the most tests in the player for a feature nobody uses.
- Keep the assistant, typed ("ingrain …" in the answer box): a tag picker would serve typing better than a language model, and nobody asked for either.

## More Information

- The code and its tests are in git history before this change (`src/app.ts` "voice" and "assistant" sections, `tests/drill.spec.ts` "answering by voice" and "speaking to the assistant").
- Revisit with a plain tag picker if changing the filter mid-session is missed.
