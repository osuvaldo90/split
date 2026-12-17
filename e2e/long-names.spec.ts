import { test, expect, type Page, type Locator } from "@playwright/test";

// Names can be up to 100 characters with no spaces. Chips must truncate them
// instead of pushing the page wider than a phone screen.
const LONG_NAME = "X".repeat(100);
const NORMAL_LONG_NAME = "Bartholomew Montgomery-Smith";
const PHONE = { width: 320, height: 640 };

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function isTruncated(el: Locator) {
  return el.evaluate((node) => node.scrollWidth > node.clientWidth);
}

test.describe("Long participant names", () => {
  test("E2E-09: name chips truncate on a 320px screen", async ({ browser }) => {
    const hostContext = await browser.newContext({ viewport: PHONE });
    const guestContext = await browser.newContext({ viewport: PHONE });

    try {
      // Host with a normal long name creates the bill and adds an item
      const hostPage = await hostContext.newPage();
      await hostPage.goto("/");
      await hostPage.fill("input#name", NORMAL_LONG_NAME);
      await hostPage.click('button:has-text("Start Bill")');
      await expect(hostPage).toHaveURL(/\/bill\/([A-Z0-9]{6})/);
      const code = hostPage.url().match(/\/bill\/([A-Z0-9]{6})/)![1];

      await hostPage.click('button:has-text("+ Add Item")');
      await hostPage.fill('input[placeholder="Item name"]', "Nachos");
      await hostPage.fill('input[inputmode="decimal"]', "12.00");
      await hostPage.click('button:has-text("Save")');
      const hostItem = hostPage
        .locator(".rounded-lg")
        .filter({ hasText: "Nachos" })
        .filter({ hasText: "$12.00" });
      await expect(hostItem).toBeVisible();
      await hostItem.click();

      // Guest with a 100-character name joins and claims the item
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${code}`);
      await guestPage.fill("input#join-name", LONG_NAME);
      await guestPage.click('button:has-text("Join Bill")');
      const guestItem = guestPage
        .locator(".rounded-lg")
        .filter({ hasText: "Nachos" })
        .filter({ hasText: "Tap to split" });
      await expect(guestItem).toBeVisible();
      await guestItem.click();

      // Host sees the join toast truncated within the screen
      const toastName = hostPage
        .locator(".fixed")
        .filter({ hasText: "joined" })
        .getByTitle(LONG_NAME);
      await expect(toastName).toBeVisible();
      expect(await isTruncated(toastName)).toBe(true);
      const toastBox = (await toastName.locator("..").boundingBox())!;
      expect(toastBox.x).toBeGreaterThanOrEqual(0);
      expect(toastBox.x + toastBox.width).toBeLessThanOrEqual(PHONE.width);
      await expect(
        hostPage.locator(".fixed").getByText("joined", { exact: true }),
      ).toBeVisible();

      // Who's Here: long name truncated, normal long name and "(host)" whole
      const whosHere = hostPage
        .locator('h2:has-text("Who\'s Here")')
        .locator("..");
      const longChipName = whosHere.getByTitle(LONG_NAME);
      await expect(longChipName).toBeVisible();
      expect(await isTruncated(longChipName)).toBe(true);
      const hostChipName = whosHere.getByTitle(NORMAL_LONG_NAME);
      expect(await isTruncated(hostChipName)).toBe(false);
      await expect(whosHere.getByText("(host)")).toBeVisible();

      // Claimer chips: long name truncated, × button still visible
      const claimerChip = hostItem.getByTitle(LONG_NAME);
      await expect(claimerChip).toBeVisible();
      expect(await isTruncated(claimerChip)).toBe(true);
      expect(await isTruncated(hostItem.getByTitle(NORMAL_LONG_NAME))).toBe(
        false,
      );
      const removeButton = hostItem.getByRole("button", {
        name: `Remove ${LONG_NAME}'s claim`,
      });
      await expect(removeButton).toBeInViewport({ ratio: 1 });

      await expectNoHorizontalScroll(hostPage);
      await expectNoHorizontalScroll(guestPage);

      // The × still works
      await removeButton.click();
      await expect(hostItem.getByTitle(LONG_NAME)).toHaveCount(0);
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });

  test("E2E-10: Totals page truncates long names on a 320px screen", async ({
    browser,
  }) => {
    const LONG_ITEM_NAME = "Y".repeat(200);
    const hostContext = await browser.newContext({ viewport: PHONE });
    const guestContext = await browser.newContext({ viewport: PHONE });

    try {
      // Host with a normal long name creates the bill with two items
      const hostPage = await hostContext.newPage();
      await hostPage.goto("/");
      await hostPage.fill("input#name", NORMAL_LONG_NAME);
      await hostPage.click('button:has-text("Start Bill")');
      await expect(hostPage).toHaveURL(/\/bill\/([A-Z0-9]{6})/);
      const code = hostPage.url().match(/\/bill\/([A-Z0-9]{6})/)![1];

      for (const [name, price] of [
        ["Nachos", "12.00"],
        [LONG_ITEM_NAME, "8.00"],
      ]) {
        await hostPage.click('button:has-text("+ Add Item")');
        await hostPage.fill('input[placeholder="Item name"]', name);
        await hostPage.fill('input[inputmode="decimal"]', price);
        await hostPage.click('button:has-text("Save")');
        await expect(
          hostPage.locator(".rounded-lg").filter({ hasText: `$${price}` }),
        ).toBeVisible();
      }
      await hostPage
        .locator(".rounded-lg")
        .filter({ hasText: "Nachos" })
        .filter({ hasText: "$12.00" })
        .click();

      // Guest with a 100-character name joins and claims both items
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${code}`);
      await guestPage.fill("input#join-name", LONG_NAME);
      await guestPage.click('button:has-text("Join Bill")');
      for (const price of ["$12.00", "$8.00"]) {
        const item = guestPage
          .locator(".rounded-lg")
          .filter({ hasText: price })
          .filter({ hasText: /Tap to (split|claim)/ });
        await expect(item).toBeVisible();
        await item.click();
        await expect(item).toHaveCount(0);
      }

      // Guest's own card: long name truncated, "You", amount and chevron whole
      await guestPage.goto(`/bill/${code}/summary`);
      const guestName = guestPage.getByTitle(LONG_NAME);
      await expect(guestName).toBeVisible();
      expect(await isTruncated(guestName)).toBe(true);
      const guestCard = guestPage
        .getByRole("button")
        .filter({ has: guestPage.getByTitle(LONG_NAME) });
      await expect(guestCard.getByText("You", { exact: true })).toBeInViewport({
        ratio: 1,
      });
      await expect(
        guestCard.getByText("$14.00", { exact: true }),
      ).toBeInViewport({
        ratio: 1,
      });
      await expect(guestCard.locator("svg")).toBeInViewport({ ratio: 1 });
      await expectNoHorizontalScroll(guestPage);

      // Expanded breakdown: the long item name wraps within the screen
      await guestCard.click();
      const longItem = guestPage.getByText(LONG_ITEM_NAME);
      await expect(longItem).toBeVisible();
      const itemBox = (await longItem.boundingBox())!;
      expect(itemBox.x + itemBox.width).toBeLessThanOrEqual(PHONE.width);
      const longItemPrice = guestPage.getByText("$8.00");
      await longItemPrice.scrollIntoViewIfNeeded();
      await expect(longItemPrice).toBeInViewport({ ratio: 1 });
      await expectNoHorizontalScroll(guestPage);

      // Host's view: normal long name whole, "You" and "Host" visible
      await hostPage.goto(`/bill/${code}/summary`);
      const hostName = hostPage.getByTitle(NORMAL_LONG_NAME);
      await expect(hostName).toBeVisible();
      expect(await isTruncated(hostName)).toBe(false);
      const hostCard = hostPage
        .getByRole("button")
        .filter({ has: hostPage.getByTitle(NORMAL_LONG_NAME) });
      await expect(hostCard.getByText("You", { exact: true })).toBeInViewport({
        ratio: 1,
      });
      await expect(hostCard.getByText("Host", { exact: true })).toBeInViewport({
        ratio: 1,
      });
      await expect(hostCard.getByText("$6.00", { exact: true })).toBeInViewport(
        { ratio: 1 },
      );
      expect(await isTruncated(hostPage.getByTitle(LONG_NAME))).toBe(true);
      await expectNoHorizontalScroll(hostPage);
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });
});
