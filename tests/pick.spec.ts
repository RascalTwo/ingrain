// Ingrain pick cards: a name is shown and the learner picks the face out of four. The silent failures: a wrong
// option that is filtered out of the deck, a pick graded against the wrong face, a spoken number that commits early.
import { test, expect } from "@playwright/test";
import {
  open,
  ready,
  text,
  prompt,
  verdict,
  suggested,
  revealed,
  hear,
  micOn,
  loadDeckFile,
  type DrillPage,
} from "./helpers.ts";
import { must } from "../src/must.ts";

test.describe("picking a face out of four", () => {
  // Each photo is a 1×1 GIF whose fragment names its note, so a test can tell the options apart.
  const GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=";
  const person = (id: string, name: string, weight: number, extra: object = {}) => ({
    id,
    weight,
    tags: ["staff"],
    fields: { name, photo: `${GIF}#${id}` },
    ...extra,
  });
  /** Ada is studied first. Her confusables are, best first: an alumna, Grace, Alan, Edsger; Barbara is never offered. */
  const FACES = {
    id: "faces",
    name: "Faces",
    templates: [
      {
        id: "pick",
        name: "Name → Face",
        front: '<div class="prompt">{{name}}</div>',
        back: '<div class="sub">{{name}}</div>',
        answerField: "name",
        requires: ["photo", "name"],
        pick: "photo",
      },
    ],
    defaultTags: ["staff"],
    notes: [
      person("ada", "Ada Lovelace", 9, { similar: ["gone", "grace", "alan", "edsger"] }),
      person("grace", "Grace Hopper", 1),
      person("alan", "Alan Turing", 1),
      person("edsger", "Edsger Dijkstra", 1),
      person("barbara", "Barbara Liskov", 1),
      { ...person("gone", "Gone Person", 1), tags: ["alumni"] },
    ],
  };
  const idOf = (src: string | null) => src?.split("#")[1];
  const offered = (page: DrillPage) =>
    page.locator(".choice img").evaluateAll((imgs) => imgs.map((i) => i.getAttribute("src")));
  const withFaces = async (pw: Parameters<typeof open>[0], voice = false) => {
    const p = await open(pw);
    await ready(p);
    await loadDeckFile(p, FACES, "faces.json");
    if (voice) await micOn(p);
    await expect(p.locator(".choice")).toHaveCount(4);
    return p;
  };
  const optionOf = async (page: DrillPage, id: string) =>
    (await offered(page)).map(idOf).indexOf(id) + 1;

  test("should ask with the name, offer the note and its first three confusables in play, and hide the typing box", async ({
    page: pw,
  }) => {
    const page = await withFaces(pw);

    expect(await prompt(page)).toBe("Ada Lovelace");
    expect(
      (await offered(page)).map(idOf).toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(["ada", "alan", "edsger", "grace"]);
    await expect(page.locator("#answer")).toHaveClass(/hidden/u);
    expect(await text(page, "#hint")).toBe("Click a face, or press 1–4.");
  });

  test("should mark a click on the right face correct, outline it green, and suggest Good", async ({
    page: pw,
  }) => {
    const page = await withFaces(pw);

    await page
      .locator(".choice")
      .nth((await optionOf(page, "ada")) - 1)
      .click();
    await revealed(page);

    expect(await verdict(page)).toEqual({ text: "✓ correct", kind: "right" });
    expect(
      (
        await page
          .locator(".choice.right img")
          .evaluateAll((i) => i.map((x) => x.getAttribute("src")))
      ).map(idOf),
    ).toEqual(["ada"]);
    await expect(page.locator(".choice.wrong")).toHaveCount(0);
    expect(await suggested(page)).toBe("Good");
  });

  test("should name who a wrong pick was, outline both faces, and suggest Again", async ({
    page: pw,
  }) => {
    const page = await withFaces(pw);

    await page.keyboard.type(String(await optionOf(page, "grace")));
    await revealed(page);

    expect(await verdict(page)).toEqual({ text: "✗ that was Grace Hopper", kind: "wrong" });
    expect(idOf(await page.locator(".choice.wrong img").getAttribute("src"))).toBe("grace");
    expect(idOf(await page.locator(".choice.right img").getAttribute("src"))).toBe("ada");
    expect(await suggested(page)).toBe("Again");
  });

  test("should pick the option the learner says by number, with no commit phrase", async ({
    page: pw,
  }) => {
    const page = await withFaces(pw, true);

    const words = ["one", "two", "three", "four"];
    await hear(page, `number ${must(words[(await optionOf(page, "ada")) - 1])}`);
    await revealed(page);

    expect(await verdict(page)).toEqual({ text: "✓ correct", kind: "right" });
    expect(await text(page, "#hint")).toBe("Now say Again, Hard, Good or Easy.");
  });

  test("should not pick an option from a number word inside a sentence", async ({ page: pw }) => {
    const page = await withFaces(pw, true);

    // "for" sounds like four, "to" like two: inside a sentence they are not a pick
    await hear(page, "she works for John Deere and came to the office");
    await page.waitForTimeout(300);
    await expect(page.locator("#back")).toHaveClass(/hidden/u);
    await expect(page.locator(".choice.right, .choice.wrong")).toHaveCount(0);
  });

  test("should wait for the learner to finish speaking, and give up on request", async ({
    page: pw,
  }) => {
    const page = await withFaces(pw, true);

    // still saying "two"
    await hear(page, "two", false);
    await expect(page.locator("#back")).toHaveClass(/hidden/u);
    expect(await text(page, "#hint")).toBe(
      "Say one to four, left to right. Stuck? Say I don't know.",
    );
    await hear(page, "I don't know");
    await revealed(page);

    // nothing was picked, no verdict is shown, and Again is suggested
    expect(await verdict(page)).toEqual({ text: "", kind: "" });
    await expect(page.locator(".choice.right, .choice.wrong")).toHaveCount(0);
    expect(await suggested(page)).toBe("Again");
  });
});
