// Ingrain: spaced repetition in a tab. What a learner does: answer a card (typed or spoken), grade it, come
// back later; bring their own deck; let their history follow them between devices. The silent failures: an answer
// judged right that is another card's, a review that is not saved or is counted twice, a card served out of
// order, a voice command that grades the next card, and history that does not sync and says it did.
import { readFile } from "node:fs/promises";
import { test, expect, type Page } from "@playwright/test";
import {
  open,
  ready,
  text,
  prompt,
  status,
  verdict,
  ratings,
  suggested,
  revealed,
  answer,
  giveUp,
  grade,
  savedLog,
  synced,
  buckets,
  hear,
  micOn,
  heard,
  loadDeckFile,
  jsonFile,
  PEOPLE,
  recognitionEvent,
  daysAgo,
  deferred,
  AGAIN,
  HARD,
  GOOD,
  EASY,
  type DrillPage,
  type Options,
  TOKEN,
} from "./helpers.ts";
import { must } from "../src/must.ts";

const Q = [
  "What holds the data in this format?",
  "What is a card, exactly?",
  "Where does my progress live?",
  "Which scheduler decides the intervals?",
  "How is a spoken answer graded?",
];
/** The demo deck, loaded and showing its first card. */
const started = async (pw: Page, o?: Options): Promise<DrillPage> => {
  const p = await open(pw, o);
  await ready(p);
  return p;
};
const onDemo = async (page: Page) => {
  await page.locator("#demoBtn").click();
  await expect(page.locator("#status")).toContainText(/^5 cards/u);
};
const pressed = (page: Page, sel: string, on: boolean) =>
  expect(page.locator(sel)).toHaveAttribute("aria-pressed", String(on));
const clickBucket = (page: Page, name: string) =>
  page.locator("#buckets > button", { hasText: name }).click();

