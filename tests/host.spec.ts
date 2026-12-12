// The library from the outside: /docs/demo/ is a minimal host that imports @rascaltwo/ingrain by name (resolved to
// the committed dist/), gives <ingrain-drill> a schedule with a goal three days out, and saves the log on `change`.
import { test, expect } from "@playwright/test";

test("a host runs a deck toward a goal and keeps the log through the change event", async ({
  page,
}) => {
  // GIVEN the demo host, which reaches nothing outside its own files
  await page.route(/^(?!http:\/\/127\.0\.0\.1:4173\/)/u, (r) => r.abort("blockedbyclient"));
  await page.goto("/docs/demo/");
  await expect(page.locator("#goal")).toContainText("Goal: retain 95% by");
  await expect(page.locator("#front .prompt")).toHaveText("What holds the data in this format?");

  // WHEN the learner answers right and grades the card Easy
  await page.locator("#answer").pressSequentially("Structured fields");
  await page.keyboard.press("Enter");
  await expect(page.locator("#verdict")).toHaveText("✓ correct");
  await page.locator("#rating button", { hasText: /^Easy$/u }).click();

  // THEN the host saved the log, the card is due before the goal, and both survive a reload
  const scheduled = page.getByRole("list", { name: "Scheduled" });
  await expect(scheduled).toHaveText(/^d1::q-a: due in [0-3] days$/u);
  const log = JSON.parse(
    (await page.evaluate(() => localStorage.getItem("demo:demo:log"))) ?? "[]",
  ) as unknown[];
  expect(log).toEqual([["d1::q-a", expect.any(Number), 4]]);
  await page.reload();
  await expect(scheduled).toHaveText(/^d1::q-a: due in [0-3] days$/u);
  await expect(page.locator("#front .prompt")).toHaveText("What is a card, exactly?");
});
