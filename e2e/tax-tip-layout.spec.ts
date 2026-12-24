import { test, expect, type Browser, type Page } from "@playwright/test";

// The Tax & Tip tab must fit a phone screen. If it is wider than the
// viewport, mobile browsers zoom out and the bottom tab bar drops off screen.
const PHONE = { width: 390, height: 844 };
const LONG_FEE_LABEL = "Z".repeat(100);

function phoneContext(browser: Browser) {
  return browser.newContext({
    viewport: PHONE,
    isMobile: true,
    hasTouch: true,
  });
}

/** A card on the Tax & Tip tab, found by its heading. */
function section(page: Page, title: string) {
  return page
    .locator(".rounded-lg")
    .filter({ has: page.getByRole("heading", { name: title, exact: true }) });
}

async function expectFitsPhone(page: Page) {
  const size = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(size.scrollWidth).toBe(PHONE.width);
  // With isMobile, an over-wide page also widens the layout viewport.
  expect(size.innerWidth).toBe(PHONE.width);
  await expect(page.getByRole("navigation")).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("link", { name: "Tax & Tip" })).toBeInViewport({
    ratio: 1,
  });
}

test.describe("Tax & Tip layout on phones", () => {
  test("E2E-15: fee and discount rows fit a 390px screen for host and guest", async ({
    browser,
  }) => {
    const hostContext = await phoneContext(browser);
    const guestContext = await phoneContext(browser);

    try {
      const host = await hostContext.newPage();
      await host.goto("/");
      await host.fill("input#name", "Dana");
      await host.click('button:has-text("Start Bill")');
      await expect(host).toHaveURL(/\/bill\/([A-Z0-9]{6})/);
      const code = host.url().match(/\/bill\/([A-Z0-9]{6})/)![1];

      // Host adds a normal fee, a fee with a 100-character label and a
      // discount with the same long label
      await host.getByRole("link", { name: "Tax & Tip" }).click();
      const rows: [string, string, string][] = [
        ["Taxes & Fees", "Sales tax", "7.74"],
        ["Taxes & Fees", LONG_FEE_LABEL, "1.50"],
        ["Discounts", LONG_FEE_LABEL, "2.25"],
      ];
      for (const [title, label, amount] of rows) {
        const card = section(host, title);
        const kind = title === "Discounts" ? "discount" : "fee";
        const before = await card.getByPlaceholder("Label").count();
        await card.getByRole("button", { name: `+ Add ${kind}` }).click();
        const labelInput = card.getByPlaceholder("Label").nth(before);
        await expect(labelInput).toBeFocused();
        await labelInput.fill(label);
        await labelInput.blur();
        const amountInput = card.getByRole("textbox", {
          name: `${label} amount`,
        });
        await amountInput.fill(amount);
        await amountInput.blur();
        await expect(amountInput).toHaveValue(amount);
      }
      await expect(
        host.getByText("Total taxes & fees:").locator(".."),
      ).toContainText("$9.24");

      // Every row's amount and remove button sit fully inside the screen
      const amounts = host.locator(
        'input[inputmode="decimal"][placeholder="0.00"]',
      );
      await expect(amounts).toHaveCount(3);
      for (const amount of await amounts.all()) {
        await expect(amount).toBeInViewport({ ratio: 1 });
      }
      const removeButtons = host.getByRole("button", { name: /^Remove / });
      await expect(removeButtons).toHaveCount(3);
      for (const button of await removeButtons.all()) {
        await expect(button).toBeInViewport({ ratio: 1 });
      }
      await expectFitsPhone(host);

      // Guest's read-only view: long labels wrap, amounts stay on screen
      const guest = await guestContext.newPage();
      await guest.goto(`/bill/${code}`);
      await guest.fill("input#join-name", "Bob");
      await guest.click('button:has-text("Join Bill")');
      await guest.getByRole("link", { name: "Tax & Tip" }).click();
      for (const title of ["Taxes & Fees", "Discounts"]) {
        const longLabel = section(guest, title).getByText(LONG_FEE_LABEL);
        await expect(longLabel).toBeVisible();
        const box = (await longLabel.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
      }
      for (const amount of ["$7.74", "$1.50", "-$2.25"]) {
        await expect(guest.getByText(amount, { exact: true })).toBeInViewport({
          ratio: 1,
        });
      }
      await expectFitsPhone(guest);
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });
});
