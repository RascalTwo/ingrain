import { test, expect } from "@playwright/test";
test("demo deck shows a card", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Ingrain" })).toBeVisible();
  await page.getByRole("button", { name: "Demo deck" }).click();
  await expect(page.locator("#front .prompt")).toBeVisible();
  await page.locator("#answer").press("Enter");
  await expect(page.getByRole("button", { name: "Good" })).toBeVisible();
  expect(errors).toEqual([]);
});
