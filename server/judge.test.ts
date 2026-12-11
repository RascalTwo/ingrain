// The AI judge with fake models: the fallback chain, reading one-token answers, the rule, and the judge routes
// (settings stay write-only, only listed accounts may use it, a judgement and the learner's pick are recorded).
import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { trace } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { createApp } from "./app.ts";
import {
  extractPhrases,
  judgeAnswer,
  keepPhrases,
  parseOneshot,
  rule,
  seal,
  unseal,
  type Endpoint,
  type Llm,
} from "./judge.ts";

const noop = trace.getTracer("test");
const who = { user: "ann", session: "s1" };
const card = {
  front: "Why is the sky blue?",
  back: "Air scatters blue light more than red light.",
};
const endpoint: Endpoint = { url: "http://pc:11435/v1", model: "gemma", extra: {} };

/** An endpoint that answers each small question from a table keyed by a word in the prompt. */
const fakeLlm = (over: Partial<Llm> = {}): Llm & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    async chat(_e, prompt, maxTokens) {
      calls.push(`chat:${maxTokens}`);
      if (maxTokens === 200)
        return { text: "- scatters blue light\nsomething not in the back", top: [] };
      if (maxTokens === 60) return { text: '"scatters blue"', top: [] };
      const answer = /Did the learner hedge/u.test(prompt)
        ? "Yes"
        : /anything wrong/u.test(prompt)
          ? "No"
          : "hit";
      return {
        text: "",
        top: [
          { token: answer, logprob: -0.1 },
          { token: "partial", logprob: -3 },
        ],
        usage: { prompt: 50, completion: 1 },
      };
    },
    async claude() {
      calls.push("claude");
      return {
        text: '{"points":["partial"],"spans":["blue"],"wrong":false,"wrong_span":"","hedged":false,"rating":2}',
        top: [],
      };
    },
    ...over,
  };
};
const down = async (): Promise<never> => {
  throw new Error("endpoint 503: gpu busy");
};

describe("rule", () => {
  it("rates from the parts: nothing → Again, some → Hard, all hedged → Good, all crisp → Easy", () => {
    expect(rule(["missed", "missed"], false, false)).toBe(1);
    expect(rule(["hit", "missed"], false, false)).toBe(2);
    expect(rule(["partial"], false, false)).toBe(2);
    expect(rule(["partial"], true, false)).toBe(1);
    expect(rule(["hit", "hit"], false, true)).toBe(3);
    expect(rule(["hit", "hit"], false, false)).toBe(4);
    expect(rule(["hit", "hit"], true, false)).toBe(2);
  });
});

describe("the chain", () => {
  it("judges with the endpoint, reading each verdict from the first token's logprobs", async () => {
    const llm = fakeLlm();
    const r = await judgeAnswer(
      llm,
      noop,
      { endpoint },
      who,
      card,
      ["scatters blue light"],
      "air scatters blue, I think",
    );
    expect(r.step).toBe("endpoint");
    expect(r.judgement).toEqual({
      points: ["hit"],
      spans: ["scatters blue"],
      wrong: false,
      wrongSpan: null,
      hedged: true,
      rating: 3,
    });
    expect(llm.calls).not.toContain("claude");
  });

  it("falls to Claude when the endpoint is busy, and to nothing when Claude fails too", async () => {
    const r = await judgeAnswer(
      fakeLlm({ chat: down }),
      noop,
      { endpoint, claudeToken: "tok" },
      who,
      card,
      ["scatters blue light"],
      "blue",
    );
    expect(r.step).toBe("claude");
    expect(r.judgement?.rating).toBe(2);
    const none = await judgeAnswer(
      fakeLlm({ chat: down, claude: down }),
      noop,
      { endpoint, claudeToken: "tok" },
      who,
      card,
      ["x"],
      "blue",
    );
    expect(none).toMatchObject({ step: "none", judgement: null });
  });

  it("keeps only phrases that are text of the back, and falls back to the whole back", async () => {
    expect((await extractPhrases(fakeLlm(), noop, { endpoint }, who, card)).phrases).toEqual([
      "scatters blue light",
    ]);
    expect(
      await extractPhrases(fakeLlm({ chat: down }), noop, { endpoint }, who, card),
    ).toMatchObject({ phrases: [card.back], step: "none" });
    expect(keepPhrases('1. "Air scatters"\n2) red light\nnope', card.back)).toEqual([
      "Air scatters",
      "red light",
    ]);
  });

  it("refuses a oneshot judgement that doesn't fit the card", () => {
    expect(() => parseOneshot('{"points":["hit"]}', 2)).toThrow();
    expect(
      parseOneshot('sure: {"points":["missed"],"wrong":true,"wrong_span":"red"}', 1),
    ).toMatchObject({ rating: 1, wrongSpan: "red", spans: [null] });
  });

  it("traces each call under one chain span tagged with app, user and session", async () => {
    const spans = new InMemorySpanExporter();
    const tracer = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: spans })],
    }).getTracer("t");
    const r = await judgeAnswer(
      fakeLlm(),
      tracer,
      { endpoint },
      who,
      card,
      ["scatters blue light"],
      "blue",
    );
    const done = spans.getFinishedSpans();
    const root = done.find((s) => s.name === "judge");
    expect(root?.attributes).toMatchObject({
      "session.id": "s1",
      "user.id": "ann",
      "ingrain.step": "endpoint",
    });
    expect(
      done.filter((s) => s.name === "llm").every((s) => s.spanContext().traceId === r.trace),
    ).toBe(true);
    expect(done.find((s) => s.name === "llm")?.attributes["llm.token_count.total"]).toBe(51);
  });
});

