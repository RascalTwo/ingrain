# Judge eval

Can a model judge a narrated flashcard answer the way the learner would? `cases.json` holds 8 cards and 32 spoken-style answers (full, partial, wrong, "I don't know", filler, speech-to-text slips), each with the expected verdict per key point (an exact phrase of the card's back), whether anything said was wrong, the excerpts of the answer that express each point or are wrong, and a rating. `run.py` scores one way of asking one model against them; results land in `results/`.

```sh
python3 -I evals/judge/run.py oneshot claude:haiku                     # headless Claude Code
python3 -I evals/judge/run.py decomposed gemma4:12b-it-q4_K_M --ollama http://127.0.0.1:11434
```

- **oneshot**: the model writes the whole judgement as JSON.
- **decomposed**: one small question per key point (one token read from the logprobs, as Jev does), one "said anything wrong?", one "hedged?", then a short copy-the-words question per excerpt.
- The rating comes from `rule()` (no point hit → Again; some → Hard; all, hedged → Good; all, crisp → Easy). It reproduces 31 of the 32 labelled ratings, and on real model output it matched or beat the model's own rating in every round-2 run but one.

## Results (2026-12-10)

Round 2: points are exact phrases of the back and excerpts are scored, as the panel shows them. Home PC: RTX 4070 Ti SUPER 16 GB, Ollama 0.40.16. Claude: `claude -p --model haiku --effort low` with MCP servers, settings, commands and tools off.

| Setup                                             | Rating (rule) | Within one | Points exact | Wrong caught | Excerpt overlap | Verbatim | p50 per card |
| ------------------------------------------------- | ------------- | ---------- | ------------ | ------------ | --------------- | -------- | ------------ |
| Claude Haiku, headless, oneshot                   | **97%**       | 100%       | **99%**      | **100%**     | **93%**         | 100%     | 3.8 s        |
| gemma4:12b, decomposed                            | 91%           | 97%        | 91%          | 97%          | 86%             | 100%     | 1.7 s        |
| gemma4:12b, oneshot                               | 81%           | 94%        | 87%          | 94%          | 82%             | 100%     | 1.3 s        |
| qwen3.5:9b, decomposed                            | 81%           | 91%        | 82%          | 94%          | 75%             | 94%      | 1.4 s        |
| qwen3.5:4b, decomposed                            | 75%           | 88%        | 75%          | 94%          | 66%             | 80%      | 1.8 s        |
| qwen3.5:4b, oneshot                               | 75%           | 97%        | 83%          | 75%          | 59%             | 100%     | 1.2 s        |
| qwen3.5:9b, oneshot                               | 69%           | 91%        | 78%          | 81%          | 66%             | 100%     | 1.5 s        |
| d1:3b decisions + qwen3.5:4b excerpts, decomposed | 50%           | 78%        | 55%          | 88%          | 75%             | 76%      | 0.7 s        |

d1:3b is a decision-only model: Ollama refuses it chat ("does not support chat"), so it can't copy out excerpts and runs with `--excerpts qwen3.5:4b`. It marked 74 of the 76 points "hit": it agrees with nearly anything rather than judging. In round 1 (paraphrased points) it scored 56%.

- Exact phrases of the back made Haiku's point verdicts better (89% → 99%).
- Asking in small pieces lifts gemma4:12b by ~10 points; it does nothing for Haiku's ceiling and less for the qwen models.
- Local timings need the GPU to themselves: with LM Studio holding 11 GB the same gemma4 case took 10-17 s.

## Caveats

- 32 cases; one case is 3 points. Only 2 cases are labelled Good.
- Cases and labels were written by Claude, which may favour a Claude judge. Spot-check them, and grow the set from real overrides (a rating the learner picks over the suggestion).
