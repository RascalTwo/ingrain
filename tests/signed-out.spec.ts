// Ingrain with no sync endpoint (the backend is between homes): history must stay in the browser, and the page
// must neither call a server nor offer a sync link that leads nowhere.
import { test, expect } from "@playwright/test";
import { open, ready, status, answer, grade } from "./helpers.ts";

test.describe("running with no sync endpoint", () => {
  test("should keep history in the browser, offer no sync link, and call no server", async ({
    page: pw,
  }) => {
    const page = await open(pw, { noSync: true });
    await ready(page);

    await answer(page, "Structured fields");
    await grade(page, "Good");

    expect(await status(page)).toBe("5 cards · 1 seen · 0 due now · 1 new today");
    await page.waitForTimeout(4500); // past the 4 s a grade waits before it syncs
    expect(page.server.posts).toEqual([]);
    await expect(page.locator("#mylink")).toBeHidden();
    await expect(page.locator("#sync")).toHaveText("");
  });
});
