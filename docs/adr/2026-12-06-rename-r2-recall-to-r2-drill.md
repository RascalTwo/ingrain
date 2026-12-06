# Rename r2-recall to r2-drill

Status: Superseded by [2026-12-06-rename-r2-drill-to-ingrain.md](2026-12-06-rename-r2-drill-to-ingrain.md), 2026-12-06

## Context and Problem Statement

The spaced-repetition page at `viz-pages/r2-recall/` shares its name with `recall`, a separate local tool and agent skill that searches past chats, transcripts and screen recordings. Both turn up in the same agent sessions, and asking for "recall" could reach either one. The page was published in August 2026 and its only known user is its author, so renaming it now costs little and only gets harder later.

## Decision

The page is now `r2-drill` (`viz-pages/r2-drill/`, published at `/explorables/r2-drill/`). "Drill" describes what you do on the page and doesn't tie it to faces, since the page accepts any deck.

The rename covers what people or agents see: the folder, URL, title, hero, the export filename (`drill-<deck>-progress.json`) and the test names. Three things keep the old name on purpose:

- **`viz-pages/r2-recall/index.html`** is an unlisted page that redirects to `../r2-drill/` and keeps the query string and `#s=…` hash, so bookmarked sync links still work.
- **The `recall:` localStorage keys** stay as they are. Nobody sees them, they belong to the origin rather than the path (so moving the folder doesn't lose them), and renaming them would mean migration code running on the only copy of someone's review log.
- **The `r2-recall-sync` stack, Lambda and DynamoDB table** in SA Dev (`sai-jm-snippets/r2-recall-sync/`) stay as they are. Renaming the stack means deploying a new Function URL and copying the review history across, and nothing outside the page's code refers to it.

The voice wake word is still "recall" ("recall, skip the alumni"). It's a word you say to the page, not a tool name, and changing it would need new homophone handling and re-tested speech recognition.

## Alternatives Considered

- **Keep `r2-recall`**: no work, but agents and the author keep confusing the page with the `recall` tool.
- **`r2-faces`**: clear for today's deck, but the player knows nothing about faces and is meant for any deck.
- **`r2-retain`, `r2-flash`, `r2-cards`**: all workable. "Drill" was chosen as the shortest one that names the action.
- **Rename the localStorage keys and the AWS stack too**: a consistent name everywhere, at the cost of a data migration and a redeploy with no benefit to anyone.

## More Information

The deck generator moved from `sai-jm-snippets/recall-decks/` to `sai-jm-snippets/drill-decks/`. Delete the redirect page once old sync links are no longer in use.
