// The AI judge: splits a card's back into key phrases, then judges a learner's answer against them, through a
// fallback chain: the learner's own OpenAI-compatible endpoint, then Claude Haiku run headless on their token, then
// nothing (the page keeps its closed-set matcher). Whichever step answers, the rating comes from rule().
// Prompts and the rule are the ones evals/judge measured (Haiku 97%, gemma4:12b decomposed 91%).
import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { context, SpanStatusCode, trace, type Span, type Tracer } from "@opentelemetry/api";

export type Verdict = "hit" | "partial" | "missed";
export type Rating = 1 | 2 | 3 | 4;
export interface Judgement {
  points: Verdict[];
  /** Per point, the learner's own words that express it; null when missed. */
  spans: (string | null)[];
  wrong: boolean;
  wrongSpan: string | null;
  hedged: boolean;
  rating: Rating;
}
export interface Endpoint {
  url: string;
  model: string;
  key?: string;
  /** Merged into every request body, e.g. {"reasoning_effort": "none"} so gemma4 answers in one token. */
  extra: Record<string, unknown>;
}
export interface Settings {
  endpoint?: Endpoint;
  claudeToken?: string;
}
export type Step = "endpoint" | "claude" | "none";
export interface Usage {
  prompt: number;
  completion: number;
}
interface Reply {
  text: string;
  /** The first token's alternatives, when the endpoint returns logprobs. */
  top: { token: string; logprob: number }[];
  usage?: Usage;
  cost?: number;
}
/** The two ways out to a model; tests swap in fakes. */
export interface Llm {
  chat(e: Endpoint, prompt: string, maxTokens: number, signal: AbortSignal): Promise<Reply>;
  claude(token: string, prompt: string, signal: AbortSignal): Promise<Reply>;
}
export interface Who {
  user: string;
  session: string;
}

const VERDICTS: Verdict[] = ["hit", "partial", "missed"];
// Definitions say what does NOT count: in the eval that was the biggest lever.
const POINT_RULES =
  "hit: the learner expressed this idea, in any words. Speech-to-text slips (misspelled or misheard words that clearly mean the right thing) still count as a hit.\n" +
  "partial: they named it or gestured at it but without its meaning, mixed it up, or were vague.\n" +
  "missed: they did not express it, or said the opposite. Filler, hedging and other points do not count.";
const WRONG_RULE =
  "Wrong means the learner stated something that contradicts the back or is factually false. Leaving things out, hedging, filler, and speech-to-text slips are NOT wrong.";
const HEDGE_RULE =
  "Hedging means the learner sounded unsure: 'I think', 'I guess', 'not sure', 'let me think', 'something like that', ending on a question. Garbled speech-to-text alone is NOT hedging.";
const RATING_RULE =
  "1 Again: no point hit, or only vague gestures plus something wrong. 2 Hard: some of it, with gaps or an error. 3 Good: every point hit, nothing wrong, but hedged. 4 Easy: every point hit, nothing wrong, no hedging.";

/** The rating from the judgement's parts, so no model has to weigh them. */
export function rule(points: Verdict[], wrong: boolean, hedged: boolean): Rating {
  const hits = points.filter((p) => p === "hit").length;
  if (hits === 0 && (wrong || !points.includes("partial"))) return 1;
  if (hits === points.length && !wrong) return hedged ? 3 : 4;
  return 2;
}

export interface Card {
  front: string;
  back: string;
}
const cardText = (c: Card, phrases: string[], said: string) =>
  `Flashcard front: ${c.front}\nBack: ${c.back}\nKey points:\n${phrases.map((p, i) => `${i + 1}. "${p}"`).join("\n")}\n\nThe learner answered (speech-to-text or typed): "${said}"`;

// ─── tracing: every model call is an LLM span under one chain span, for Phoenix ──────────────────────────────
// OpenInference attribute names, which Phoenix reads for its token, cost and session views.
async function llmSpan(
  tracer: Tracer,
  parent: Span,
  model: string,
  prompt: string,
  call: () => Promise<Reply>,
): Promise<Reply> {
  const span = tracer.startSpan(
    "llm",
    {
      attributes: {
        "openinference.span.kind": "LLM",
        "llm.model_name": model,
        "input.value": prompt,
      },
    },
    trace.setSpan(context.active(), parent),
  );
  try {
    const r = await call();
    span.setAttribute("output.value", r.text);
    if (r.usage)
      span.setAttributes({
        "llm.token_count.prompt": r.usage.prompt,
        "llm.token_count.completion": r.usage.completion,
        "llm.token_count.total": r.usage.prompt + r.usage.completion,
      });
    if (r.cost !== undefined) span.setAttribute("llm.cost.total", r.cost);
    return r;
  } catch (e) {
    span.setStatus({
      code: SpanStatusCode.ERROR,
      message: e instanceof Error ? e.message : String(e),
    });
    throw e;
  } finally {
    span.end();
  }
}

