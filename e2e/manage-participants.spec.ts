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
});
