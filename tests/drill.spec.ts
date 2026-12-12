// Ingrain: spaced repetition in a tab. What a learner does: answer a card, grade it, come
// back later; bring their own deck; let their history follow them between devices. The silent failures: an answer
// judged right that is another card's, a review that is not saved or is counted twice, a card served out of
// order, and history that does not sync and says it did.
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
  answer,
  giveUp,
  grade,
  savedLog,
  synced,
  buckets,
  loadDeckFile,
  jsonFile,
  PEOPLE,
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
import { must } from "../src/core/must.ts";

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

test.describe("the goal", () => {
  const DAY = 86_400_000;
  /** A time as the datetime-local box takes it, in the browser's time zone (the test's). */
  const local = (ms: number) =>
    new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const inDays = (d: number) => {
    const t = new Date(Date.now() + d * DAY);
    t.setHours(9, 0, 0, 0);
    return t.getTime();
  };
  /** What the summary says is left: whole days, rounded up, as the page counts them. */
  const left = (by: number) => `${Math.ceil((by - Date.now()) / DAY)} days left`;
  const setGoal = async (page: DrillPage, retention: string, by: number | null) => {
    await page.locator("#goalBox summary").click();
    await page.locator("#gRetention").fill(retention);
    if (by !== null) await page.locator("#gBy").fill(local(by));
  };
  const savedSettings = async (page: DrillPage) =>
    JSON.parse(
      await page.evaluate(() => localStorage.getItem("ingrain:demo:settings") ?? "null"),
    ) as unknown;

  test("should save a goal and FSRS settings for the deck, on the account too, and count down to it", async ({
    page: pw,
  }) => {
    const page = await started(pw);
    const by = inDays(10);

    await setGoal(page, "95", by);
    await page.locator("#fFuzz").uncheck();
    await page.locator("#fSteps").fill("1m 1h");
    await page.locator("#gSave").click();

    await expect(page.locator("#gSays")).toHaveText("saved");
    await expect(page.locator("#goalSummary")).toContainText(/^Goal: 95% by /u);
    await expect(page.locator("#goalSummary")).toContainText(`(${left(by)})`);
    const want = {
      goal: { retention: 0.95, by },
      fsrs: { enable_fuzz: false, learning_steps: ["1m", "1h"] },
    };
    expect(page.server.settings["demo"]).toEqual(want);
    expect(await savedSettings(page)).toEqual(want);
  });

  test("should schedule nothing past the goal", async ({ page: pw }) => {
    // GIVEN a goal two days away
    const page = await started(pw);
    await setGoal(page, "95", inDays(2));
    await page.locator("#gSave").click();
    await expect(page.locator("#gSays")).toHaveText("saved");

    // WHEN the first card is answered right and graded Easy, which FSRS would otherwise put weeks out
    await answer(page, "Structured fields");
    await grade(page, "Easy");

    // THEN it is due within the week, before the goal
    expect(await buckets(page)).toMatchObject({ "1–7 days": 1, "1–4 weeks": 0 });
  });

  test("should take the account's goal over this browser's, and keep it in the browser", async ({
    page: pw,
  }) => {
    const by = inDays(30);
    const page = await started(pw, { settings: { demo: { goal: { retention: 0.9, by } } } });

    await expect(page.locator("#goalSummary")).toContainText(/^Goal: 90% by /u);
    await expect(page.locator("#goalSummary")).toContainText(`(${left(by)})`);
    await expect.poll(() => savedSettings(page)).toEqual({ goal: { retention: 0.9, by } });
  });

  test("should keep a signed-out learner's goal in the browser only", async ({ page: pw }) => {
    const page = await started(pw, { account: "out" });

    await setGoal(page, "80", inDays(5));
    await page.locator("#gSave").click();

    await expect(page.locator("#gSays")).toHaveText("saved in this browser");
    expect(page.server.settings).toEqual({});
    await page.reload();
    await ready(page);
    await expect(page.locator("#goalSummary")).toContainText("Goal: 80% by");
  });

  test("should refuse a goal it can't use, and save nothing", async ({ page: pw }) => {
    const page = await started(pw);

    await setGoal(page, "120", inDays(5));
    await page.locator("#gSave").click();
    await expect(page.locator("#gSays")).toHaveText(
      "The goal's retention is a percentage between 1 and 99.",
    );
    await page.locator("#gRetention").fill("90");
    await page.locator("#gBy").fill("");
    await page.locator("#gSave").click();
    await expect(page.locator("#gSays")).toHaveText("The goal needs a date and time.");

    expect(page.server.settings).toEqual({});
    await expect(page.locator("#goalSummary")).toHaveText("Goal");
  });

  test("should clear the deck's goal and settings", async ({ page: pw }) => {
    const page = await started(pw, {
      settings: {
        demo: { goal: { retention: 0.9, by: inDays(3) }, fsrs: { maximum_interval: 7 } },
      },
    });
    await expect(page.locator("#goalSummary")).toContainText("Goal: 90%");

    await page.locator("#goalBox summary").click();
    await page.locator("#gClear").click();

    await expect(page.locator("#gSays")).toHaveText("cleared");
    await expect(page.locator("#goalSummary")).toHaveText("Goal");
    expect(page.server.settings["demo"]).toEqual({});
  });
});
