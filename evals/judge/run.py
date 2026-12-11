"""Judge eval: score ways of asking a model to judge a narrated flashcard answer.

  python3 -I evals/judge/run.py <strategy> <model> [--ollama http://127.0.0.1:11434]

strategy:
  oneshot     the model writes the whole judgement as JSON (point verdicts, wrong?, hedged?, rating)
  decomposed  one tiny question per point (hit/partial/missed), one "said anything wrong?", one
              "hedged?", each answered with one token read from the logprobs (Jev-style); the rating
              comes from rule() below, not the model
model: an Ollama model name, "s1:<name>" for Ollama's native decision API, or "claude:<alias>" for
       headless Claude Code (oneshot only).
Writes results/<strategy>__<model>.json and prints the scores.
"""
import json, math, re, statistics, subprocess, sys, time, urllib.request
from pathlib import Path

HERE = Path(__file__).parent
DATA = json.loads((HERE / "cases.json").read_text())
VERDICTS = ["hit", "partial", "missed"]

# Definitions say what does NOT count: in the code-smell eval that was the biggest lever.
POINT_RULES = (
    "hit: the learner expressed this idea, in any words. Speech-to-text slips (misspelled or misheard "
    "words that clearly mean the right thing) still count as a hit.\n"
    "partial: they named it or gestured at it but without its meaning, mixed it up, or were vague.\n"
    "missed: they did not express it, or said the opposite. Filler, hedging and other points do not count."
)
WRONG_RULE = (
    "Wrong means the learner stated something that contradicts the back or is factually false. "
    "Leaving things out, hedging, filler, and speech-to-text slips are NOT wrong."
)
HEDGE_RULE = (
    "Hedging means the learner sounded unsure: 'I think', 'I guess', 'not sure', 'let me think', "
    "'something like that', ending on a question. Garbled speech-to-text alone is NOT hedging."
)
SPAN_RULE = "Spans are copied word for word from the learner's answer, never reworded."
RATING_RULE = (
    "1 Again: no point hit, or only vague gestures plus something wrong. 2 Hard: some of it, with gaps "
    "or an error. 3 Good: every point hit, nothing wrong, but hedged. 4 Easy: every point hit, nothing "
    "wrong, no hedging."
)


def rule(points, wrong, hedged):
    """The rating from the judgement's parts, so a small model never has to weigh them."""
    hits = points.count("hit")
    if hits == 0 and (wrong or "partial" not in points):
        return 1
    if hits == len(points) and not wrong:
        return 3 if hedged else 4
    return 2


POINTS = "quotes"  # "quotes": the back's own phrases (what the panel shows); "paraphrase": round 1's


def card_text(card, said):
    pts = "\n".join(f"{i + 1}. \"{p}\"" for i, p in enumerate(card[POINTS == "quotes" and "quotes" or "points"]))
    return (f"Flashcard front: {card['front']}\nBack: {card['back']}\nKey points:\n{pts}\n\n"
            f"The learner answered out loud (speech-to-text): \"{said}\"")


# ─── backends ────────────────────────────────────────────────────────────────
OLLAMA = "http://127.0.0.1:11434"