/** Runs one judge task as a chain span tagged with app, user and session; returns its trace id too. */
export async function chain<T>(
  tracer: Tracer,
  name: string,
  who: Who,
  input: unknown,
  work: (span: Span) => Promise<T & { step: Step }>,
): Promise<T & { step: Step; trace: string | null }> {
  const span = tracer.startSpan(name, {
    attributes: {
      "openinference.span.kind": "CHAIN",
      "session.id": who.session,
      "user.id": who.user,
      metadata: JSON.stringify({ app: "ingrain" }),
      "input.value": JSON.stringify(input),
    },
  });
  try {
    const out = await work(span);
    span.setAttributes({ "output.value": JSON.stringify(out), "ingrain.step": out.step });
    const id = span.spanContext().traceId;
    return { ...out, trace: span.isRecording() ? id : null };
  } finally {
    span.end();
  }
}

// ─── asking the endpoint: small one-token questions, read from logprobs when it gives them ──────────────────
async function choose(
  llm: Llm,
  tracer: Tracer,
  parent: Span,
  e: Endpoint,
  state: string,
  question: string,
  labels: string[],
  signal: AbortSignal,
): Promise<string> {
  const prompt = `${state}\n\n${question}\nAnswer with exactly one of: ${labels.join(", ")}.\nAnswer:`;
  const r = await llmSpan(tracer, parent, e.model, prompt, () => llm.chat(e, prompt, 1, signal));
  const best = new Map<string, number>();
  for (const t of r.top) {
    const k = t.token.trim().toLowerCase();
    if (!k) continue;
    for (const l of labels)
      if (l.toLowerCase().startsWith(k)) best.set(l, Math.max(best.get(l) ?? -Infinity, t.logprob));
  }
  const top = [...best].toSorted((a, b) => b[1] - a[1])[0]?.[0];
  if (top) return top;
  // No logprobs: the one word it wrote.
  const word = r.text.trim().toLowerCase();
  const said = labels.find((l) => word && l.toLowerCase().startsWith(word.slice(0, 3)));
  if (!said) throw new Error(`endpoint answered "${r.text}", not one of ${labels.join("/")}`);
  return said;
}

async function copyOut(
  llm: Llm,
  tracer: Tracer,
  parent: Span,
  e: Endpoint,
  state: string,
  what: string,
  signal: AbortSignal,
): Promise<string | null> {
  const prompt = `${state}\n\nCopy, word for word, the part of the learner's answer that ${what}. Reply with only those words.`;
  const r = await llmSpan(tracer, parent, e.model, prompt, () => llm.chat(e, prompt, 60, signal));
  return r.text.trim().replaceAll(/^"|"$/gu, "").trim() || null;
}

async function judgeByEndpoint(
  llm: Llm,
  tracer: Tracer,
  parent: Span,
  e: Endpoint,
  card: Card,
  phrases: string[],
  said: string,
  signal: AbortSignal,
): Promise<Judgement> {
  const state = cardText(card, phrases, said);
  const ask = (q: string, labels: string[]) =>
    choose(llm, tracer, parent, e, state, q, labels, signal);
  const [wrongA, hedgedA, ...pointsA] = await Promise.all([
    ask(`Did the learner say anything wrong?\n${WRONG_RULE}`, ["Yes", "No"]),
    ask(`Did the learner hedge?\n${HEDGE_RULE}`, ["Yes", "No"]),
    ...phrases.map((p, i) =>
      ask(`Key point ${i + 1}: "${p}"\nDid the learner express it?\n${POINT_RULES}`, VERDICTS),
    ),
  ]);
  const points = pointsA as Verdict[];
  const wrong = wrongA === "Yes";
  const copy = (what: string) => copyOut(llm, tracer, parent, e, state, what, signal);
  const [wrongSpan, ...spans] = await Promise.all([
    wrong ? copy("is wrong") : null,
    ...points.map((v, i) => (v === "missed" ? null : copy(`expresses key point ${i + 1}`))),
  ]);
  const hedged = hedgedA === "Yes";
  return {
    points,
    spans,
    wrong,
    wrongSpan: wrongSpan ?? null,
    hedged,
    rating: rule(points, wrong, hedged),
  };
}