test.describe("the demo deck", () => {
  test("should open on the highest-weight card with every card unseen, and remember it was studied", async ({
    page: pw,
  }) => {
    const page = await open(pw);

    await ready(page);
    await synced(page, "synced");

    // the heaviest card comes first, nothing has been seen, and the deck is on the "studied before" line
    expect(await prompt(page)).toBe(must(Q[0]));
    expect(await status(page)).toBe("5 cards · 0 seen · 0 due now · 0 new today");
    expect(await buckets(page)).toEqual({
      "never seen": 5,
      learning: 0,
      "< 1 day": 0,
      "1–7 days": 0,
      "1–4 weeks": 0,
      "1–6 months": 0,
      "6 months +": 0,
    });
    expect(await text(page, "#recents")).toBe("Studied before: Demo — the deck format itself");
    expect(page.errors).toEqual([]);
  });

  test("should mark a correct typed answer right, suggest Good, and put the answer on the back", async ({
    page: pw,
  }) => {
    const page = await started(pw);

    await answer(page, "Structured fields");

    expect(await verdict(page)).toEqual({ text: "✓ correct", kind: "right" });
    expect(await ratings(page)).toEqual([
      ["Again", false],
      ["Hard", false],
      ["Good", true],
      ["Easy", false],
    ]);
    expect(await text(page, "#back")).toContain("Structured fields");
    await expect(page.locator("#answer")).toHaveClass(/hidden/u);
  });

  test("should mark a wrong typed answer wrong, quoting it, and suggest Again", async ({
    page: pw,
  }) => {
    const page = await started(pw);

    await answer(page, "A guess");

    expect(await verdict(page)).toEqual({ text: "✗ you said “A guess”", kind: "wrong" });
    expect(await ratings(page)).toEqual([
      ["Again", true],
      ["Hard", false],
      ["Good", false],
      ["Easy", false],
    ]);
  });

  test("should show no verdict when the learner gives up, and suggest Again", async ({
    page: pw,
  }) => {
    const page = await started(pw);

    await giveUp(page);

    expect(await verdict(page)).toEqual({ text: "", kind: "" });
    expect(await ratings(page)).toEqual([
      ["Again", true],
      ["Hard", false],
      ["Good", false],
      ["Easy", false],
    ]);
    expect(await text(page, "#back")).toContain("Structured fields");
  });

  // The judge ranks a closed set: an answer is right only if the wanted one is the NEAREST of every answer in the deck.
  for (const [said, right] of [
    ["structured fields", true],
    ["Structred Feilds", true],
    ["STRUCTURED   FIELDS!", true],
    ["Structüred fields", true],
    ["this browser", false], // another card's exact answer
    ["zzzzzzzzzzzzzzzzzz", false], // gibberish
    ["fields", false], // too far from the wanted answer
  ] as const) {
    test(`should judge "${said}" ${right ? "right" : "wrong"} for the first card`, async ({
      page: pw,
    }) => {
      const page = await started(pw);

      await answer(page, said);

      expect((await verdict(page)).kind).toBe(right ? "right" : "wrong");
    });
  }

  test("should save a grade, count it, move to the next card, and keep it after a reload", async ({
    page: pw,
  }) => {
    const page = await started(pw);
    await answer(page, "Structured fields");

    await grade(page, "Good");

    // the next card is shown, the status counts one seen and one new today, the review is saved for that card with that rating
    expect(await prompt(page)).toBe(must(Q[1]));
    expect(await status(page)).toBe("5 cards · 1 seen · 0 due now · 1 new today");
    const log = await savedLog(page);
    expect(log.map(([id, , r]) => [id, r])).toEqual([["d1::q-a", GOOD]]);
    expect(Math.abs(must(log[0])[1] - Date.now())).toBeLessThan(60_000);
    expect(await buckets(page)).toMatchObject({ "never seen": 4, learning: 1 });

    await page.reload();
    await ready(page);

    // the history is still there: one seen, and the graded card is not served again
    expect(await status(page)).toBe("5 cards · 1 seen · 0 due now · 1 new today");
    expect(await prompt(page)).toBe(must(Q[1]));
  });

  test("should record the rating the learner chose, not the suggestion", async ({ page: pw }) => {
    const page = await started(pw);
    await answer(page, "Structured fields");

    await grade(page, "Easy");

    // Easy is what was saved, and the card leaves "learning" for a review bucket (Easy graduates at once)
    expect((await savedLog(page)).map(([, , r]) => r)).toEqual([EASY]);
    expect((await buckets(page))["learning"]).toBe(0);
  });

  test("should grade from the keyboard: Enter takes the suggestion, arrows move to another rating", async ({
    page: pw,
  }) => {
    const page = await started(pw);

    await giveUp(page);
    await page.keyboard.press("Enter");
    await giveUp(page);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");

    // giving up suggests Again: Enter saves it; one arrow right is Hard
    await expect
      .poll(async () => (await savedLog(page)).map(([, , r]) => r))
      .toEqual([AGAIN, HARD]);
  });

  test("should say nothing is due once every card has been graded", async ({ page: pw }) => {
    const page = await started(pw);

    for (let i = 0; i < 5; i++) {
      // each card is graded on the page the previous grade left
      await giveUp(page);
      await grade(page, "Good");
    }

    expect(await text(page, "#front")).toContain("Nothing due 🎉");
    await expect(page.locator("#answer")).toHaveClass(/hidden/u);
    expect(await ratings(page)).toEqual([]);
    expect(await status(page)).toBe("5 cards · 5 seen · 0 due now · 5 new today");
  });

  test("should serve a due card before unseen ones, the most overdue first", async ({
    page: pw,
  }) => {
    // card 4 reviewed 60 days ago and card 3 reviewed 30 days ago, both long overdue
    const page = await open(pw, {
      log: [
        ["d4::q-a", daysAgo(60), GOOD],
        ["d3::q-a", daysAgo(30), GOOD],
      ],
    });
    await ready(page);

    // the most overdue (card 4) leads, though card 1 is heavier and unseen
    expect(await prompt(page)).toBe(must(Q[3]));
    expect(await status(page)).toBe("5 cards · 2 seen · 2 due now · 0 new today");

    await giveUp(page);
    await grade(page, "Good");

    // the next most overdue (card 3) comes next
    expect(await prompt(page)).toBe(must(Q[2]));
  });

  test("should list what is in a bucket when it is clicked, and say when it is empty", async ({
    page: pw,
  }) => {
    const page = await started(pw);
    await answer(page, "Structured fields");
    await grade(page, "Good");

    await clickBucket(page, "never seen");

    // it lists the four unseen answers, in deck order
    expect(await text(page, "#peek")).toBe(
      "A note times a template · This browser · FSRS · Nearest match",
    );

    await clickBucket(page, "6 months +");

    // it says so, and the bars are drawn in proportion: the fullest bucket is full width, an empty one has none
    expect(await text(page, "#peek")).toBe("(empty)");
    expect(
      await page
        .locator("#buckets .bucket-bar")
        .evaluateAll((bs) =>
          bs.slice(0, 2).map((b) => (b instanceof HTMLElement ? b.style.width : "")),
        ),
    ).toEqual(["100%", "25%"]);
  });
});

