import { test, expect, type Page } from "@playwright/test";

/** A card on the Tax & Tip tab, found by its heading. */
function section(page: Page, title: string) {
  return page
    .locator(".rounded-lg")
    .filter({ has: page.getByRole("heading", { name: title, exact: true }) });
}

test.describe("Host Flow", () => {
  test("E2E-01: can create bill and enter display name", async ({ page }) => {
    // 1. Navigate to home
    await page.goto("/");

    // 2. Enter name in "Your name" input
    await page.fill("input#name", "Alice");

    // 3. Click "Start Bill" button (no code entered = create mode)
    await page.click('button:has-text("Start Bill")');

    // 4. Wait for navigation to /bill/:code
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}/);

    // 5. Verify session code is displayed in header
    await expect(page.locator("text=/[A-Z0-9]{6}/")).toBeVisible();
  });

  test("E2E-02: can add items with name and price", async ({ page }) => {
    // 1. Create a bill first (reuse pattern from E2E-01)
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}/);

    // 2. Click "+ Add Item" button
    await page.click('button:has-text("+ Add Item")');

    // 3. Fill item name in the draft item form
    await page.fill('input[placeholder="Item name"]', "Burger");

    // 4. Fill price (input with inputmode="decimal")
    await page.fill('input[inputmode="decimal"]', "12.99");

    // 5. Click Save
    await page.click('button:has-text("Save")');

    // 6. Verify item appears in list
    await expect(page.locator("text=Burger")).toBeVisible();
    // Use .first() since price appears in multiple places (item row and total)
    await expect(page.locator("text=$12.99").first()).toBeVisible();
  });

  test("E2E-03: can set tip settings", async ({ page }) => {
    // Create bill and add an item first
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}/);

    // Add an item so we have a subtotal
    await page.click('button:has-text("+ Add Item")');
    await page.fill('input[placeholder="Item name"]', "Fries");
    await page.fill('input[inputmode="decimal"]', "5.00");
    await page.click('button:has-text("Save")');

    // Wait for item to appear in list
    await expect(page.locator("text=Fries")).toBeVisible();

    // Navigate to Tax & Tip tab
    await page.getByRole("link", { name: "Tax & Tip" }).click();

    // Wait for tab content to load - look for the Tip section header
    await expect(page.locator("h3:has-text('Tip')")).toBeVisible();

    // A new bill's tip is a percentage that nobody has set
    const tipInput = page.getByRole("textbox", { name: "Tip in percent" });
    await expect(tipInput).toHaveValue("");
    await expect(page.getByText("Tip total:")).toHaveCount(0);
    await tipInput.fill("20");
    await tipInput.blur();

    // Verify tip is applied - look for the tip total display
    // With 5.00 subtotal and 20% tip, tip should be $1.00
    const tipTotalRow = page.getByText("Tip total:").locator("..");
    await expect(tipTotalRow).toContainText("$1.00");
  });

  test("E2E-04: can view summary with totals", async ({ page }) => {
    // Create bill, add item, claim it
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}/);

    // Add an item
    await page.click('button:has-text("+ Add Item")');
    await page.fill('input[placeholder="Item name"]', "Salad");
    await page.fill('input[inputmode="decimal"]', "10.00");
    await page.click('button:has-text("Save")');

    // Wait for item to appear
    await expect(page.locator("text=Salad")).toBeVisible();

    // Claim the item by clicking on it (ClaimableItem component)
    await page.locator("text=Salad").click();

    // Wait for the claim to be saved (Alice's name appears in a pill on the item)
    await expect(
      page
        .locator(".rounded-lg")
        .filter({ hasText: "Salad" })
        .locator("text=Alice"),
    ).toBeVisible();

    // Navigate to the Totals tab
    await page.getByRole("link", { name: "Totals" }).click();
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/summary/);

    // Alice's own share: the claimed item, twice (the total and "Your items")
    const share = page.getByRole("region", { name: "Your share so far" });
    await expect(share.getByText("$10.00", { exact: true })).toHaveCount(2);
    await expect(
      share.getByText("Your items", { exact: true }).locator(".."),
    ).toContainText("$10.00");
    // Nobody else is on the bill
    await expect(page.getByText("Everyone else")).toHaveCount(0);
  });

  test("E2E-12: can add a discount and see it in the summary", async ({
    page,
  }) => {
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}/);

    // Add an item and claim it
    await page.click('button:has-text("+ Add Item")');
    await page.fill('input[placeholder="Item name"]', "Steak");
    await page.fill('input[inputmode="decimal"]', "50.00");
    await page.click('button:has-text("Save")');
    await page.locator("text=Steak").click();
    await expect(
      page
        .locator(".rounded-lg")
        .filter({ hasText: "Steak" })
        .locator("text=Alice"),
    ).toBeVisible();

    // Add a $20 discount, typed as a positive amount
    await page.getByRole("link", { name: "Tax & Tip" }).click();
    const fees = section(page, "Taxes & Fees");
    const discounts = section(page, "Discounts");
    await expect(fees.getByRole("button", { name: "+ Add fee" })).toBeVisible();
    await discounts.getByRole("button", { name: "+ Add discount" }).click();
    await expect(discounts.getByPlaceholder("Label")).toBeFocused();
    const amount = discounts.getByRole("textbox", { name: "Discount amount" });
    await amount.fill("20");
    await amount.blur();
    await expect(amount).toHaveValue("20.00");
    await expect(discounts.getByText("-$", { exact: true })).toBeVisible();
    await expect(fees.getByRole("textbox")).toHaveCount(0);

    // The total only shows once the section has a second row
    const total = page.getByText("Total discounts:").locator("..");
    await expect(total).toHaveCount(0);
    await discounts.getByRole("button", { name: "+ Add discount" }).click();
    await expect(total).toContainText("-$20.00");
    await expect(page.getByText("Total taxes & fees:")).toHaveCount(0);
    await discounts
      .getByRole("button", { name: "Remove Discount" })
      .last()
      .click();
    await expect(total).toHaveCount(0);
    await expect(amount).toHaveValue("20.00");

    // Summary shows the discount as its own entry and in the total
    await page.getByRole("link", { name: "Totals" }).click();
    const share = page.getByRole("region", { name: "Your share so far" });
    const row = (label: string) =>
      share.getByText(label, { exact: true }).locator("..");
    await expect(row("Your items")).toContainText("$50.00");
    await expect(row("Discount")).toContainText("-$20.00");
    await expect(row("Taxes & Fees")).toContainText("None added");
    await expect(share.getByText("$30.00", { exact: true })).toBeVisible();
    await expect(
      page.locator(".rounded-lg").filter({ hasText: "Whole bill" }),
    ).toContainText("$30.00");
  });

  test("E2E-13: guest sees the Discounts section only when there is a discount", async ({
    page,
    browser,
  }) => {
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}/);
    const code = page.url().match(/\/bill\/([A-Z0-9]{6})/)![1];
    await page.getByRole("link", { name: "Tax & Tip" }).click();

    const guestContext = await browser.newContext();
    try {
      const guest = await guestContext.newPage();
      await guest.goto("/");
      await guest.fill("input#code", code);
      await expect(guest.getByText("Bill found!")).toBeVisible();
      await guest.fill("input#name", "Bob");
      await guest.click('button:has-text("Join Bill")');
      await guest.getByRole("link", { name: "Tax & Tip" }).click();

      // The host always has the section, the guest doesn't without a discount
      await expect(section(page, "Discounts")).toBeVisible();
      await expect(guest.getByText("No taxes or fees added")).toBeVisible();
      const guestDiscounts = section(guest, "Discounts");
      await expect(guestDiscounts).toHaveCount(0);

      await page.getByRole("button", { name: "+ Add discount" }).click();
      const amount = page.getByRole("textbox", { name: "Discount amount" });
      await amount.fill("20");
      await amount.blur();

      // The guest sees it read-only, and there are still no fees
      await expect(guestDiscounts).toContainText("(set by host)");
      await expect(guestDiscounts).toContainText("-$20.00");
      await expect(guestDiscounts.getByRole("textbox")).toHaveCount(0);
      await expect(guestDiscounts.getByRole("button")).toHaveCount(0);
      await expect(guest.getByText("No taxes or fees added")).toBeVisible();
    } finally {
      await guestContext.close();
    }
  });
});