def post(path, body, timeout=300):
    req = urllib.request.Request(OLLAMA + path, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def choose(model, state, question, labels):
    """-> label with the highest probability, one token deep (Jev's trick)."""
    if model.startswith("s1:"):
        letters = "ABCDEFGH"[: len(labels)]
        a = post("/v1/systemone", {"model": model[3:], "state": state, "questions": {"q": {
            "type": "choice", "instructions": question, "criteria": dict(zip(letters, labels))}}})
        p = a["answers"]["q"]["probabilities"]
        return labels[max(range(len(labels)), key=lambda i: p.get(letters[i], 0.0))]
    prompt = f"{state}\n\n{question}\nAnswer with exactly one of: {', '.join(labels)}.\nAnswer:"
    out = post("/api/chat", {"model": model, "messages": [{"role": "user", "content": prompt}],
                             "stream": False, "logprobs": True, "top_logprobs": 20, "think": False,
                             "options": {"num_predict": 1, "temperature": 0}})
    best = {}
    for t in out.get("logprobs", [{}])[0].get("top_logprobs", []):
        k = t["token"].strip().lower()
        for l in labels:
            if l.lower().startswith(k) and k:
                best[l] = max(best.get(l, -math.inf), t["logprob"])
    return max(best, key=best.get) if best else None


EXCERPTS = None  # --excerpts <model>: who copies out the excerpts, for decision-only models like d1


def generate(model, state, question):
    """A short free-text answer (an excerpt)."""
    out = post("/api/chat", {"model": EXCERPTS or model, "stream": False, "think": False,
                             "messages": [{"role": "user", "content": f"{state}\n\n{question}"}],
                             "options": {"num_predict": 60, "temperature": 0}})
    return out["message"]["content"].strip().strip('"').strip() or None


SCHEMA = {
    "type": "object",
    "properties": {
        "points": {"type": "array", "items": {"type": "string", "enum": VERDICTS}},
        "wrong": {"type": "boolean"},
        "hedged": {"type": "boolean"},
        "rating": {"type": "integer", "minimum": 1, "maximum": 4},
        "spans": {"type": "array", "items": {"type": "string"}},
        "wrong_span": {"type": "string"},
    },
    "required": ["points", "spans", "wrong", "wrong_span", "hedged", "rating"],
}


def oneshot_prompt(card, said):
    return (f"{card_text(card, said)}\n\nJudge the answer.\n{POINT_RULES}\n{WRONG_RULE}\n{HEDGE_RULE}\n"
            f"{RATING_RULE}\n{SPAN_RULE}\nReply with only JSON: {{\"points\": [one verdict per key point, in order], "
            f"\"spans\": [for each key point, the learner's words that express it, or \"\" if missed], "
            f"\"wrong\": true|false, \"wrong_span\": \"the learner's wrong words, or empty\", "
            f"\"hedged\": true|false, \"rating\": 1-4}}")


def oneshot(model, card, said):
    prompt = oneshot_prompt(card, said)
    if model.startswith("claude:"):
        r = subprocess.run(
            ["claude", "-p", "--model", model[7:], "--effort", "low", "--strict-mcp-config",
             "--mcp-config", '{"mcpServers":{}}', "--setting-sources", "", "--disable-slash-commands",
             "--tools", "", "--output-format", "json", prompt],
            capture_output=True, text=True, timeout=180, cwd="/tmp")
        text = json.loads(r.stdout)["result"]
    else:
        out = post("/api/chat", {"model": model, "messages": [{"role": "user", "content": prompt}],
                                 "stream": False, "format": SCHEMA, "think": False,
                                 "options": {"temperature": 0}})
        text = out["message"]["content"]
    m = re.search(r"\{.*\}", text, re.S)
    j = json.loads(m.group(0)) if m else None
    if not j or len(j.get("points", [])) != len(card["points"]):
        return None
    j["spans"] = [s or None for s in (j.get("spans") or [])][: len(j["points"])]
    j["spans"] += [None] * (len(j["points"]) - len(j["spans"]))
    j["wrong_span"] = j.get("wrong_span") or None
    return j


def decomposed(model, card, said):
    state = card_text(card, said)
    points = [choose(model, state, f"Key point {i + 1}: \"{p}\"\nDid the learner express it?\n{POINT_RULES}",
                     VERDICTS) for i, p in enumerate(card["points"])]
    wrong = choose(model, state, f"Did the learner say anything wrong?\n{WRONG_RULE}", ["Yes", "No"])
    hedged = choose(model, state, f"Did the learner hedge?\n{HEDGE_RULE}", ["Yes", "No"])
    if None in points or wrong is None or hedged is None:
        return None
    copy = "Copy, word for word, the part of the learner's answer that {}. Reply with only those words."
    spans = [None if v == "missed" else generate(model, state, copy.format(f"expresses key point {i + 1}"))
             for i, v in enumerate(points)]
    wrong_span = generate(model, state, copy.format("is wrong")) if wrong == "Yes" else None
    j = {"points": points, "spans": spans, "wrong": wrong == "Yes", "wrong_span": wrong_span,
         "hedged": hedged == "Yes"}
    j["rating"] = rule(j["points"], j["wrong"], j["hedged"])
    return j


# ─── scoring ─────────────────────────────────────────────────────────────────
def words(t):
    return re.findall(r"[a-z0-9']+", (t or "").lower())


def f1(a, b):
    a, b = words(a), words(b)
    common = sum(min(a.count(w), b.count(w)) for w in set(a))
    return 0.0 if not common else 2 * common / (len(a) + len(b))


def span_scores(ok):
    """Excerpts the panel highlights: word overlap with the gold excerpt, and whether it is verbatim
    (the panel can only highlight words that are really in the answer)."""
    pairs = [(g, w, r["said"]) for r in ok for g, w in zip(r["gold"]["spans"], r["got"]["spans"]) if g]
    pairs += [(r["gold"]["wrong_span"], r["got"]["wrong_span"], r["said"]) for r in ok if r["gold"]["wrong_span"]]
    got = [(g, w, s) for g, w, s in pairs if w]
    return {
        "span_f1": sum(f1(g, w) for g, w, _ in pairs) / max(1, len(pairs)),
        "span_verbatim": sum(w.lower() in s.lower() for _, w, s in got) / max(1, len(got)),
    }


def main():
    global OLLAMA
    args = sys.argv[1:]
    if "--ollama" in args:
        i = args.index("--ollama")
        OLLAMA = args[i + 1]
        del args[i : i + 2]
    global POINTS, EXCERPTS
    if "--excerpts" in args:
        i = args.index("--excerpts")
        EXCERPTS = args[i + 1]
        del args[i : i + 2]
    if "--paraphrase" in args:
        args.remove("--paraphrase")
        POINTS = "paraphrase"
    strategy, model = args
    judge = {"oneshot": oneshot, "decomposed": decomposed}[strategy]
    rows = []
    for c in DATA["cases"]:
        card = DATA["cards"][c["card"]]
        t0 = time.perf_counter()
        try:
            j = judge(model, card, c["said"])
        except Exception as e:  # a failed call is a scored failure, not a crash
            print(f"  {c['id']}: {type(e).__name__}: {e}", file=sys.stderr)
            j = None
        secs = time.perf_counter() - t0
        rows.append({"id": c["id"], "said": c["said"],
                     "gold": {k: c[k] for k in ("points", "wrong", "rating", "spans", "wrong_span")}, "got": j,
                     "secs": round(secs, 2)})
        print(f"  {c['id']:18} {secs:5.1f}s {j and j['rating']} (gold {c['rating']})", file=sys.stderr)

    ok = [r for r in rows if r["got"]]
    pts = [(g, w) for r in ok for g, w in zip(r["gold"]["points"], r["got"]["points"])]
    score = {
        "strategy": strategy, "model": model, "cases": len(rows), "invalid": len(rows) - len(ok),
        "points_exact": sum(g == w for g, w in pts) / max(1, len(pts)),
        "points_hit_vs_not": sum((g == "hit") == (w == "hit") for g, w in pts) / max(1, len(pts)),
        "wrong_acc": sum(r["got"]["wrong"] == r["gold"]["wrong"] for r in ok) / max(1, len(ok)),
        "rating_exact": sum(r["got"]["rating"] == r["gold"]["rating"] for r in ok) / len(rows),
        "rating_within1": sum(abs(r["got"]["rating"] - r["gold"]["rating"]) <= 1 for r in ok) / len(rows),
        "rating_by_rule_exact": sum(rule(r["got"]["points"], r["got"]["wrong"], r["got"]["hedged"])
                                    == r["gold"]["rating"] for r in ok) / len(rows),
        "secs_p50": statistics.median(r["secs"] for r in rows),
        **span_scores(ok),
    }
    (HERE / "results").mkdir(exist_ok=True)
    name = f"{strategy}{'' if POINTS == 'quotes' else '-para'}__{model}{'+' + EXCERPTS if EXCERPTS else ''}".replace(
        ":", "_").replace("/", "_") + ".json"
    (HERE / "results" / name).write_text(json.dumps({"score": score, "rows": rows}, indent=1))
    print(json.dumps(score))


if __name__ == "__main__":
    main()
