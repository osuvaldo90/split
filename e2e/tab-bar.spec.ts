import { test, expect, type Page, type Locator } from "@playwright/test";

// Phone size, short enough that every tab below has to scroll.
const PHONE = { width: 320, height: 568 };

/** Scrolls to the end of the page and checks `last` ends above the tab bar. */
async function expectClearOfTabBar(page: Page, last: Locator) {
  await expect(last).toBeVisible();
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollHeight -
      document.documentElement.clientHeight,
  );
  expect(overflow).toBeGreaterThan(0);

  // Retried because the page can still grow as live data arrives
  await expect(async () => {
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    const lastBox = (await last.boundingBox())!;
    const navBox = (await page.getByRole("navigation").boundingBox())!;
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(navBox.y);
  }).toPass({ timeout: 5000 });
}

test.describe("Bottom tab bar", () => {
  test.use({ viewport: PHONE });

  test("E2E-14: the end of every tab scrolls clear of the tab bar", async ({
    page,
  }) => {
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}/);

    // Add and claim enough items to make the Items and Totals tabs scroll
    for (let i = 1; i <= 10; i++) {
      const name = `Dish ${String(i).padStart(2, "0")}`;
      await page.click('button:has-text("+ Add Item")');
      await page.fill('input[placeholder="Item name"]', name);
      await page.fill('input[inputmode="decimal"]', "10.00");
      await page.click('button:has-text("Save")');
      const item = page.locator(".rounded-lg").filter({ hasText: name });
      await item.getByText(name).click();
      await expect(item.getByText("Alice")).toBeVisible();
    }
    await expectClearOfTabBar(
      page,
      page.getByText("Items Total").locator(".."),
    );

    await page.getByRole("link", { name: "Tax & Tip" }).click();
    await expectClearOfTabBar(
      page,
      page.getByText("Tip:", { exact: true }).locator(".."),
    );

    await page.getByRole("link", { name: "Totals" }).click();
    await page.getByRole("button").filter({ hasText: "Alice" }).click();
    await expect(page.getByText("Dish 10")).toBeVisible();
    await expectClearOfTabBar(
      page,
      page.locator(".rounded-lg").filter({ hasText: "Group Total" }),
    );
  });
});
