# The deck names the confusables for r2-drill's pick cards

Status: Accepted, 2026-12-06

## Context and Problem Statement

r2-drill gained a pick card: it shows a name and the learner picks the right face out of four. The three wrong faces decide whether the card is any use. Random strangers are easy to rule out. The useful wrong options are people the learner would actually confuse with the right one: similar faces, similar names, people on the same team. The page is a generic player that knows nothing about any one deck, and runs in a browser with no model to compare faces.

## Decision

A template marks itself as a pick card with `pick: "<field>"`, the field holding each option's image URL. A note may carry `similar: [noteId, …]`, the notes easiest to confuse with it, best first. The page offers the right note plus the first three `similar` notes that are in play under the current tag filter, then fills any gap with random notes in play, and shuffles the four.

The deck builder decides who is similar, not the page. For the Source Allies deck (`sai-jm-snippets/drill-decks/generate-sourceallies.ts`) that means two look-alikes from photo embeddings, then a similar name, then a current project teammate, repeating. Only the neighbour ids go into the deck; the embeddings are thrown away.

A pick is graded automatically, as typed answers are: right suggests Good, wrong suggests Again, and the learner can still choose any rating. Options are chosen by click, by keys 1–4, or by saying the number, with no "lock it in", because one word is the whole answer.

## Alternatives Considered

- **The page computes similarity**: it would need a face model in the browser and would tie the generic player to faces. Rejected.
- **Random wrong options only**: no deck work needed, but easy cards that teach little. Kept only as the fallback.
- **Self-graded "picture the face, then flip"** (Anki's way): needs no options, but makes it easy to believe you remembered. Rejected as the default.

## More Information

The look-alikes first came from a general image embedding (`embeddinggemma-2` vision, through Ollama), which matches hair, glasses and lighting as well as faces. On 2026-12-06 the builder switched to a face-recognition model, as planned, and only the builder changed: AuraFace-v1 (`glintr100.onnx`, Apache-2.0) with the YuNet detector and ArcFace 5-point alignment. On 10 random teammates, judged by eye, its top-5 look-alikes beat OpenCV SFace's 7 to 3; the two models shared only about 1.2 of 5 neighbours on average. InsightFace's `buffalo_l` was ruled out because its weights are licensed for non-commercial research only.
