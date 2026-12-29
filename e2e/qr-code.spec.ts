import {
  test,
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import jsQR from "jsqr";
import { expectPeople } from "./items-top";

// Smallest phone the app supports
const PHONE = { width: 320, height: 568 };

async function createBillAsHost(page: Page): Promise<string> {
  await page.goto("/");
  await page.fill("input#name", "Host");
  await page.click('button:has-text("Start Bill")');
  await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);
  return page.url().match(/\/bill\/([A-Z0-9]{6})/)![1];
}

const qrButton = (page: Page) =>
  page.getByRole("button", { name: "Show QR code" });
const qrPanel = (page: Page) =>
  page.getByRole("dialog", { name: "Scan to join" });
const closeButton = (page: Page) =>
  qrPanel(page).getByRole("button", { name: "Close" });

/** Decodes the QR code as it appears on screen, the way a camera would. */
async function decodeFromScreen(qr: Locator): Promise<string | undefined> {
  const png = (await qr.screenshot()).toString("base64");
  const { pixels, width, height } = await qr.page().evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(
      0,
      0,
      image.width,
      image.height,
    );
    return { pixels: Array.from(data), width, height };
  }, png);
  // dontInvert: fails for a white-on-black code, which some cameras can't read
  return jsQR(new Uint8ClampedArray(pixels), width, height, {
    inversionAttempts: "dontInvert",
  })?.data;
}

/** Opens the panel and checks that keyboard focus can't leave it. */
async function openPanel(page: Page, code: string) {
  await qrButton(page).click();
  await expect(qrPanel(page)).toBeVisible();
  await expect(qrPanel(page).getByText(code, { exact: true })).toBeVisible();

  await expect(closeButton(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(closeButton(page)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(closeButton(page)).toBeFocused();

  // Tapping the panel itself neither closes it nor lets focus out
  await qrPanel(page).getByRole("heading").click();
  await expect(qrPanel(page)).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(closeButton(page)).toBeFocused();
}

const waysToClose: Record<string, (page: Page) => Promise<void>> = {
  "close button": (page) => closeButton(page).click(),
  Escape: (page) => page.keyboard.press("Escape"),
  "tap outside": (page) => page.mouse.click(PHONE.width / 2, 5),
};

/** Opens and closes the panel each way; the page must be as it was before. */
async function expectPanelKeepsPlace(page: Page, code: string) {
  const url = page.url();
  const scrollY = await page.evaluate(() => window.scrollY);

  for (const [name, close] of Object.entries(waysToClose)) {
    await test.step(`close with ${name}`, async () => {
      await openPanel(page, code);
      expect(page.url()).toBe(url);

      // The page behind doesn't scroll
      await page.mouse.wheel(0, 300);
      await close(page);

      await expect(qrPanel(page)).toBeHidden();
      await expect(qrButton(page)).toBeFocused();
      expect(page.url()).toBe(url);
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
    });
  }
}

async function expectActiveTab(page: Page, name: string) {
  await expect(page.getByRole("link", { name })).toHaveAttribute(
    "aria-current",
    "page",
  );
}

async function joinAsGuest(browser: Browser, code: string) {
  const context = await browser.newContext({ viewport: PHONE });
  const page = await context.newPage();
  await page.goto(`/bill/${code}`);
  await page.fill("input#join-name", "Guest");
  await page.click('button:has-text("Join Bill")');
  await expectPeople(page, 2);
  return { context, page };
}

test.describe("QR code", () => {
  test.use({ viewport: PHONE });

  test("E2E-16: the QR code opens the bill's join screen, in light and dark mode", async ({
    page,
    browser,
  }) => {
    const code = await createBillAsHost(page);
    const billUrl = new URL(`/bill/${code}`, page.url()).href;
    const qr = page.getByRole("img", { name: `QR code to join bill ${code}` });

    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await qrButton(page).click();
      await expect(qrPanel(page)).toHaveCSS(
        "background-color",
        "rgb(255, 255, 255)",
      );
      expect(await decodeFromScreen(qr)).toBe(billUrl);

      // The whole panel fits on the screen
      await expect(qrPanel(page)).toBeInViewport({ ratio: 1 });
      const box = (await qr.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(280);
      expect(box.height).toBeCloseTo(box.width, 0);
      await page.keyboard.press("Escape");
    }

    // Someone new scans it
    const scannerContext = await browser.newContext({ viewport: PHONE });
    try {
      const scannerPage = await scannerContext.newPage();
      await scannerPage.goto(billUrl);
      await expect(scannerPage.getByText("Join this bill")).toBeVisible();
      await expect(scannerPage.getByText(code)).toBeVisible();
    } finally {
      await scannerContext.close();
    }
  });

  test("E2E-17: host opens and closes the QR code without losing their place", async ({
    page,
  }) => {
    const code = await createBillAsHost(page);

    // The button is big enough to tap and the header fits the screen
    const box = (await qrButton(page).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);

    // Items tab, scrolled down to an unsaved item
    await page.click('button:has-text("+ Add Item")');
    await page.fill('input[placeholder="Item name"]', "Half-typed");
    await page.evaluate(() => window.scrollTo(0, 60));
    expect(await page.evaluate(() => window.scrollY)).toBe(60);
    await expectPanelKeepsPlace(page, code);
    await expect(page.getByPlaceholder("Item name")).toHaveValue("Half-typed");

    await page.getByRole("link", { name: "Tax & Tip" }).click();
    await expect(page).toHaveURL(`/bill/${code}/taxtip`);
    // This tab is shorter, so showing it changes the scroll position
    await expect(
      page.getByRole("heading", { name: "Taxes & Fees" }),
    ).toBeVisible();
    await expectPanelKeepsPlace(page, code);
    await expectActiveTab(page, "Tax & Tip");
    await expect(
      page.getByRole("heading", { name: "Taxes & Fees" }),
    ).toBeVisible();
  });

  test("E2E-18: guest opens and closes the QR code and stays on the Totals tab", async ({
    page,
    browser,
  }) => {
    const code = await createBillAsHost(page);
    const guest = await joinAsGuest(browser, code);
    try {
      await guest.page.getByRole("link", { name: "Totals" }).click();
      await expect(guest.page).toHaveURL(`/bill/${code}/summary`);
      await expectPanelKeepsPlace(guest.page, code);
      await expectActiveTab(guest.page, "Totals");
      // What Totals shows for a bill without items
      await expect(
        guest.page.getByRole("heading", { name: "Nothing to split yet" }),
      ).toBeVisible();
    } finally {
      await guest.context.close();
    }
  });
});