const oneshotPrompt = (card: Card, phrases: string[], said: string) =>
  `${cardText(card, phrases, said)}\n\nJudge the answer.\n${POINT_RULES}\n${WRONG_RULE}\n${HEDGE_RULE}\n${RATING_RULE}\nSpans are copied word for word from the learner's answer, never reworded.\nReply with only JSON: {"points": [one verdict per key point, in order], "spans": [for each key point, the learner's words that express it, or "" if missed], "wrong": true|false, "wrong_span": "the learner's wrong words, or empty", "hedged": true|false, "rating": 1-4}`;

/** Parses the oneshot JSON; throws when it doesn't fit the card. */
export function parseOneshot(text: string, n: number): Judgement {
  const j = JSON.parse(/\{[\s\S]*\}/u.exec(text)?.[0] ?? "null") as {
    points?: unknown;
    spans?: unknown;
    wrong?: unknown;
    wrong_span?: unknown;
    hedged?: unknown;
  } | null;
  const points = j?.points;
  if (
    !Array.isArray(points) ||
    points.length !== n ||
    !points.every((p): p is Verdict => VERDICTS.includes(p as Verdict))
  )
    throw new Error("judgement doesn't match the card's key points");
  const spans = Array.isArray(j?.spans) ? j.spans : [];
  const wrong = j?.wrong === true;
  const hedged = j?.hedged === true;
  return {
    points,
    spans: points.map((v, i) => (v === "missed" ? null : String(spans[i] ?? "") || null)),
    wrong,
    wrongSpan: (wrong && typeof j?.wrong_span === "string" && j.wrong_span) || null,
    hedged,
    rating: rule(points, wrong, hedged),
  };
}

// The endpoint gets 5 s (a busy home PC answers 503 at once); Claude starts a process, so it gets longer.
export const LIMITS = { endpointJudge: 5000, endpointPhrases: 15_000, claude: 30_000 };

/** Judges an answer down the chain; step "none" means the page keeps its own matcher's verdict. */
export async function judgeAnswer(
  llm: Llm,
  tracer: Tracer,
  s: Settings,
  who: Who,
  card: Card,
  phrases: string[],
  said: string,
) {
  return chain(tracer, "judge", who, { card, phrases, said }, async (span) => {
    if (s.endpoint)
      try {
        const judgement = await judgeByEndpoint(
          llm,
          tracer,
          span,
          s.endpoint,
          card,
          phrases,
          said,
          AbortSignal.timeout(LIMITS.endpointJudge),
        );
        return { judgement, step: "endpoint" as const };
      } catch (e) {
        span.addEvent("endpoint skipped", { reason: String(e) });
      }
    if (s.claudeToken)
      try {
        const prompt = oneshotPrompt(card, phrases, said);
        const token = s.claudeToken;
        const r = await llmSpan(tracer, span, "claude-haiku", prompt, () =>
          llm.claude(token, prompt, AbortSignal.timeout(LIMITS.claude)),
        );
        return { judgement: parseOneshot(r.text, phrases.length), step: "claude" as const };
      } catch (e) {
        span.addEvent("claude skipped", { reason: String(e) });
      }
    return { judgement: null, step: "none" as const };
  });
}

const phrasesPrompt = (c: Card) =>
  `Split this flashcard's back into its key ideas, 1 to 6 of them. For each, copy the shortest exact phrase from the back that carries the idea, word for word. Reply with one phrase per line and nothing else.\n\nFront: ${c.front}\nBack: ${c.back}`;

/** Keeps only lines that really are text of the back, since the page highlights them there. */
export function keepPhrases(text: string, back: string): string[] {
  const b = back.toLowerCase();
  const lines = text
    .split("\n")
    .map((l) =>
      l
        .replace(/^\s*(?:[-*•]|\d+[.)])\s*/u, "")
        .trim()
        .replaceAll(/^"|"$/gu, "")
        .trim(),
    )
    .filter((l) => l && b.includes(l.toLowerCase()));
  return [...new Set(lines)].slice(0, 6);
}

