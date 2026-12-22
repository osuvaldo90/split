import { test, expect } from "@playwright/test";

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

    // The tip input is a percent input (adjacent to % sign) when in percent_subtotal mode.
    // It is the only decimal input with placeholder "0" (fee amounts and the
    // manual tip use "0.00").
    const tipInput = page.locator(
      'input[inputmode="decimal"][placeholder="0"]',
    );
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

    // Verify Alice's participant card shows with name and total
    const aliceCard = page
      .locator(".rounded-lg.border-2")
      .filter({ hasText: "Alice" });
    await expect(aliceCard).toBeVisible();
    // The total should include the claimed item ($10.00)
    // Use .first() since the value appears in multiple places (main total and breakdown)
    await expect(aliceCard.locator("text=$10.00").first()).toBeVisible();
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
    await page.getByRole("button", { name: "+ Add discount" }).click();
    const amount = page.getByRole("textbox", { name: "Discount amount" });
    await amount.fill("20");
    await amount.blur();
    await expect(amount).toHaveValue("20.00");
    await expect(
      page.getByText("Total discounts:").locator(".."),
    ).toContainText("-$20.00");

    // Summary shows the discount as its own entry and in the total
    await page.getByRole("link", { name: "Totals" }).click();
    const aliceCard = page
      .locator(".rounded-lg.border-2")
      .filter({ hasText: "Alice" });
    await expect(aliceCard).toContainText("Discount -$20.00");
    await expect(aliceCard).toContainText("Taxes & Fees $0.00");
    await expect(aliceCard.getByText("$30.00", { exact: true })).toBeVisible();
    await expect(page.getByText("Group Total").locator("..")).toContainText(
      "$30.00",
    );
  });
});
