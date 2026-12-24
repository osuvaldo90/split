import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, type Page } from "@playwright/test";

// The receipt scan is mocked: on a local Convex backend, uploading this exact
// fixture returns canned items instead of calling the Anthropic API (see
// convex/e2eReceipt.ts). The upload itself goes to the real local backend.
const RECEIPT_FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "receipt.png",
);

// Each photo gets a Cloudflare Turnstile check before upload. The app and the
// local backend use Cloudflare's always-pass test keys, so these tests need
// challenges.cloudflare.com but no real keys.
const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/**";

/**
 * Replaces the check with a stand-in whose render() runs `body`, with the
 * app's callbacks in `options`.
 */
async function stubTurnstile(page: Page, body: string) {
  await page.route(TURNSTILE_SCRIPT, (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.turnstile = {
        render(container, options) { ${body}; return "widget"; },
        remove() {},
      };`,
    }),
  );
}

// Asking Cloudflare takes a moment, so allow more than the default 5 seconds
const AFTER_CHECK = { timeout: 15_000 };

async function startBill(page: Page) {
  await page.goto("/");
  await page.fill("input#name", "Alice");
  await page.click('button:has-text("Start Bill")');
  await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);
}

async function choosePhoto(page: Page) {
  const fileChooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose Image" }).click();
  await (await fileChooserPromise).setFiles(RECEIPT_FIXTURE);
}

/** Counts photo uploads the page starts from now on. */
function countUploads(page: Page) {
  const uploads = { count: 0 };
  page.on("request", (request) => {
    if (request.url().includes("/api/storage/upload")) uploads.count++;
  });
  return uploads;
}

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
      await expect(row).toBeVisible(AFTER_CHECK);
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

  test("E2E-16: host who used the bill's scans for today can still add items by hand", async ({
    page,
  }) => {
    test.setTimeout(90_000); // 11 photos, each with its own check
    await page.goto("/");
    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);

    async function uploadReceipt() {
      const fileChooserPromise = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Choose Image" }).click();
      await (await fileChooserPromise).setFiles(RECEIPT_FIXTURE);
    }

    // Use the bill's 10 scans; each one replaces the 3 items
    const notice = page.getByTestId("scan-limit-notice");
    for (let i = 0; i < 10; i++) {
      await uploadReceipt();
      // The button is back once the upload and scan are done
      await expect(
        page.getByRole("button", { name: "Choose Image" }),
      ).toBeVisible(AFTER_CHECK);
      await expect(notice).toBeHidden();
    }

    // The next one shows a friendly notice, not an error
    await uploadReceipt();
    await expect(notice).toContainText(
      "This bill has used its scans for today",
      AFTER_CHECK,
    );
    await expect(notice).toContainText("You can still add your items by hand");
    await expect(page.locator(".text-red-600, .text-red-500")).toHaveCount(0);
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
    // The check loads only where the photo buttons are
    const checkScript = 'script[src*="challenges.cloudflare.com"]';
    await expect(page.locator(checkScript)).toHaveCount(1);
    await expect(guest.locator(checkScript)).toHaveCount(0);
    await expect(
      guest.getByRole("button", { name: "+ Add Item" }),
    ).toBeEnabled();

    // Once the host uploads a receipt, the guest can view it
    const fileChooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose Image" }).click();
    await (await fileChooserPromise).setFiles(RECEIPT_FIXTURE);
    await guest.getByRole("button", { name: "View original receipt" }).click();
    await expect(guest.getByRole("img", { name: "Receipt" })).toBeVisible();
    await guestContext.close();
  });

  test("E2E-19: host sees a message when the photo check can't load, can add items by hand and can try again", async ({
    page,
  }) => {
    await page.route(TURNSTILE_SCRIPT, (route) => route.abort());
    const uploads = countUploads(page);
    await startBill(page);
    // Nothing is shown until a photo is chosen
    const error = page.getByTestId("photo-upload-error");
    await expect(error).toBeHidden();
    await choosePhoto(page);
    await expect(error).toContainText("Your photo wasn't uploaded");
    await expect(error).toContainText("couldn't load");
    await expect(error).toContainText("add your items by hand below");
    expect(uploads.count).toBe(0);

    // Items can be typed in while the message is up
    await page.click('button:has-text("+ Add Item")');
    await page.fill('input[placeholder="Item name"]', "Garlic Bread");
    await page.fill('input[inputmode="decimal"]', "6.50");
    await page.click('button:has-text("Save")');
    await expect(
      page.getByRole("heading", { name: "Items (1)" }),
    ).toBeVisible();
    await expect(error).toBeVisible();

    // Once it can load, Try Again uploads the photo that was already chosen
    await page.unroute(TURNSTILE_SCRIPT);
    await error.getByRole("button", { name: "Try Again" }).click();
    await expect(page.getByText("Margherita Pizza")).toBeVisible(AFTER_CHECK);
    await expect(error).toBeHidden();
    expect(uploads.count).toBe(1);
  });

  test("E2E-20: a photo isn't uploaded when its check fails", async ({
    page,
  }) => {
    await stubTurnstile(
      page,
      `window.checks = (window.checks ?? 0) + 1;
       setTimeout(() => options["error-callback"]("300030"))`,
    );
    const uploads = countUploads(page);
    await startBill(page);
    await choosePhoto(page);
    const error = page.getByTestId("photo-upload-error");
    await expect(error).toContainText("didn't go through");

    // Every try runs a new check
    await error.getByRole("button", { name: "Try Again" }).click();
    await expect.poll(() => page.evaluate("window.checks")).toBe(2);
    await expect(error).toContainText("didn't go through");
    await expect(
      page.getByRole("button", { name: "Choose Image" }),
    ).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "+ Add Item" }),
    ).toBeEnabled();
    expect(uploads.count).toBe(0);
  });

  test("E2E-21: host is told when the photo check needs them", async ({
    page,
  }) => {
    await stubTurnstile(
      page,
      `const box = document.createElement("button");
       box.textContent = "Tick here";
       box.onclick = () => {
         options["after-interactive-callback"]();
         options.callback("test-token");
       };
       container.append(box);
       options["before-interactive-callback"]()`,
    );
    await startBill(page);
    await choosePhoto(page);
    const prompt = page.getByText("Complete the quick check below");
    await expect(prompt).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Checking..." }).first(),
    ).toBeDisabled();
    await page.getByRole("button", { name: "Tick here" }).click();
    await expect(page.getByText("Margherita Pizza")).toBeVisible(AFTER_CHECK);
    await expect(prompt).toBeHidden();
  });

  test("E2E-22: host sees a message when the upload fails and can try again", async ({
    page,
  }) => {
    const UPLOAD = "**/api/storage/upload**";
    await page.route(UPLOAD, (route) => route.abort());
    await startBill(page);
    await choosePhoto(page);
    const error = page.getByTestId("photo-upload-error");
    await expect(error).toContainText("Something went wrong while uploading");
    await page.unroute(UPLOAD);
    await error.getByRole("button", { name: "Try Again" }).click();
    await expect(page.getByText("Margherita Pizza")).toBeVisible(AFTER_CHECK);
  });
});