test.describe("bringing a deck", () => {
  test("should study the deck's cards, show its text as text, and say which notes make no card", async ({
    page: pw,
  }) => {
    const page = await started(pw);

    // a deck of people, one of whom lacks the field its template requires
    await loadDeckFile(page, PEOPLE);

    // the heaviest note that can make a card comes first with its HTML shown as text, three cards are studied,
    // the one that cannot be made is named, and both decks are on the "studied before" line
    expect(await prompt(page)).toBe("Who is the <b>CTO</b>?");
    await expect(page.locator("#front .prompt b")).toHaveCount(0);
    expect(await status(page)).toBe("3 cards · 0 seen · 0 due now · 0 new today");
    expect(await text(page, "#gaps")).toBe(
      "1 in this deck produce no card — a field some template requires is missing: Nobody Special",
    );
    expect(await text(page, "#recents")).toBe(
      "Studied before: People (people.json) · Demo — the deck format itself",
    );
  });

  test("should keep each deck's history apart", async ({ page: pw }) => {
    // a card graded in the demo deck, and its sync finished
    const page = await started(pw);
    await answer(page, "Structured fields");
    await grade(page, "Good");
    await expect(page.locator("#sync")).toHaveText("synced", { timeout: 15_000 });
    const posted = page.server.posts.length;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => page.server.posts.length, { timeout: 15_000 }).not.toBe(posted);
    await synced(page, "synced");

    // the learner loads another deck: it has no history of its own yet
    await loadDeckFile(page, PEOPLE);
    expect(await status(page)).toBe("3 cards · 0 seen · 0 due now · 0 new today");

    // they go back to the demo: its history is where they left it
    await onDemo(page);
    expect(await status(page)).toBe("5 cards · 1 seen · 0 due now · 1 new today");
  });

  test("should not file a sync answer for one deck into another opened while it was in flight", async ({
    page: pw,
  }) => {
    // a card graded in the demo deck, and a sync of it whose answer the server is holding back
    const page = await started(pw);
    await synced(page, "synced");
    await answer(page, "Structured fields");
    await grade(page, "Good");
    const gate = deferred();
    page.server.gate = gate.promise;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await synced(page, "syncing…");

    // the learner opens another deck, and then the server answers
    await loadDeckFile(page, PEOPLE);
    gate.release();
    await expect(page.locator("#sync")).toHaveText("synced", { timeout: 15_000 });
    await page.waitForTimeout(500);

    // the other deck has no history of the demo's reviews
    expect(await status(page)).toBe("3 cards · 0 seen · 0 due now · 0 new today");
    expect(await savedLog(page, "people")).toEqual([]);

    await onDemo(page);

    // its review is still there
    expect(await status(page)).toBe("5 cards · 1 seen · 0 due now · 1 new today");
  });

  test("should leave the demo deck alone when the answer for a deck that has no history arrives after switching to it", async ({
    page: pw,
  }) => {
    // a deck with no reviews, and a sync of it whose answer the server is holding back
    const page = await started(pw);
    await loadDeckFile(page, PEOPLE);
    await synced(page, "synced");
    const gate = deferred();
    page.server.gate = gate.promise;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await synced(page, "syncing…");

    // the learner goes back to the demo, and then the server answers
    await onDemo(page);
    gate.release();
    await expect(page.locator("#sync")).toHaveText("synced", { timeout: 15_000 });

    // the demo still has no history
    expect(await status(page)).toBe("5 cards · 0 seen · 0 due now · 0 new today");
  });

  test("should judge an accented name against the deck's near-identical names by its letters, not its accents", async ({
    page: pw,
  }) => {
    // a deck with Renee Smith (asked first) and, close by, Rene Smith
    const page = await started(pw);
    const deck = {
      id: "renees",
      name: "Renees",
      templates: PEOPLE.templates,
      notes: [
        {
          id: "r1",
          weight: 2,
          fields: { role: "the one with the double e", name: "Renee Smith" },
        },
        {
          id: "r2",
          weight: 1,
          fields: { role: "the one with the single e", name: "Rene Smith" },
        },
      ],
    };
    await loadDeckFile(page, deck, "renees.json");
    expect(await prompt(page)).toBe("Who is the one with the double e?");

    // the learner types the name with an accent, as a keyboard or a recogniser gives it
    await answer(page, "Renée Smith");

    // it is Renee Smith they said, not Rene Smith
    expect((await verdict(page)).kind).toBe("right");
  });

  test("should study the whole deck when its default tags match nothing, rather than an empty one", async ({
    page: pw,
  }) => {
    const page = await started(pw);

    // a deck that says to start on a tag none of its notes has
    await loadDeckFile(page, { ...PEOPLE, defaultTags: ["ghosts"] });

    expect(await status(page)).toBe("3 cards · 0 seen · 0 due now · 0 new today");
  });

  test("should study only the deck's default tags, without calling the rest a gap", async ({
    page: pw,
  }) => {
    const page = await started(pw);

    // a deck that says to start on its staff
    await loadDeckFile(page, { ...PEOPLE, defaultTags: ["staff"] });

    // only the two staff cards are studied, and the alumnus with no card is not reported (it is outside the filter)
    expect(await status(page)).toBe("2 cards · 0 seen · 0 due now · 0 new today");
    expect(await text(page, "#gaps")).toBe("");
    expect(await prompt(page)).toBe("Who is the <b>CTO</b>?");
  });
});

