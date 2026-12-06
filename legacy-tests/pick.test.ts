// r2-drill pick cards: a name is shown and the learner picks the face out of four. The silent failures: a wrong
// option that is filtered out of the deck, a pick graded against the wrong face, a spoken number that commits early.
import { describe, it, expect } from "vitest";
import {
  open,
  ready,
  text,
  prompt,
  verdict,
  ratings,
  hear,
  micOn,
  loadDeckFile,
  type DrillPage,
} from "./helpers.ts";
import { must } from "@viz/kit";

describe("picking a face out of four", () => {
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
  const offered = async (page: DrillPage) =>
    page.$$eval(".choice img", (imgs) => imgs.map((i) => i.getAttribute("src")?.split("#")[1]));
  const withFaces = async (voice = false) => {
    const p = await open();
    await ready(p);
    await loadDeckFile(p, FACES, "faces.json");
    if (voice) await micOn(p);
    return p;
  };
  const optionOf = async (page: DrillPage, id: string) => (await offered(page)).indexOf(id) + 1;
  const revealed = async (page: DrillPage) => {
    await page.waitForFunction(
      () => !document.querySelector("#back")?.classList.contains("hidden"),
    );
  };

  it.concurrent("should ask with the name, offer the note and its first three confusables in play, and hide the typing box", async () => {
    const page = await viz.given(
      "a deck of faces whose first card names three confusables in play",
      async () => {
        const p = await withFaces();
        return p;
      },
    );

    await viz.when("its first card is shown", async () => {
      await page.waitForSelector(".choice");
    });

    await viz.then(
      "the prompt is the name, the four options are Ada and her three in-play confusables (the alumna and Barbara left out), and there is no answer box",
      async () => {
        expect(await prompt(page)).toBe("Ada Lovelace");
        expect(
          (await offered(page)).toSorted((a, b) => String(a).localeCompare(String(b))),
        ).toEqual(["ada", "alan", "edsger", "grace"]);
        expect(await page.$eval("#answer", (e) => e.classList.contains("hidden"))).toBe(true);
        expect(await text(page, "#hint")).toBe("Click a face, or press 1–4.");
      },
    );
  });

  it.concurrent("should mark a click on the right face correct, outline it green, and suggest Good", async () => {
    const page = await viz.given("the first face card", async () => {
      const p = await withFaces();
      await p.waitForSelector(".choice");
      return p;
    });

    await viz.when("the learner clicks Ada's face", async () => {
      await page.click(`[data-viz-id="choice-${await optionOf(page, "ada")}"]`);
      await revealed(page);
    });

    await viz.then(
      "it is judged correct, her face is outlined right, and Good is suggested",
      async () => {
        expect(await verdict(page)).toEqual({ text: "✓ correct", kind: "right" });
        expect(
          await page.$$eval(".choice.right img", (i) =>
            i.map((x) => x.getAttribute("src")?.split("#")[1]),
          ),
        ).toEqual(["ada"]);
        expect(await page.$$eval(".choice.wrong", (b) => b.length)).toBe(0);
        expect((await ratings(page)).find(([, on]) => on)?.[0]).toBe("Good");
      },
    );
  });

  it.concurrent("should name who a wrong pick was, outline both faces, and suggest Again", async () => {
    const page = await viz.given("the first face card", async () => {
      const p = await withFaces();
      await p.waitForSelector(".choice");
      return p;
    });

    await viz.when("the learner presses the number of Grace's face", async () => {
      await page.keyboard.type(String(await optionOf(page, "grace")));
      await revealed(page);
    });

    await viz.then(
      "it says that was Grace, Grace is outlined wrong and Ada right, and Again is suggested",
      async () => {
        expect(await verdict(page)).toEqual({ text: "✗ that was Grace Hopper", kind: "wrong" });
        expect(
          await page.$eval(".choice.wrong img", (i) => i.getAttribute("src")?.split("#")[1]),
        ).toBe("grace");
        expect(
          await page.$eval(".choice.right img", (i) => i.getAttribute("src")?.split("#")[1]),
        ).toBe("ada");
        expect((await ratings(page)).find(([, on]) => on)?.[0]).toBe("Again");
      },
    );
  });

  it.concurrent("should pick the option the learner says by number, with no commit phrase", async () => {
    const page = await viz.given("the first face card, the microphone on", async () => {
      const p = await withFaces(true);
      await p.waitForSelector(".choice");
      return p;
    });

    await viz.when("the learner says Ada's option number as a word", async () => {
      const words = ["one", "two", "three", "four"];
      await hear(page, `number ${must(words[(await optionOf(page, "ada")) - 1])}`);
      await revealed(page);
    });

    await viz.then("the card is answered right, and the hint asks for a grade", async () => {
      expect(await verdict(page)).toEqual({ text: "✓ correct", kind: "right" });
      expect(await text(page, "#hint")).toBe("Now say Again, Hard, Good or Easy.");
    });
  });

  it.concurrent("should wait for the learner to finish speaking, and give up on request", async () => {
    const page = await viz.given("the first face card, the microphone on", async () => {
      const p = await withFaces(true);
      await p.waitForSelector(".choice");
      return p;
    });

    await viz.when('the learner is still saying "two", then says "I don\'t know"', async () => {
      await hear(page, "two", false);
      expect(await page.$eval("#back", (e) => e.classList.contains("hidden"))).toBe(true);
      expect(await text(page, "#hint")).toBe(
        "Say one to four, left to right. Stuck? Say I don't know.",
      );
      await hear(page, "I don't know");
      await revealed(page);
    });

    await viz.then("nothing was picked, no verdict is shown, and Again is suggested", async () => {
      expect(await verdict(page)).toEqual({ text: "", kind: "" });
      expect(await page.$$eval(".choice.right, .choice.wrong", (b) => b.length)).toBe(0);
      expect((await ratings(page)).find(([, on]) => on)?.[0]).toBe("Again");
    });
  });
});