describe("sealed secrets", () => {
  it("round-trips, and a different key can't open them", () => {
    const k = Buffer.alloc(32, 1);
    const sealed = seal(k, "sk-secret");
    expect(sealed).not.toContain("sk-secret");
    expect(unseal(k, sealed)).toBe("sk-secret");
    expect(() => unseal(Buffer.alloc(32, 2), sealed)).toThrow();
  });
});

describe("judge routes", () => {
  const verify = async (t: string) => t.slice(2);
  const app = (llm: Llm = fakeLlm()) => {
    const db = new DatabaseSync(":memory:");
    return {
      db,
      app: createApp({
        db,
        verify,
        commit: "x",
        judge: { key: Buffer.alloc(32, 7), users: ["ann"], llm, tracer: noop },
      }),
    };
  };
  const req = (user: string, method: string, body?: unknown): RequestInit => ({
    method,
    headers: { authorization: `Bearer t-${user}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  it("keeps tokens write-only: saved and cleared, never sent back", async () => {
    const { app: a, db } = app();
    const put = await a.request(
      "/api/judge/settings",
      req("ann", "PUT", {
        url: endpoint.url,
        model: "gemma",
        extra: '{"reasoning_effort":"none"}',
        key: "sk-1",
        claude: "oat-1",
      }),
    );
    const body = await put.json();
    expect(body).toEqual({
      allowed: true,
      url: endpoint.url,
      model: "gemma",
      extra: '{"reasoning_effort":"none"}',
      hasKey: true,
      hasClaude: true,
    });
    expect(JSON.stringify(db.prepare("SELECT * FROM judge_settings").all())).not.toContain("oat-1");
    const cleared = await (
      await a.request("/api/judge/settings", req("ann", "PUT", { claude: null }))
    ).json();
    expect(cleared).toMatchObject({ hasKey: true, hasClaude: false });
  });

  it("refuses bad extra fields and accounts not on the list", async () => {
    const { app: a } = app();
    expect(
      (await a.request("/api/judge/settings", req("ann", "PUT", { extra: "[1]" }))).status,
    ).toBe(400);
    expect(
      (await a.request("/api/judge/settings", req("bob", "PUT", { url: endpoint.url }))).status,
    ).toBe(403);
    expect(await (await a.request("/api/judge/settings", req("bob", "GET"))).json()).toMatchObject({
      allowed: false,
    });
    expect(
      (
        await a.request(
          "/api/judge",
          req("bob", "POST", {
            front: "f",
            back: "b",
            phrases: ["b"],
            said: "s",
            session: "s",
            deck: "d",
            card: "c",
          }),
        )
      ).status,
    ).toBe(403);
  });

  it("judges with the saved endpoint, records the suggestion, then the rating picked", async () => {
    const llm = fakeLlm();
    let sent: Endpoint | undefined;
    const chat = llm.chat.bind(llm);
    llm.chat = (e, ...rest) => ((sent = e), chat(e, ...rest));
    const { app: a, db } = app(llm);
    await a.request(
      "/api/judge/settings",
      req("ann", "PUT", {
        url: endpoint.url,
        model: "gemma",
        extra: '{"reasoning_effort":"none"}',
        key: "sk-1",
      }),
    );
    const res = await a.request(
      "/api/judge",
      req("ann", "POST", {
        ...card,
        phrases: ["scatters blue light"],
        said: "scatters blue",
        session: "s1",
        deck: "d",
        card: "c1",
      }),
    );
    const j = (await res.json()) as { step: string; id: number; judgement: { rating: number } };
    expect(j.step).toBe("endpoint");
    expect(sent).toEqual({
      url: endpoint.url,
      model: "gemma",
      extra: { reasoning_effort: "none" },
      key: "sk-1",
    });
    expect(
      (await a.request(`/api/judge/${j.id}/rating`, req("ann", "POST", { rating: 1 }))).status,
    ).toBe(204);
    // Someone else's id changes nothing.
    await a.request(`/api/judge/${j.id}/rating`, req("bob", "POST", { rating: 4 }));
    expect(db.prepare("SELECT card, step, suggested, picked FROM judgements").all()).toEqual([
      { card: "c1", step: "endpoint", suggested: j.judgement.rating, picked: 1 },
    ]);
  });
});