test.describe("speaking to the assistant", () => {
  const model = {
    availability: "available" as const,
    plans: {
      "skip the alumni": { intent: "filter", tags: ["alumni"], mode: "except" },
      "only the iowa folks": { intent: "filter", tags: ["loc:iowa"], mode: "only" },
      "show everyone": { intent: "filter", tags: [] },
      "how many have i done": { intent: "stats" },
      "what year did the titanic sink": { intent: "unknown" },
      "only the martians": { intent: "filter", tags: ["martians"], mode: "only" },
    },
  };
  /** The people deck and the microphone on. */
  const withPeople = async (pw: Page) => {
    const page = await open(pw, { model });
    await ready(page);
    await loadDeckFile(page, PEOPLE);
    await micOn(page);
    return page;
  };
  const says = (page: Page, want: string) =>
    expect(page.locator("#says")).toHaveText(want, { timeout: 10_000 });

  test("should narrow the deck to what the learner asks for, and widen it again", async ({
    page: pw,
  }) => {
    const page = await withPeople(pw);

    await hear(page, "ingrain skip the alumni");

    // the alumni are hidden: two cards, and the assistant says what it did
    await says(page, "Hiding alumni — 2 cards.");
    expect(await status(page)).toMatch(/^2 cards/u);

    await hear(page, "ingrain only the Iowa folks");

    // only Iowa's card is left, and the alumnus in Iowa who has no card is now reported as a gap
    await says(page, "Showing only loc:iowa — 1 card.");
    expect(await status(page)).toMatch(/^1 card/u);
    expect(await text(page, "#gaps")).toContain("Nobody Special");

    await hear(page, "ingrain show everyone");

    // the whole deck is back
    await says(page, "Studying the whole deck — 3 cards.");
    expect(await status(page)).toMatch(/^3 cards/u);
  });

  test("should report progress when asked", async ({ page: pw }) => {
    const page = await withPeople(pw);

    await hear(page, "ingrain how many have I done");

    await says(page, "0 of 3 cards seen, 0 new today.");
  });

  test("should say it did not catch a command, and not act, on an off-hand remark", async ({
    page: pw,
  }) => {
    const page = await withPeople(pw);
    const before = await prompt(page);

    await hear(page, "ingrain what year did the Titanic sink");

    // the assistant says so, and the card and the log are untouched
    await says(page, "Didn't catch a command in that.");
    expect(await prompt(page)).toBe(before);
    expect(await savedLog(page, "people")).toEqual([]);
  });

  test("should wait for the learner to finish speaking before acting on a command", async ({
    page: pw,
  }) => {
    const page = await withPeople(pw);

    // the learner is still speaking (a partial result)
    await hear(page, "ingrain skip the alumni", false);

    // what was heard is shown, and the deck is unchanged
    expect(await heard(page)).toBe("“ingrain skip the alumni”");
    expect(await status(page)).toMatch(/^3 cards/u);
    expect(await text(page, "#says")).toBe("");
  });

  test("should say it could not read a reply the model got wrong", async ({ page: pw }) => {
    // the people deck and a model that answers with a tag the deck does not have
    const page = await withPeople(pw);

    await hear(page, "ingrain only the martians");

    // the assistant says it could not read that, and the deck is unchanged
    await says(page, "Could not read that: Error");
    expect(await status(page)).toMatch(/^3 cards/u);
  });

  test("should say why there is no assistant when the browser has no model, or the device cannot run it", async ({
    page: pw,
    browser,
  }) => {
    // a browser with no built-in model, and the microphone on
    const none = await started(pw);
    await micOn(none);

    await hear(none, "ingrain show everyone");

    await says(none, "This browser has no built-in model — Chrome 148+ does.");

    // a browser whose model is unavailable on this device, and the microphone on
    const context = await browser.newContext();
    try {
      const unavailable = await started(await context.newPage(), {
        model: { availability: "unavailable" },
      });
      await micOn(unavailable);

      await hear(unavailable, "ingrain show everyone");

      await says(unavailable, "Chrome's built-in model is unavailable on this device.");
    } finally {
      await context.close();
    }
  });
});

