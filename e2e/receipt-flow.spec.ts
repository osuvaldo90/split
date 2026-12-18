import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";

// The receipt scan is mocked: on a local Convex backend, uploading this exact
// fixture returns canned items instead of calling the Anthropic API (see
// convex/e2eReceipt.ts). The upload itself goes to the real local backend.
const RECEIPT_FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "receipt.png",
);

test.describe("Receipt Flow", () => {
  test("E2E-11: host uploads a receipt and its items, merchant and fees are added", async ({
    page,
  }) => {
    // Create a bill
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);

    // Upload the receipt through the gallery picker
    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose Image" }).click();
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles(RECEIPT_FIXTURE);

    // Parsed items appear in the list, with prices converted correctly
    const items = [
      { name: "Margherita Pizza", price: "$18.50" },
      { name: "Caesar Salad", price: "$12.00" },
      { name: "Lemonade", price: "$4.25" },
    ];
    for (const { name, price } of items) {
      const row = page.locator(".rounded-lg").filter({ hasText: name });
      await expect(row).toBeVisible();
      await expect(row).toContainText(price);
    }
    await expect(
      page.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();

    // Items total matches the receipt subtotal
    await expect(page.getByText("Items Total").locator("..")).toContainText(
      "$34.75",
    );

    // Merchant name from the receipt is shown
    await expect(page.getByText("E2E Test Bistro")).toBeVisible();

    // The uploaded image can be viewed again
    await expect(
      page.getByRole("button", { name: "View original receipt" }),
    ).toBeVisible();

    // The receipt's tax was added as a fee
    await page.getByRole("link", { name: "Tax & Tip" }).click();
    await expect(page.locator('input[value="Sales Tax"]')).toBeVisible();
    await expect(page.locator('input[value="2.75"]')).toBeVisible();
  });
});
