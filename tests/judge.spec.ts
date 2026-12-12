// The AI judge, from the learner's side: a sentence answer is judged point by point and the suggestion moves to
// its rating; whatever they then pick is reported beside it. The silent failures: a suggestion that never moves,
// a judgement that lands on the next card, a name card sent to the judge, and settings that echo a token back.
import { test, expect, type Page } from "@playwright/test";
import {
  open,
  ready,
  answer,
  suggested,
  savedLog,
  daysAgo,
  EASY,
  HARD,
  type Options,
} from "./helpers.ts";

// The demo deck serves "Structured fields" first; with it just reviewed, the next card's answer is a sentence.
const SENTENCE_FIRST: Options["log"] = [["d1::q-a", daysAgo(0) - 1000, EASY]];
const JUDGEMENT = {
  points: ["hit", "missed"],
  spans: ["a note", null],
  wrong: true,
  wrongSpan: "a deck",
  hedged: false,
  rating: 2,
};
const judged = async (pw: Page, judge: NonNullable<Options["judge"]>) => {
  const page = await open(pw, { log: SENTENCE_FIRST, judge });
  await ready(page);
  await expect(page.locator("#front .prompt")).toHaveText("What is a card, exactly?");
  return page;
};

test.describe("the AI judge", () => {
  test("should judge a sentence answer point by point and move the suggestion to its rating", async ({
    page: pw,
  }) => {
    const page = await judged(pw, {
      settings: { url: "http://pc/v1", model: "gemma" },
      phrases: ["A note", "a template"],
      judgement: JUDGEMENT,
    });

    await answer(page, "a note times a deck");

    await expect(page.locator("#judged")).toContainText("1 of 2 key points, something wrong");
    await expect(page.locator("#judged mark.hit")).toHaveText("A note");
    await expect(page.locator("#judged mark.missed")).toHaveText("a template");
    await expect(page.locator("#judged mark.wrong")).toHaveText("a deck");
    expect(await suggested(page)).toBe("Hard");

    await page.keyboard.press("Enter");
    await expect.poll(async () => (await savedLog(page)).map(([, , r]) => r)).toEqual([EASY, HARD]);
    await expect
      .poll(() => page.server.judge.filter((j) => j.route === "rating").map((j) => j.body))
      .toEqual([{ rating: HARD }]);
    const sent = page.server.judge.find((j) => j.route === "judge")?.body;
    expect(sent).toMatchObject({
      back: "A note times a template",
      phrases: ["A note", "a template"],
      said: "a note times a deck",
      deck: "demo",
      card: "d2::q-a",
    });
  });

  test("should keep the matcher's suggestion when no step can judge", async ({ page: pw }) => {
    const page = await judged(pw, {
      settings: { hasClaude: true },
      phrases: ["A note"],
      judgement: null,
    });

    await answer(page, "a note times a template");

    await expect(page.locator("#judged")).toContainText("couldn't judge");
    expect(await suggested(page)).toBe("Good");
  });

  test("should leave a short answer the matcher accepts to it, and send nothing when the judge is off", async ({
    page: pw,
  }) => {
    const page = await open(pw, { judge: { settings: { hasClaude: true } } });
    await ready(page);
    await answer(page, "structured fields");
    expect(await suggested(page)).toBe("Good");
    expect(page.server.judge.map((j) => j.route)).toEqual([]);

    const off = await open(await pw.context().newPage(), { log: SENTENCE_FIRST });
    await ready(off);
    await expect(off.locator("#judgeBox")).toBeHidden();
    await answer(off, "a note times a template");
    expect(off.server.judge).toEqual([]);
  });

  test("should judge a short answer the matcher rejects, as one key point, without pulling phrases", async ({
    page: pw,
  }) => {
    const page = await open(pw, {
      judge: {
        settings: { hasClaude: true },
        judgement: {
          points: ["hit"],
          spans: ["fields with structure"],
          wrong: false,
          wrongSpan: null,
          hedged: false,
          rating: 4,
        },
      },
    });
    await ready(page);

    await answer(page, "fields with structure");

    await expect(page.locator("#judged")).toContainText("1 of 1 key point");
    expect(await suggested(page)).toBe("Easy");
    expect(page.server.judge.map((j) => j.route)).toEqual(["judge"]);
    expect(page.server.judge[0]?.body).toMatchObject({
      back: "Structured fields",
      phrases: ["Structured fields"],
    });
  });

  test("should save settings without ever showing a saved token again", async ({ page: pw }) => {
    const page = await open(pw, { judge: { settings: { hasKey: true } } });
    await ready(page);
    await page.locator("#judgeBox summary").click();
    await expect(page.locator("#jKey")).toHaveAttribute("placeholder", "saved (type to replace)");

    await page.locator("#jUrl").fill("http://pc:11435/v1");
    await page.locator("#jModel").fill("gemma4:12b-it-q4_K_M");
    await page.locator("#jExtra").fill('{"reasoning_effort": "none"}');
    await page.locator("#jClaude").fill("oat-secret");
    await page.locator("#jSave").click();

    await expect(page.locator("#jSays")).toHaveText("saved");
    expect(page.server.judge.find((j) => j.route === "settings")?.body).toEqual({
      url: "http://pc:11435/v1",
      model: "gemma4:12b-it-q4_K_M",
      extra: '{"reasoning_effort": "none"}',
      claude: "oat-secret",
    });
    await expect(page.locator("#jClaude")).toHaveValue("");
    await expect(page.locator("#jClaude")).toHaveAttribute(
      "placeholder",
      "saved (type to replace)",
    );

    await page.locator("#jTest").click();
    await expect(page.locator("#jSays")).toHaveText(
      "✓ endpoint 1.6 s (judged it Easy) · Claude: not set",
    );
  });
});
