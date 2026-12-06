// A signed-out learner: history stays in the browser, and the page calls no API with it.
import { test, expect } from "@playwright/test";
import { open, ready, status, answer, grade } from "./helpers.ts";

test.describe("signed out", () => {
  test("should keep history in the browser, offer sign-in, and send no reviews anywhere", async ({
    page: pw,
  }) => {
    const page = await open(pw, { account: "out" });
    await ready(page);

    await answer(page, "Structured fields");
    await grade(page, "Good");

    expect(await status(page)).toBe("5 cards · 1 seen · 0 due now · 1 new today");
    await page.waitForTimeout(4500); // past the 4 s a grade waits before it syncs
    expect(page.server.posts).toEqual([]);
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(page.locator("#sync")).toHaveText("");
  });
});
