import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Browser, type Page } from "@playwright/test";
import { peopleButton } from "./items-top";

// The scan of this fixture is mocked, see convex/e2eReceipt.ts
const RECEIPT_FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "receipt.png",
);
const MERCHANT = "E2E Test Bistro";

test.describe("Restaurant name in Recent Bills", () => {
  async function createBill(page: Page): Promise<string> {
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);
    return page.url().match(/\/bill\/([A-Z0-9]{6})/)![1];
  }

  async function scanReceipt(page: Page) {
    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose Image" }).click();
    await (await fileChooserPromise).setFiles(RECEIPT_FIXTURE);
    await expect(page.getByText(MERCHANT)).toBeVisible();
  }

  async function openAsGuest(browser: Browser, url: string): Promise<Page> {
    const context = await browser.newContext();
    const guest = await context.newPage();
    await guest.goto(url);
    return guest;
  }

  // Shown who is on the bill: folded into the row once it has items
  async function joinFromLink(guest: Page, { hasItems = false } = {}) {
    await guest.fill("input#join-name", "Bob");
    await guest.click('button:has-text("Join Bill")');
    if (hasItems) await expect(peopleButton(guest)).toContainText("2 people");
    else await expect(guest.getByText("Who's Here")).toBeVisible();
  }

  function savedHistory(
    page: Page,
  ): Promise<Array<{ code: string; merchant?: string }>> {
    return page.evaluate(() =>
      JSON.parse(localStorage.getItem("split_bill_history") ?? "[]"),
    );
  }

  // Checked while the bill is still open, because the home page also looks up
  // missing names and would hide a name that wasn't saved here
  async function expectSavedName(page: Page, code: string) {
    await expect
      .poll(() => savedHistory(page))
      .toEqual([expect.objectContaining({ code, merchant: MERCHANT })]);
  }

  async function expectNameAtHome(page: Page, code: string) {
    await page.getByRole("link", { name: "Back to home" }).click();
    await expect(page.locator(`a[href="/bill/${code}/items"]`)).toContainText(
      MERCHANT,
    );
  }

  test("E2E-19: guest on the bill when the host scans sees the name at home", async ({
    page,
    browser,
  }) => {
    const code = await createBill(page);
    const guest = await openAsGuest(browser, `/bill/${code}`);
    await joinFromLink(guest);
    // Not on the Items tab, where the receipt lands
    await guest.getByRole("link", { name: "Totals" }).click();
    await expect(guest).toHaveURL(/\/summary$/);
    const [before] = await savedHistory(guest);

    await scanReceipt(page);

    await expectSavedName(guest, code);
    // Only the name was added
    expect(await savedHistory(guest)).toEqual([
      { ...before, merchant: MERCHANT },
    ]);
    await expectNameAtHome(guest, code);

    // The host sees it too
    await expectSavedName(page, code);
    await expectNameAtHome(page, code);
    await guest.context().close();
  });

  test("E2E-20: guest who joins from the link after the scan sees the name at home", async ({
    page,
    browser,
  }) => {
    const code = await createBill(page);
    await scanReceipt(page);

    const guest = await openAsGuest(browser, `/bill/${code}`);
    await expect(guest.getByText("Join this bill")).toBeVisible();
    // Only looking at the join screen saves nothing
    expect(await savedHistory(guest)).toEqual([]);

    await joinFromLink(guest, { hasItems: true });
    await expectSavedName(guest, code);
    await expectNameAtHome(guest, code);
    await guest.context().close();
  });

  test("E2E-21: guest who joins with the code after the scan sees the name at home", async ({
    page,
    browser,
  }) => {
    const code = await createBill(page);
    await scanReceipt(page);

    const guest = await openAsGuest(browser, "/");
    await guest.fill("input#code", code);
    await expect(guest.getByText("Bill found!")).toBeVisible();
    await guest.fill("input#name", "Bob");
    await guest.click('button:has-text("Join Bill")');
    await expect(peopleButton(guest)).toContainText("2 people");

    await expectSavedName(guest, code);
    await expectNameAtHome(guest, code);
    await guest.context().close();
  });

  test("E2E-22: guest who left before the scan sees the name on opening the home page", async ({
    page,
    browser,
  }) => {
    const code = await createBill(page);
    const guest = await openAsGuest(browser, `/bill/${code}`);
    await joinFromLink(guest);
    await guest.getByRole("link", { name: "Back to home" }).click();
    const entry = guest.locator(`a[href="/bill/${code}/items"]`);
    await expect(entry).toContainText(`Bill ${code}`);

    // Away from the app during the scan. Also add a bill that doesn't exist
    // (codes never contain 0), which must keep showing its code.
    await guest.evaluate(() => {
      const key = "split_bill_history";
      const bills = JSON.parse(localStorage.getItem(key)!);
      bills.push({ ...bills[0], code: "000000", createdAt: 0 });
      localStorage.setItem(key, JSON.stringify(bills));
    });
    await guest.goto("about:blank");
    await scanReceipt(page);

    await guest.goto("/");
    await expect(entry).toContainText(MERCHANT);
    await expect(guest.locator('a[href="/bill/000000/items"]')).toContainText(
      "Bill 000000",
    );
    const saved = await savedHistory(guest);
    expect(saved.map((b) => [b.code, b.merchant])).toEqual([
      [code, MERCHANT],
      ["000000", undefined],
    ]);
    await guest.context().close();
  });

  test("E2E-23: opening a bill updates an outdated saved name", async ({
    page,
    browser,
  }) => {
    const code = await createBill(page);
    const guest = await openAsGuest(browser, `/bill/${code}`);
    await joinFromLink(guest);
    await guest.evaluate(() => {
      const key = "split_bill_history";
      const bills = JSON.parse(localStorage.getItem(key)!);
      bills[0].merchant = "Old Name";
      localStorage.setItem(key, JSON.stringify(bills));
    });

    // A bill without a name doesn't erase the saved one
    await guest.reload();
    await expect(guest.getByText("Who's Here")).toBeVisible();
    await guest.getByRole("link", { name: "Back to home" }).click();
    const entry = guest.locator(`a[href="/bill/${code}/items"]`);
    await expect(entry).toContainText("Old Name");

    await scanReceipt(page);
    await entry.click();
    await expectSavedName(guest, code);
    await expectNameAtHome(guest, code);
    await guest.context().close();
  });
});
