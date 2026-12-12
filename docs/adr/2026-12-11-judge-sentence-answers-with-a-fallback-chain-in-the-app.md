# Judge sentence answers with a fallback chain in the app

Status: Accepted, 2026-12-11

## Context and Problem Statement

The closed-set matcher picks the nearest of a deck's answers, which works for names but not for a sentence-long answer, where what matters is which ideas of the back the learner got, missed or got wrong. Joseph wanted an AI judge that breaks an answer down point by point and suggests the rating, using his home PC's GPU when it is free and his Claude plan when it isn't. A spike served the judge to Claude Code through an MCP server and an MCP App panel; he then chose to study only in the app.

## Decision

The server judges, through a fixed chain per answer: the learner's own OpenAI-compatible endpoint (small one-token questions read from logprobs, 5 s limit), then Claude Haiku run headless (`claude -p`) on the learner's `claude setup-token`, then nothing, in which case the page keeps the matcher's suggestion. A card whose answer is four or more words is always judged; a shorter one is judged only when the matcher rejects what was said (the matcher is instant and exact when it accepts), with the whole answer as its one key point. The key phrases of the back are pulled fresh when a card is shown (no cache, so a bad split never sticks), which also loads the model before the flip. The rating always comes from one fixed rule over the parts (no point hit → Again, some → Hard, all but hedged → Good, all and crisp → Easy), whichever step judged.

- No MCP server or MCP App: everything is in Ingrain itself.
- Each judgement's suggestion and the rating the learner then picked go in a separate `judgements` table, not in the review log, so review events keep their `[cardId, ts, rating]` shape and their sync-by-content.
- Saved endpoint keys and Claude tokens are encrypted with AES-256-GCM under `JUDGE_KEY` and never sent back to the page.
- Only accounts listed in `JUDGE_USERS` may use the judge. Sign-up is open, and the server fetches whatever endpoint URL a user saves from inside the home lab, so an open judge would let anyone make the server send requests into the lab, or spend its GPU.
- The image installs Claude Code (pinned) for the Haiku step.

## Alternatives Considered

- Keep the MCP server and judge inside Claude Code sessions: best judge at no setup, but studying would need a Claude Code session, and Joseph studies in the app.
- One prompt for every step: simplest, but gemma4:12b scored 81% that way against 91% asked in small questions (`evals/judge`).
- Let the model pick the rating: the rule matched or beat the model's own rating in every eval run but one (Haiku 97% by rule).
- Cache each card's key phrases: one call per card ever, but a bad split stays until the back changes.
- Store the suggestion on each review event: one table, but it changes the review-log format that exports, imports and sync rely on.
- Block private addresses instead of an allowlist: the intended endpoint is itself a private (tailnet) address.

## More Information

- Code: `server/judge.ts` (chain, prompts, rule), `src/judge.ts` (which answers are judged, the judgement view).
- Eval and results: `evals/judge/README.md`. Grow it from real overrides: rows in `judgements` where `picked` differs from `suggested`.
- The home PC side (a gatekeeper that answers 503 when the GPU is busy) lives in the homelab repo.
- Revisit `JUDGE_USERS` if other learners should get the judge with their own Claude tokens only (no endpoint URL).