test.describe("answering by voice", () => {
  test("should take the answer only when the learner locks it in, then grade by voice, and not carry the words onto the next card", async ({
    page: pw,
  }) => {
    const page = await started(pw);
    await micOn(page);
    expect(await text(page, "#hint")).toContain("Say the answer, then lock it in.");

    // the learner says the answer but does not lock it in
    await hear(page, "structured fields");

    // what was heard is shown, and the card is still face down
    expect(await heard(page)).toBe("“structured fields”");
    await expect(page.locator("#back")).toHaveClass(/hidden/u);

    await hear(page, "lock it in");

    // it is judged, and the hint says to grade by voice
    await revealed(page);
    expect(await verdict(page)).toEqual({ text: "✓ correct", kind: "right" });
    expect(await text(page, "#hint")).toContain("Now say Again, Hard, Good or Easy.");

    await hear(page, "good");

    // the card was graded Good, and the next card is face down with no verdict: the words did not bleed onto it
    await expect(page.locator("#front .prompt")).not.toHaveText(must(Q[0]));
    expect((await savedLog(page)).map(([, , r]) => r)).toEqual([GOOD]);
    await expect(page.locator("#back")).toHaveClass(/hidden/u);
    expect(await verdict(page)).toEqual({ text: "", kind: "" });
  });

  test('should give up on a spoken "I don\'t know", showing the answer and suggesting Again', async ({
    page: pw,
  }) => {
    const page = await started(pw);
    await micOn(page);

    await hear(page, "I don't know");

    // the answer is shown with no verdict, and Again is suggested
    await revealed(page);
    expect(await verdict(page)).toEqual({ text: "", kind: "" });
    expect(await suggested(page)).toBe("Again");
  });

  test("should not give up, or grade, on words that only appear inside a sentence", async ({
    page: pw,
  }) => {
    const page = await started(pw);
    await micOn(page);

    // a learner thinking aloud: "I don't know" and "pass" inside an answer are not giving up
    await hear(page, "I don't know maybe it's the fields I pass in");
    await page.waitForTimeout(300);
    await expect(page.locator("#back")).toHaveClass(/hidden/u);

    await hear(page, "structured fields lock it in");
    await revealed(page);

    // "good" inside a sentence is not a grade; said on its own it is
    await hear(page, "good I knew that one");
    await page.waitForTimeout(300);
    expect(await savedLog(page)).toEqual([]);
    await hear(page, "good");
    await expect.poll(async () => (await savedLog(page)).map(([, , r]) => r)).toEqual([GOOD]);
  });

  test("should judge a spoken wrong answer wrong", async ({ page: pw }) => {
    const page = await started(pw);
    await micOn(page);

    await hear(page, "this browser lock it in");

    // it is wrong, quoting what they said without the commit phrase
    await revealed(page);
    expect(await verdict(page)).toEqual({ text: "✗ you said “this browser”", kind: "wrong" });
  });

  test("should say the microphone is blocked, and turn it off, when the browser refuses it", async ({
    page: pw,
  }) => {
    const page = await started(pw);
    await micOn(page);

    await recognitionEvent(page, "error", { error: "not-allowed" });

    // the learner is told how to fix it, and the button offers voice again
    await expect(page.locator("#heard")).toHaveText(
      "Microphone blocked — allow it in the address bar, then click again.",
    );
    expect(await text(page, "#mic")).toBe("🎙 Answer by voice");
    await pressed(page, "#mic", false);
  });

  test("should ignore a routine silence timeout and keep listening", async ({ page: pw }) => {
    const page = await started(pw);
    await micOn(page);

    await recognitionEvent(page, "error", { error: "no-speech" });

    // nothing is said, and the microphone is still on
    expect(await heard(page)).toBe("");
    await pressed(page, "#mic", true);
  });

  test("should say what went wrong for any other microphone error", async ({ page: pw }) => {
    const page = await started(pw);
    await micOn(page);

    await recognitionEvent(page, "error", { error: "network" });

    // the learner is told which, and the microphone is off
    await expect(page.locator("#heard")).toHaveText("Microphone error: network");
    await pressed(page, "#mic", false);
  });

  test("should start listening again when Chrome ends a session after a stretch of silence", async ({
    page: pw,
  }) => {
    // the microphone on, having heard audio
    const page = await started(pw);
    await micOn(page);
    await page.waitForFunction(() => window.__srStarts === 1);

    await recognitionEvent(page, "end");

    // the same recogniser is started again, and the microphone stays on
    await page.waitForFunction(() => window.__srStarts === 2, undefined, { timeout: 10_000 });
    expect(await page.evaluate(() => window.__srBuilt)).toBe(1);
    await pressed(page, "#mic", true);
  });

  test("should fetch on-device English the first time, then listen on the device", async ({
    page: pw,
  }) => {
    // a Chrome that can recognise English on-device but hasn't downloaded the pack yet
    const page = await started(pw, { onDevice: "downloadable" });

    await micOn(page);

    // it installed the pack and is listening locally, with no error
    await expect.poll(() => page.evaluate(() => window.__sr?.listening)).toBe(true);
    expect(await page.evaluate(() => window.__sr?.processLocally)).toBe(true);
    await expect(page.locator("#heard")).not.toContainText("error");
  });

  test("should listen through Chrome's online recognition, and say so, where on-device English can't be had", async ({
    page: pw,
  }) => {
    const page = await started(pw, { onDevice: "unavailable" });

    await micOn(page);

    await expect.poll(() => page.evaluate(() => window.__sr?.listening)).toBe(true);
    expect(await page.evaluate(() => window.__sr?.processLocally)).toBe(false);
    await expect(page.locator("#heard")).toHaveText(
      "On-device speech isn't available in this browser, so Chrome's online recognition is listening.",
    );
  });

  test("should stop listening when the microphone button is pressed again", async ({
    page: pw,
  }) => {
    const page = await started(pw);
    await micOn(page);

    await page.locator("#mic").click();

    // it is off, the session was stopped, and the hint is the typing one
    expect(await text(page, "#mic")).toBe("🎙 Answer by voice");
    expect(await page.evaluate(() => window.__srAborts)).toBe(1);
    expect(await text(page, "#hint")).toContain("Type it and press Enter");
  });

  test("should say there is no speech recognition in a browser without it", async ({
    page: pw,
  }) => {
    // a browser with no Web Speech API
    const page = await started(pw, { noSpeech: true });

    await page.locator("#mic").click();

    // they are told, and the button stays off
    await expect(page.locator("#heard")).toHaveText(
      "This browser has no Web Speech API — Chrome does.",
    );
    await pressed(page, "#mic", false);
  });

  test("should give up on a microphone that keeps dying before it opens", async ({ page: pw }) => {
    // a microphone that opens but never hears (its sessions end at once)
    const page = await started(pw, { noAudio: true });
    await micOn(page);

    // its session ends four times in a row before any audio (all within the half second the page allows a session to open in)
    await page.evaluate(() => {
      Date.now = () => 0; // pin the clock: a loaded machine must not make "within half a second" untrue
      for (let i = 0; i < 4; i++) window.__sr?.dispatchEvent(new Event("end"));
    });

    // the page stops restarting it and says to type instead
    await expect(page.locator("#heard")).toHaveText(
      "Speech recognition keeps stopping before the mic opens. Type your answer instead.",
    );
    await pressed(page, "#mic", false);
  });

  test("should say the microphone hears nothing when audio never arrives", async ({ page: pw }) => {
    test.setTimeout(40_000);
    // a microphone that opens but never hears
    const page = await started(pw, { noAudio: true });

    await micOn(page);

    // after a few seconds the page says to check the input device
    await expect(page.locator("#heard")).toHaveText(
      "Mic is open but hearing nothing — check your input device, or just type.",
      { timeout: 25_000 },
    );
  });
});

