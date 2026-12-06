// r2-drill with no sync endpoint (the backend is between homes): history must stay in the browser, and the page
// must neither call a server nor offer a sync link that leads nowhere.
import { describe, it, expect } from "vitest";
import { open, ready, text, status, answer, grade } from "./helpers.ts";

describe("running with no sync endpoint", () => {
  it.concurrent("should keep history in the browser, offer no sync link, and call no server", async () => {
    const page = await viz.given("a page with no sync endpoint", async () => {
      const p = await open({ noSync: true });
      await ready(p);
      return p;
    });

    await viz.when("the learner grades a card", async () => {
      await answer(page, "Structured fields");
      await grade(page, "Good");
    });

    await viz.then(
      "the grade is saved here, nothing is posted, and no sync link is offered",
      async () => {
        expect(await status(page)).toBe("5 cards · 1 seen · 0 due now · 1 new today");
        await new Promise((r) => {
          setTimeout(r, 4500);
        }); // past the 4 s a grade waits before it syncs
        expect(page.server.posts).toEqual([]);
        expect(await page.$eval("#mylink", (b) => b.hasAttribute("hidden"))).toBe(true);
        expect(await text(page, "#sync")).toBe("");
      },
    );
  });
});
