import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "@playwright/test";
import { openReceipt, receiptButton } from "./items-top";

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
    await openReceipt(page);
    await expect(
      page.getByRole("button", { name: "View original receipt" }),
    ).toBeVisible();

    // The receipt's tax was added as a fee
    await page.getByRole("link", { name: "Tax & Tip" }).click();
    await expect(page.locator('input[value="Sales Tax"]')).toBeVisible();
    await expect(page.locator('input[value="2.75"]')).toBeVisible();
  });

  test("E2E-16: host who used the bill's scans for today can still add items by hand", async ({
    page,
  }) => {
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);

    async function uploadReceipt({ rescan }: { rescan: boolean }) {
      const fileChooserPromise = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Choose Image" }).click();
      if (rescan) {
        await expect(page.getByTestId("replace-question")).toContainText(
          "Replace all 3 items with the new receipt?",
        );
        await page.getByRole("button", { name: "Replace" }).click();
      }
      await (await fileChooserPromise).setFiles(RECEIPT_FIXTURE);
    }

    // Use the bill's 10 scans; each one replaces the 3 items
    const notice = page.getByTestId("scan-limit-notice");
    for (let i = 0; i < 10; i++) {
      await uploadReceipt({ rescan: i > 0 });
      // The receipt folds once the upload and scan are done. Opening it brings
      // the button back.
      await openReceipt(page);
      await expect(
        page.getByRole("button", { name: "Choose Image" }),
      ).toBeVisible();
      await expect(notice).toBeHidden();
    }

    // The next one shows a friendly notice, not an error
    await uploadReceipt({ rescan: true });
    await expect(notice).toContainText(
      "This bill has used its scans for today",
    );
    await expect(notice).toContainText("You can still add your items by hand");
    await expect(
      page.locator(".text-red-700, .text-red-600, .text-red-500"),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Try Again" })).toBeHidden();

    // Items can be typed in while the notice is up
    await page.click('button:has-text("+ Add Item")');
    await page.fill('input[placeholder="Item name"]', "Garlic Bread");
    await page.fill('input[inputmode="decimal"]', "6.50");
    await page.click('button:has-text("Save")');
    await expect(
      page.getByRole("heading", { name: "Items (4)" }),
    ).toBeVisible();
    await expect(page.getByText("Garlic Bread")).toBeVisible();

    // Dismissing the notice brings the capture buttons back
    await notice.getByRole("button", { name: "Got it" }).click();
    await expect(notice).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Choose Image" }),
    ).toBeVisible();
  });

  test("E2E-17: guest sees who can scan and can view the host's receipt", async ({
    page,
    browser,
  }) => {
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);
    // The guest's note never shows for the host
    await expect(
      page.getByRole("button", { name: "Choose Image" }),
    ).toBeVisible();
    await expect(page.getByText("The host can scan the receipt")).toBeHidden();

    const guestContext = await browser.newContext();
    const guest = await guestContext.newPage();
    await guest.goto(page.url());
    await guest.getByPlaceholder("Enter your name").fill("Bob");
    await guest.getByRole("button", { name: /join/i }).click();
    await expect(
      guest.getByText("The host can scan the receipt"),
    ).toBeVisible();
    await expect(
      guest.getByRole("button", { name: "Choose Image" }),
    ).toBeHidden();
    await expect(
      guest.getByRole("button", { name: "+ Add Item" }),
    ).toBeEnabled();

    // Once the host uploads a receipt, the guest can view it
    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose Image" }).click();
    await (await fileChooserPromise).setFiles(RECEIPT_FIXTURE);
    await expect(
      guest.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expect(receiptButton(guest)).toContainText("View photo");
    await receiptButton(guest).click();
    await expect(guest.getByRole("img", { name: "Receipt" })).toBeVisible();
    await guestContext.close();
  });
});