test.describe("syncing history", () => {
  test("should send the deck's reviews to the account with the learner's token, and say it synced", async ({
    page: pw,
  }) => {
    const page = await open(pw, { log: [["d1::q-a", daysAgo(1), GOOD]] });

    await ready(page);
    await synced(page, "synced");

    // the server was sent the deck, the review it did not have, and the sign-in token
    expect(page.server.posts.at(-1)).toEqual({
      deckId: "demo",
      events: [["d1::q-a", expect.any(Number), GOOD]],
      auth: `Bearer ${TOKEN}`,
    });
  });

  test("should send a new review a few seconds after it is graded, and only that one", async ({
    page: pw,
  }) => {
    test.setTimeout(70_000);
    // a learner who has synced once; just reviewed card 3, so it is not due and card 1 is next
    const page = await started(pw, { log: [["d3::q-a", Date.now() - 5000, GOOD]] });
    await synced(page, "synced");

    await answer(page, "Structured fields");
    await grade(page, "Good");

    // a few seconds later the server is sent that review, and only it: not the older one it already has
    const sentGrade = () =>
      page.server.posts.find((p) => p.events.some(([id]) => id === "d1::q-a"));
    await expect.poll(sentGrade, { timeout: 40_000 }).toBeTruthy();
    expect(must(sentGrade()).events.map(([id, , r]) => [id, r])).toEqual([["d1::q-a", GOOD]]);
  });

  test("should pull the reviews another device made, once each, and say how many", async ({
    page: pw,
  }) => {
    // this device has reviewed card 1, and another device has reviewed cards 1 and 2
    const both: [string, number, 3][] = [
      ["d1::q-a", daysAgo(3), GOOD],
      ["d2::q-a", daysAgo(2), GOOD],
    ];
    const page = await open(pw, { log: [must(both[0])], remote: both });

    await ready(page);
    await synced(page, /pulled/u);

    // only the review it lacked is pulled, in the singular, and both cards now count as seen
    expect(await text(page, "#sync")).toBe("synced — pulled 1 review from another device");
    expect(await status(page)).toMatch(/^5 cards · 2 seen/u);
    expect((await savedLog(page)).map(([id]) => id)).toEqual(["d1::q-a", "d2::q-a"]);
  });

  test("should say reviews in the plural when it pulls more than one", async ({ page: pw }) => {
    // another device that has reviewed two cards this one has not
    const page = await open(pw, {
      remote: [
        ["d2::q-a", daysAgo(3), GOOD],
        ["d3::q-a", daysAgo(2), GOOD],
      ],
    });

    await ready(page);
    await synced(page, /pulled/u);

    // it says two, and the status counts them
    expect(await text(page, "#sync")).toBe("synced — pulled 2 reviews from another device");
    expect(await status(page)).toMatch(/^5 cards · 2 seen/u);
  });

  test("should keep working when the server is down, and say the reviews are saved here", async ({
    page: pw,
  }) => {
    // a sync server that is down
    const page = await open(pw, { down: true });

    await ready(page);
    await synced(page, /offline/u);

    // it says so, with why
    expect(await text(page, "#sync")).toBe(
      "offline — reviews are saved here and will sync later (HTTP 503)",
    );

    // the learner grades a card anyway
    await answer(page, "Structured fields");
    await grade(page, "Good");

    // the review is saved on this device
    expect((await savedLog(page)).map(([id, , r]) => [id, r])).toEqual([["d1::q-a", GOOD]]);
  });

  test("should sync again when the browser comes back online or the tab is shown again", async ({
    page: pw,
  }) => {
    // a learner who has synced once
    const page = await started(pw);
    await synced(page, "synced");
    const n = page.server.posts.length;

    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    // it synced again
    await expect.poll(() => page.server.posts.length).toBe(n + 1);

    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
    );

    // it synced once more
    await expect.poll(() => page.server.posts.length).toBe(n + 2);
  });
});

