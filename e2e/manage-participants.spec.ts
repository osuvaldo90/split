import { test, expect, type Browser, type Page } from "@playwright/test";

async function createBill(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/");
  await page.fill("input#name", "Host");
  await page.click('button:has-text("Start Bill")');
  await expect(page).toHaveURL(/\/bill\/([A-Z0-9]{6})/);
  const code = page.url().match(/\/bill\/([A-Z0-9]{6})/)![1];
  await expect(page.locator("text=Who's Here")).toBeVisible();
  return { context, page, code };
}

function chip(page: Page, name: string) {
  return page.getByTestId("participant-chip").filter({ hasText: name });
}

test.describe("Host manages participants", () => {
  test("host adds a person, a guest with that name takes them over", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      // Host adds Alice by name; she shows as not joined yet
      await host.page.click('button:has-text("+ Add person")');
      await host.page.fill('input[aria-label="Person\'s name"]', "Alice");
      await host.page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(chip(host.page, "Alice")).toContainText("not joined yet");
      await expect(host.page.locator("text=Who's Here (2)")).toBeVisible();

      // Adding the same name again is rejected
      await host.page.fill('input[aria-label="Person\'s name"]', "alice");
      await host.page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(host.page.locator("text=already taken")).toBeVisible();
      await host.page.click('button:has-text("Done")');

      // A guest joins as "alice" and silently becomes Alice
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      await guestPage.fill("input#join-name", "alice");
      await guestPage.click('button:has-text("Join Bill")');
      await expect(guestPage.locator("text=Who's Here (2)")).toBeVisible();

      // Host sees Alice as joined (label gone), still 2 people
      await expect(chip(host.page, "Alice")).not.toContainText(
        "not joined yet",
      );
      await expect(host.page.locator("text=Who's Here (2)")).toBeVisible();
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("host removes a guest, who is sent home with a message", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      // Host adds an item
      await host.page.click('button:has-text("+ Add Item")');
      await host.page.fill('input[placeholder="Item name"]', "Pizza");
      await host.page.fill('input[inputmode="decimal"]', "15.00");
      await host.page.click('button:has-text("Save")');
      await expect(host.page.locator("text=Pizza")).toBeVisible();

      // Guest joins and claims it
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      await guestPage.fill("input#join-name", "Bob");
      await guestPage.click('button:has-text("Join Bill")');
      const pizza = guestPage
        .locator(".rounded-lg")
        .filter({ hasText: "Pizza" })
        .filter({ hasText: "Tap to claim" });
      await pizza.click();
      await expect(
        host.page
          .locator(".rounded-lg")
          .filter({ hasText: "Pizza" })
          .getByTestId("claimer-chips"),
      ).toContainText("Bob");

      // The host has no remove button on their own chip
      await expect(
        host.page.getByRole("button", { name: "Remove Host from bill" }),
      ).toHaveCount(0);

      // Host removes Bob, cancelling once first
      await host.page
        .getByRole("button", { name: "Remove Bob from bill" })
        .click();
      await expect(
        host.page.locator("text=Remove Bob from this bill?"),
      ).toBeVisible();
      await host.page.getByRole("button", { name: "Cancel" }).click();
      await expect(chip(host.page, "Bob")).toBeVisible();

      await host.page
        .getByRole("button", { name: "Remove Bob from bill" })
        .click();
      await host.page
        .getByRole("button", { name: "Remove", exact: true })
        .click();

      // Bob is gone and the item is unclaimed again
      await expect(chip(host.page, "Bob")).toHaveCount(0);
      await expect(host.page.locator("text=Who's Here (1)")).toBeVisible();
      await expect(
        host.page.locator(".rounded-lg").filter({ hasText: "Pizza" }),
      ).toContainText("Tap to claim");

      // Bob lands on the home page with a message, and the bill is out of
      // his recent bills
      await expect(guestPage).toHaveURL("/");
      await expect(guestPage.getByRole("status")).toContainText(
        `The host removed you from bill ${host.code}`,
      );
      await expect(guestPage.locator("text=Recent Bills")).toHaveCount(0);

      // Opening the bill again asks him to join
      await guestPage.goto(`/bill/${host.code}`);
      await expect(guestPage.locator("text=Join this bill")).toBeVisible();
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("host claims items for a person who hasn't joined yet", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      // Host adds two items and Alice
      for (const [name, price] of [
        ["Pizza", "15.00"],
        ["Salad", "9.00"],
      ]) {
        await host.page.click('button:has-text("+ Add Item")');
        await host.page.fill('input[placeholder="Item name"]', name);
        await host.page.fill('input[inputmode="decimal"]', price);
        await host.page.click('button:has-text("Save")');
        await expect(host.page.locator(`text=${name}`)).toBeVisible();
      }
      await host.page.click('button:has-text("+ Add person")');
      await host.page.fill('input[aria-label="Person\'s name"]', "Alice");
      await host.page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(chip(host.page, "Alice")).toBeVisible();
      await host.page.getByRole("button", { name: "Done" }).click();

      // Host selects Alice: Claim-for mode starts
      const aliceToggle = chip(host.page, "Alice").locator(
        "button[aria-pressed]",
      );
      await aliceToggle.click();
      await expect(aliceToggle).toHaveAttribute("aria-pressed", "true");
      const banner = host.page
        .getByRole("status")
        .filter({ hasText: "Claiming for Alice" });
      await expect(banner).toBeVisible();

      // Tapping Pizza claims it for Alice, not the host
      const pizza = host.page
        .locator(".rounded-lg")
        .filter({ hasText: "Pizza" });
      await expect(pizza).toContainText("Tap to claim for Alice");
      await pizza.click();
      await expect(pizza.getByTestId("claimer-chips")).toHaveText("Alice");

      // Tapping Salad twice claims then unclaims it for Alice
      const salad = host.page
        .locator(".rounded-lg")
        .filter({ hasText: "Salad" });
      await salad.click();
      await expect(salad.getByTestId("claimer-chips")).toHaveText("Alice");
      await salad.click();
      await expect(salad.getByTestId("claimer-chips")).toHaveCount(0);

      // Done ends the mode; taps claim for the host again
      await banner.getByRole("button", { name: "Done" }).click();
      await expect(banner).toHaveCount(0);
      await expect(aliceToggle).toHaveAttribute("aria-pressed", "false");
      await expect(salad).toContainText("Tap to claim");
      await expect(salad).not.toContainText("for Alice");

      // Re-entering and tapping the chip again also ends it
      await aliceToggle.click();
      await expect(banner).toBeVisible();
      await aliceToggle.click();
      await expect(banner).toHaveCount(0);

      // Alice joins: the Pizza is already hers
      await aliceToggle.click();
      await expect(banner).toBeVisible();
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      await guestPage.fill("input#join-name", "Alice");
      await guestPage.click('button:has-text("Join Bill")');
      const guestPizza = guestPage
        .locator(".rounded-lg")
        .filter({ hasText: "Pizza" });
      await expect(guestPizza.getByTestId("claimer-chips")).toHaveText("Alice");
      await expect(guestPizza).toHaveClass(/bg-blue-50/);

      // Her taking over the spot ends the host's Claim-for mode
      await expect(banner).toHaveCount(0);
      await expect(
        chip(host.page, "Alice").locator("button[aria-pressed]"),
      ).toHaveCount(0);
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("Claim-for banner stays pinned below the header on a phone", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 667 },
    });
    const page = await context.newPage();

    try {
      await page.goto("/");
      await page.fill("input#name", "Host");
      await page.click('button:has-text("Start Bill")');
      await expect(page.locator("text=Who's Here")).toBeVisible();

      // A list long enough to scroll
      for (let i = 1; i <= 12; i++) {
        await page.click('button:has-text("+ Add Item")');
        await page.fill('input[placeholder="Item name"]', `Dish ${i}`);
        await page.fill('input[inputmode="decimal"]', "5.00");
        await page.click('button:has-text("Save")');
        await expect(
          page.getByText(`Dish ${i}`, { exact: true }),
        ).toBeVisible();
      }

      await page.click('button:has-text("+ Add person")');
      await page.fill('input[aria-label="Person\'s name"]', "Alice");
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(chip(page, "Alice")).toBeVisible();
      await page.getByRole("button", { name: "Done" }).click();
      await chip(page, "Alice").locator("button[aria-pressed]").click();

      const banner = page.getByTestId("claim-for-banner");
      await expect(banner).toBeVisible();

      // Scroll to the bottom of the list
      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(300);

      // The banner is still on screen, right below the sticky header
      await expect(banner).toBeInViewport();
      const header = page.locator(".sticky.top-0").first();
      const headerBox = (await header.boundingBox())!;
      const bannerBox = (await banner.boundingBox())!;
      expect(bannerBox.y).toBeGreaterThanOrEqual(
        headerBox.y + headerBox.height - 1,
      );
      expect(bannerBox.y).toBeLessThan(headerBox.y + headerBox.height + 8);

      // The last item can still be claimed for Alice from down here
      const last = page.locator(".rounded-lg").filter({ hasText: "Dish 12" });
      await last.click();
      await expect(last.getByTestId("claimer-chips")).toHaveText("Alice");

      // And Done is still tappable
      await banner.getByRole("button", { name: "Done" }).click();
      await expect(banner).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});
