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

async function expectFitsPhone(page: Page) {
  const size = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(size.scrollWidth).toBe(PHONE.width);
  // With isMobile, an over-wide page also widens the layout viewport.
  expect(size.innerWidth).toBe(PHONE.width);
  await expect(page.getByRole("link", { name: "Tax & Tip" })).toBeInViewport({
    ratio: 1,
  });
}

test.describe("Tax & Tip layout on phones", () => {
  test("E2E-12: fee rows fit a 390px screen for host and guest", async ({
    browser,
  }) => {
    const hostContext = await phoneContext(browser);
    const guestContext = await phoneContext(browser);

    try {
      const hostPage = await hostContext.newPage();
      await hostPage.goto("/");
      await hostPage.fill("input#name", "Dana");
      await hostPage.click('button:has-text("Start Bill")');
      await expect(hostPage).toHaveURL(/\/bill\/([A-Z0-9]{6})/);
      const code = hostPage.url().match(/\/bill\/([A-Z0-9]{6})/)![1];

      // Host adds two fees: a normal one and one with a 100-character label
      await hostPage.getByRole("link", { name: "Tax & Tip" }).click();
      await expect(hostPage.locator("h3:has-text('Tip')")).toBeVisible();
      const feeAmounts = hostPage.locator(
        'input[inputmode="decimal"][placeholder="0.00"]',
      );
      for (const [label, amount] of [
        ["Sales tax", "7.74"],
        [LONG_FEE_LABEL, "1.50"],
      ]) {
        const count = await feeAmounts.count();
        await hostPage.getByRole("button", { name: "+ Add fee" }).click();
        await expect(feeAmounts).toHaveCount(count + 1);
        const labelInput = hostPage
          .locator('input[placeholder="Label"]')
          .last();
        await labelInput.fill(label);
        await labelInput.blur();
        const amountInput = feeAmounts.last();
        await amountInput.fill(amount);
        await amountInput.blur();
      }
      await expect(
        hostPage.getByText("Total taxes & fees:").locator(".."),
      ).toContainText("$9.24");

      // Every fee row's amount and remove button sit inside the screen
      for (const amount of await feeAmounts.all()) {
        await expect(amount).toBeInViewport({ ratio: 1 });
      }
      await expect(
        hostPage.getByRole("button", { name: "Remove Sales tax" }),
      ).toBeInViewport({ ratio: 1 });
      await expect(
        hostPage.getByRole("button", { name: `Remove ${LONG_FEE_LABEL}` }),
      ).toBeInViewport({ ratio: 1 });
      await expectFitsPhone(hostPage);

      // Guest's read-only view: the long label wraps, amounts stay on screen
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${code}`);
      await guestPage.fill("input#join-name", "Bob");
      await guestPage.click('button:has-text("Join Bill")');
      await guestPage.getByRole("link", { name: "Tax & Tip" }).click();
      const longLabel = guestPage.getByText(LONG_FEE_LABEL);
      await expect(longLabel).toBeVisible();
      const labelBox = (await longLabel.boundingBox())!;
      expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(PHONE.width);
      for (const amount of ["$7.74", "$1.50"]) {
        await expect(
          guestPage.getByText(amount, { exact: true }),
        ).toBeInViewport({ ratio: 1 });
      }
      await expectFitsPhone(guestPage);
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });
});