test.describe("signing in", () => {
  test("should sign in through the login page, proving the code is the page's own, and say who is signed in", async ({
    page: pw,
  }) => {
    // a signed-out learner
    const page = await started(pw, { account: "out" });

    await page.getByRole("button", { name: "Sign in" }).click();

    // back from the login page: signed in, and the address no longer carries the code
    await expect(page.locator("#who")).toHaveText("Signed in as ann@example.com");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeHidden();
    expect(new URL(page.url()).search).toBe("");

    // the code was traded with the verifier whose hash the login page was given (PKCE)
    const sent = must(page.server.tokenRequests[0]);
    expect(sent.get("grant_type")).toBe("authorization_code");
    expect(sent.get("code")).toBe("the-code");
    expect(sent.get("code_verifier")).toMatch(/^[\w-]{43}$/u);
  });

  test("should refuse a sign-in code it didn't ask for", async ({ page: pw }) => {
    // a learner partway through signing in, who follows someone else's link carrying a login code of theirs
    const page = await open(pw, { account: "out" });
    await page.evaluate(() =>
      sessionStorage.setItem(
        "ingrain:pkce",
        JSON.stringify({ verifier: "v".repeat(43), state: "mine" }),
      ),
    );
    await page.goto("/?code=someone-elses&state=forged");
    await ready(page);

    // the page says so, stays signed out, and never trades the code
    await expect(page.locator("#sync")).toHaveText(
      "sign-in didn't match the one this page started; try again",
    );
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    expect(page.server.tokenRequests).toEqual([]);
  });

  test("should offer no sign-in where the server has none", async ({ page: pw }) => {
    const page = await started(pw, { account: "none" });
    await expect(page.locator("#status")).toContainText(/^5 cards/u);
    await expect(page.getByRole("button", { name: "Sign in" })).toBeHidden();
  });

  test("should ask before adding this browser's reviews to the account, and add them when told", async ({
    page: pw,
  }) => {
    // reviews made here while signed out, one of which the account already holds
    const here: [string, number, 3][] = [
      ["d1::q-a", daysAgo(3), GOOD],
      ["d2::q-a", daysAgo(2), GOOD],
      ["d3::q-a", daysAgo(1), GOOD],
    ];
    const page = await started(pw, { log: here, remote: [must(here[0])], ask: true });

    // it asks, counting only the two the account lacks, and sends nothing until answered
    await expect(page.locator("#merge")).toContainText(
      "This browser has 2 reviews not in your account. Add them?",
    );
    expect(page.server.posts.flatMap((p) => p.events)).toEqual([]);

    await page.getByRole("button", { name: "Add them" }).click();

    // the account now holds all three, and the question is gone
    await synced(page, "synced");
    expect(must(page.server.logs["demo"]).map(([id]) => id)).toEqual([
      "d1::q-a",
      "d2::q-a",
      "d3::q-a",
    ]);
    await expect(page.locator("#merge")).toBeHidden();
  });

  test("should keep this browser's reviews out of the account when told, but send the ones made after", async ({
    page: pw,
  }) => {
    test.setTimeout(60_000);
    // a review made here a moment ago while signed out, which the account lacks (card 3, so card 1 is next)
    const page = await started(pw, { log: [["d3::q-a", Date.now() - 5000, GOOD]], ask: true });
    await page.getByRole("button", { name: "Keep them here only" }).click();
    await synced(page, "synced");

    // a new review, graded now
    await answer(page, "Structured fields");
    await grade(page, "Good");

    // only the new one reaches the account
    await expect
      .poll(() => (page.server.logs["demo"] ?? []).map(([id]) => id), { timeout: 40_000 })
      .toEqual(["d1::q-a"]);

    // and after a reload it doesn't ask again
    await page.reload();
    await ready(page);
    await synced(page, "synced");
    await expect(page.locator("#merge")).toBeHidden();
  });

  test("should not ask when the account already holds every review in this browser", async ({
    page: pw,
  }) => {
    const log: [string, number, 3][] = [["d1::q-a", daysAgo(1), GOOD]];
    const page = await started(pw, { log, remote: log, ask: true });
    await synced(page, "synced");
    await expect(page.locator("#merge")).toBeHidden();
  });
});