/** The back's key phrases, worked out fresh each time (no cache, by choice: a bad split never sticks). */
export async function extractPhrases(llm: Llm, tracer: Tracer, s: Settings, who: Who, card: Card) {
  return chain(tracer, "phrases", who, card, async (span) => {
    const prompt = phrasesPrompt(card);
    const tries: [Step, () => Promise<Reply>][] = [];
    const { endpoint, claudeToken } = s;
    if (endpoint)
      tries.push([
        "endpoint",
        () =>
          llmSpan(tracer, span, endpoint.model, prompt, () =>
            llm.chat(endpoint, prompt, 200, AbortSignal.timeout(LIMITS.endpointPhrases)),
          ),
      ]);
    if (claudeToken)
      tries.push([
        "claude",
        () =>
          llmSpan(tracer, span, "claude-haiku", prompt, () =>
            llm.claude(claudeToken, prompt, AbortSignal.timeout(LIMITS.claude)),
          ),
      ]);
    for (const [step, run] of tries)
      try {
        const phrases = keepPhrases((await run()).text, card.back);
        if (phrases.length > 0) return { phrases, step };
        span.addEvent(`${step} gave no phrase of the back`);
      } catch (e) {
        span.addEvent(`${step} skipped`, { reason: String(e) });
      }
    return { phrases: [card.back], step: "none" as const };
  });
}

// ─── the real ways out ───────────────────────────────────────────────────────────────────────────────────────
const CLAUDE_HOME = path.join(tmpdir(), "ingrain-claude");

export const realLlm: Llm = {
  async chat(e, prompt, maxTokens, signal) {
    const res = await fetch(`${e.url.replace(/\/$/u, "")}/chat/completions`, {
      method: "POST",
      signal,
      headers: {
        "content-type": "application/json",
        ...(e.key ? { authorization: `Bearer ${e.key}` } : {}),
      },
      body: JSON.stringify({
        model: e.model,
        messages: [{ role: "user", content: prompt }],
        max_tokens: maxTokens,
        temperature: 0,
        ...(maxTokens === 1 ? { logprobs: true, top_logprobs: 20 } : {}),
        ...e.extra,
      }),
    });
    if (!res.ok) throw new Error(`endpoint ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = (await res.json()) as {
      choices?: {
        message?: { content?: string };
        logprobs?: { content?: { top_logprobs?: { token: string; logprob: number }[] }[] };
      }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const c = j.choices?.[0];
    return {
      text: c?.message?.content ?? "",
      top: c?.logprobs?.content?.[0]?.top_logprobs ?? [],
      ...(j.usage
        ? {
            usage: {
              prompt: j.usage.prompt_tokens ?? 0,
              completion: j.usage.completion_tokens ?? 0,
            },
          }
        : {}),
    };
  },
  // Headless Claude Code on the learner's `claude setup-token`, with everything but the model turned off.
  claude(token, prompt, signal) {
    mkdirSync(CLAUDE_HOME, { recursive: true });
    return new Promise((resolve, reject) => {
      execFile(
        "claude",
        [
          "-p",
          "--model",
          "haiku",
          "--effort",
          "low",
          "--strict-mcp-config",
          "--mcp-config",
          '{"mcpServers":{}}',
          "--setting-sources",
          "",
          "--disable-slash-commands",
          "--tools",
          "",
          "--output-format",
          "json",
          prompt,
        ],
        {
          signal,
          cwd: CLAUDE_HOME,
          maxBuffer: 1024 * 1024,
          env: {
            PATH: process.env["PATH"] ?? "",
            HOME: CLAUDE_HOME,
            CLAUDE_CODE_OAUTH_TOKEN: token,
          },
        },
        (err, stdout) => {
          if (err) return reject(new Error(`claude: ${err.message.slice(0, 200)}`));
          try {
            const j = JSON.parse(stdout) as {
              result?: string;
              is_error?: boolean;
              total_cost_usd?: number;
              usage?: { input_tokens?: number; output_tokens?: number };
            };
            if (j.is_error) return reject(new Error(`claude: ${j.result ?? "error"}`));
            resolve({
              text: j.result ?? "",
              top: [],
              usage: {
                prompt: j.usage?.input_tokens ?? 0,
                completion: j.usage?.output_tokens ?? 0,
              },
              ...(j.total_cost_usd === undefined ? {} : { cost: j.total_cost_usd }),
            });
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        },
      );
    });
  },
};

// ─── secrets at rest: AES-256-GCM under JUDGE_KEY, so a leaked database copy leaks no tokens ────────────────
export function seal(key: Buffer, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}
export function unseal(key: Buffer, sealed: string): string {
  const b = Buffer.from(sealed, "base64");
  const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}