test.describe("decks on the account", () => {
  test("should save a deck to the account, list it, and open it from there on another visit", async ({
    page: pw,
  }) => {
    // a signed-in learner with a deck of their own
    const page = await started(pw);
    await loadDeckFile(page, PEOPLE);

    await page.getByRole("button", { name: "Save this deck to my account" }).click();

    // the account holds it, without the file name the page keeps for itself
    await synced(page, 'saved "People" to your account');
    expect(page.server.decks["people"]).toEqual(PEOPLE);
    const listed = page.locator("#decks").getByRole("button", { name: "People" });
    await expect(listed).toBeVisible();

    // on the next visit the page opens the demo; the learner opens their deck from the account
    await page.reload();
    await ready(page);
    await page.locator("#decks").getByRole("button", { name: "People" }).click();
    await expect(page.locator("#status")).toContainText(/^3 cards/u);
  });

  test("should show no deck library to a signed-out learner", async ({ page: pw }) => {
    const page = await started(pw, { account: "out" });
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(page.locator("#library")).toBeHidden();
  });
});

test.describe("backing up progress", () => {
  test("should export the review log as a file the learner can keep", async ({ page: pw }) => {
    // one card graded
    const page = await started(pw);
    await answer(page, "Structured fields");
    await grade(page, "Good");

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("#export").click(),
    ]);

    // the file holds the deck's id and the log the browser saved
    expect(download.suggestedFilename()).toBe("ingrain-demo-progress.json");
    const file: unknown = JSON.parse(
      await readFile(must(await download.path(), "download path"), "utf8"),
    );
    const saved = await savedLog(page);
    expect(file).toEqual({ v: 1, deckId: "demo", log: saved });
    expect(saved.map(([id, , r]) => [id, r])).toEqual([["d1::q-a", GOOD]]);
  });

  test("should merge an imported backup into the history, once, in time order", async ({
    page: pw,
  }) => {
    // card 2 reviewed a day ago on this device, and a backup with that review and one for card 3 two days ago
    const mine: [string, number, 3] = ["d2::q-a", daysAgo(1), GOOD],
      theirs: [string, number, 3] = ["d3::q-a", daysAgo(2), GOOD];
    const page = await started(pw, { log: [mine] });
    const backup = jsonFile("ingrain-demo-progress.json", {
      v: 1,
      deckId: "demo",
      log: [mine, theirs],
    });

    // the learner imports the backup, twice
    for (let i = 0; i < 2; i++) {
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.locator("#importBtn").click(),
      ]);
      await chooser.setFiles(backup);
      await expect(page.locator("#status")).toContainText("2 seen");
    }

    // each review is in the history once, oldest first, and the status counts two cards seen
    expect(await savedLog(page)).toEqual([theirs, mine]);
    expect(await status(page)).toMatch(/^5 cards · 2 seen/u);
  });
});
