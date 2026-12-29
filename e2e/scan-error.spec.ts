import { expect, type Page } from "@playwright/test";
import {
  addItem,
  chooseImage,
  controlScans,
  controlUploads,
  expectFolded,
  item,
  nameInput,
  openPeople,
  openReceipt,
  part,
  question,
  receiptButton,
  rescan,
  scanCard,
  startBill,
  test,
  UPLOAD_FAILURES,
} from "./items-top";

// A scan that goes wrong on a bill with items. Its error shows in the Receipt
// part. On a bill without items, see scan-card.spec.ts.

const UPLOADS = "**/api/storage/upload**";
const BLURRY = { error: "Not a receipt", rejection_reason: "blurry" };

const receiptPart = (page: Page) => part(page, "receipt");
const takePhoto = (page: Page) =>
  receiptPart(page).getByRole("button", { name: "Take Photo" });
const viewReceipt = (page: Page) =>
  page.getByRole("button", { name: "View original receipt" });
const claims = (page: Page) => page.getByTestId("claimer-chips");
/** What screen readers were last told about the scan. */
const announcement = (page: Page) => page.locator('p.sr-only[role="status"]');

type Scans = Awaited<ReturnType<typeof controlScans>>;
interface Kind {
  title: string;
  hint: string;
  detail: string;
  // Makes the next scans fail this way, or work
  fail: (page: Page, scans: Scans) => Promise<void>;
  work: (page: Page, scans: Scans) => Promise<void>;
}
const UPLOAD: Kind = {
  title: "The photo didn't upload",
  hint: "Check your connection and try again.",
  detail: "Didn't upload",
  fail: (page) => page.route(UPLOADS, UPLOAD_FAILURES[0]),
  work: (page) => page.unroute(UPLOADS),
};
const SCAN: Kind = {
  title: "The image is too blurry",
  hint: "Try taking another photo with better lighting",
  detail: "Couldn't read it",
  fail: async (_, scans) => scans.setAnswer(BLURRY),
  work: async (_, scans) => scans.setAnswer(undefined),
};

async function expectError(page: Page, { title, hint, detail }: Kind) {
  const receipt = receiptPart(page);
  await expect(receipt.getByText(title)).toBeVisible();
  await expect(receipt.getByText(title)).toHaveClass(/text-red-700/);
  await expect(receipt.getByText(hint)).toBeVisible();
  await expect(takePhoto(page)).toBeEnabled();
  await expect(chooseImage(page)).toBeEnabled();
  await expect(receiptButton(page)).toContainText(detail);
  await expect(receiptButton(page)).toHaveAttribute("aria-expanded", "true");
  await expect(receiptButton(page)).not.toHaveAttribute("aria-disabled");
  await expect(announcement(page)).toContainText(title);
  await expect(announcement(page)).toContainText(hint);
}

/** Opens the Receipt part and checks that no error is left in it. */
async function expectCleared(page: Page) {
  await expectFolded(page);
  await expect(announcement(page)).toHaveText("");
  await openReceipt(page);
  await expect(takePhoto(page)).toBeEnabled();
  for (const { title } of [UPLOAD, SCAN]) {
    await expect(page.getByText(title)).toHaveCount(0);
  }
  await receiptButton(page).click();
  await expectFolded(page);
}

/** A bill with one item, claimed by its host. */
async function startBillWithItem(page: Page) {
  await startBill(page);
  await addItem(page, "Fries");
  await item(page, "Fries").click();
  await expect(claims(page)).toHaveText("Dana");
}

async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

for (const [retryId, closeId, name, kind] of [
  ["E2E-75", "E2E-77", "a failed upload", UPLOAD],
  ["E2E-76", "E2E-78", "a failed scan", SCAN],
] as const) {
  test(`${retryId}: ${name} on a bill with items can be retried straight from its error`, async ({
    open,
  }) => {
    const host = await open();
    const uploads = await controlUploads(host);
    const scans = await controlScans(host);
    await startBillWithItem(host);
    await kind.fail(host, scans);
    await openReceipt(host);
    await rescan(host, scans.photo);
    await expectError(host, kind);
    const receipt = receiptPart(host);

    // Message, then buttons, and no icon in between
    const hintBox = (await receipt.getByText(kind.hint).boundingBox())!;
    const buttonBox = (await takePhoto(host).boundingBox())!;
    const gap = buttonBox.y - (hintBox.y + hintBox.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(30);
    await expect(receipt.locator("svg")).toHaveCount(2);
    await expect(host.getByRole("button", { name: "Try Again" })).toHaveCount(
      0,
    );
    await expect(host.getByText("Receipt uploaded.")).toHaveCount(0);
    if (kind === UPLOAD) {
      await expect(viewReceipt(host)).toHaveCount(0); // No photo yet
    } else {
      const viewBox = (await viewReceipt(host).boundingBox())!;
      expect(viewBox.y).toBeGreaterThanOrEqual(buttonBox.y + buttonBox.height);
      await viewReceipt(host).click();
      await host.getByRole("button", { name: "Close" }).click();
      await expect(viewReceipt(host)).toBeFocused();
    }

    // Cancel, for both buttons
    for (const button of [takePhoto(host), chooseImage(host)]) {
      await button.click();
      await expect(question(host)).toContainText("Replace this item");
      await expectError(host, kind);
      await question(host).getByRole("button", { name: "Cancel" }).click();
      await expect(question(host)).toHaveCount(0);
      await expectError(host, kind);
      await expect(item(host, "Fries")).toBeVisible();
      await expect(claims(host)).toHaveText("Dana");
    }

    // Replace, but no photo picked
    const picker = host.waitForEvent("filechooser");
    await chooseImage(host).click();
    await question(host).getByRole("button", { name: "Replace" }).click();
    await picker;
    await expect(question(host)).toHaveCount(0);
    await expectError(host, kind);

    // A second failure in a row. The message goes while it's uploaded.
    let release = () => {};
    if (kind === UPLOAD) {
      const gate = new Promise<void>((resolve) => (release = resolve));
      await host.route(UPLOADS, async (route) => {
        await gate;
        await route.abort();
      });
    } else {
      uploads.hold();
    }
    await rescan(host, scans.photo);
    await expect(
      receipt.getByRole("button", { name: "Uploading..." }),
    ).toHaveCount(2);
    await expect(receipt.getByText(kind.title)).toHaveCount(0);
    await expect(announcement(host)).toHaveText("");
    if (kind === UPLOAD) {
      release();
    } else {
      scans.hold();
      uploads.release();
      await expect(receipt.getByText("Analyzing receipt...")).toBeVisible();
      await expect(receipt.getByText(kind.title)).toHaveCount(0);
      scans.release();
    }
    await expectError(host, kind);
    await expect(claims(host)).toHaveText("Dana");

    // The other kind takes its place
    const other = kind === SCAN ? UPLOAD : SCAN;
    await kind.work(host, scans);
    await other.fail(host, scans);
    await rescan(host, scans.photo);
    await expectError(host, other);
    await expect(receipt.getByText(kind.title)).toHaveCount(0);

    await other.work(host, scans);
    await rescan(host, scans.photo);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expect(item(host, "Fries")).toHaveCount(0);
    await expect(claims(host)).toHaveCount(0);
    await expectCleared(host);
  });

  test(`${closeId}: closing the Receipt part clears ${name} for good`, async ({
    open,
  }) => {
    const host = await open();
    const scans = await controlScans(host);
    await startBillWithItem(host);

    // The scan's error is there first, also in the host's other tab
    await SCAN.fail(host, scans);
    await openReceipt(host);
    await rescan(host, scans.photo);
    await expectError(host, SCAN);
    const otherTab = await host.context().newPage();
    await otherTab.setViewportSize({ width: 390, height: 844 });
    await otherTab.goto(host.url());
    await expectError(otherTab, SCAN);
    if (kind === UPLOAD) {
      await UPLOAD.fail(host, scans);
      await rescan(host, scans.photo);
      await expectError(host, UPLOAD);
    }

    // Nothing else closes it
    await openPeople(host);
    await expectError(host, kind);
    await host.getByRole("link", { name: "Totals" }).click();
    await expect(host).toHaveURL(/summary$/);
    await host.getByRole("link", { name: "Items" }).click();
    await expectError(host, kind);
    await addItem(host, "Tea");
    await expectError(host, kind);

    await receiptButton(host).click();
    await expectCleared(host);
    await expect(receiptButton(host)).toContainText("View or rescan");
    await expectCleared(otherTab);
    await host.getByRole("link", { name: "Totals" }).click();
    await expect(host).toHaveURL(/summary$/);
    await host.getByRole("link", { name: "Items" }).click();
    await expectCleared(host);
    await host.reload();
    await expectCleared(host);

    // Nor does it come back in the card
    for (const name of ["Fries", "Tea"]) {
      await item(host, name).getByRole("button", { name: "Edit item" }).click();
      await host.getByRole("button", { name: "Delete item" }).click();
      await expect(item(host, name)).toHaveCount(0);
    }
    await expect(scanCard(host).getByText("Scan the receipt")).toBeVisible();
  });
}

test("E2E-79: keyboard focus stays by the error, and an error never takes it", async ({
  open,
}) => {
  const host = await open();
  const uploads = await controlUploads(host);
  const scans = await controlScans(host);
  await startBillWithItem(host);
  const pick = async () => {
    await chooseImage(host).press("Enter");
    const picker = host.waitForEvent("filechooser");
    await question(host)
      .getByRole("button", { name: "Replace" })
      .press("Enter");
    await expect(takePhoto(host)).toBeFocused();
    await (await picker).setFiles(scans.photo);
  };
  const expectFocusInReceipt = async () => {
    // Focus can go a moment after its element does
    await host.waitForTimeout(200);
    expect(
      await host.evaluate(() =>
        document.activeElement
          ?.closest("[data-focus-region]")
          ?.getAttribute("data-focus-region"),
      ),
    ).toBe("receipt");
  };

  await receiptButton(host).press("Enter");
  for (const kind of [UPLOAD, SCAN]) {
    await kind.fail(host, scans);
    for (let i = 0; i < 2; i++) {
      await pick();
      await expectError(host, kind);
      await expectFocusInReceipt();
    }
    await chooseImage(host).press("Enter");
    await question(host).getByRole("button", { name: "Cancel" }).press("Enter");
    await expect(takePhoto(host)).toBeFocused();
    await kind.work(host, scans);
  }
  await receiptButton(host).press("Enter");
  await expectFolded(host);
  await expect(receiptButton(host)).toBeFocused();

  // An error arrives while a name is typed
  await SCAN.fail(host, scans);
  await openReceipt(host);
  uploads.hold();
  await rescan(host, scans.photo);
  await openPeople(host);
  await host.getByRole("button", { name: "+ Add person" }).click();
  await host.keyboard.type("Ju");
  uploads.release();
  await expectError(host, SCAN);
  await expect(nameInput(host)).toBeFocused();
  await host.keyboard.type("les");
  await expect(nameInput(host)).toHaveValue("Jules");

  // Closing the error doesn't drop the name
  await receiptButton(host).click();
  await expect(receiptPart(host)).toBeHidden();
  await expect(nameInput(host)).toHaveValue("Jules");
});

test("E2E-80: every error is whole in the Receipt part, also on a 320px screen", async ({
  open,
}) => {
  const host = await open({ viewport: { width: 320, height: 640 } });
  const scans = await controlScans(host);
  await startBillWithItem(host);
  await openReceipt(host);
  const receipt = receiptPart(host);

  await UPLOAD.fail(host, scans);
  await rescan(host, scans.photo);
  await expectError(host, UPLOAD);
  await expectNoSidewaysScroll(host);
  await UPLOAD.work(host, scans);

  // All of a long message, although it has blank lines and no spaces
  const raw = `${"x".repeat(200)}\n\n${"y".repeat(280)} END`;
  scans.setAnswer({ error: "Failed to parse response", raw });
  await rescan(host, scans.photo);
  await expect(receipt.getByText("OCR failed:")).toBeVisible();
  const hint = receipt.getByText("Raw response:");
  await expect(hint).toContainText("x".repeat(200));
  await expect(hint).toContainText("END");
  expect(await hint.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await expect(viewReceipt(host)).toBeVisible();
  await chooseImage(host).click();
  await expectNoSidewaysScroll(host);
  await question(host).getByRole("button", { name: "Cancel" }).click();

  // One that can't be saved, and one that crashes
  scans.setAnswer({
    merchant: null,
    items: [{ name: "Soup", price: 7, quantity: 1 }],
    fees: [{ label: "Tax", amount: 200000 }],
  });
  await rescan(host, scans.photo);
  await expect(receipt.getByText("Something went wrong")).toBeVisible();
  await expect(receipt.getByText("cannot exceed $100,000")).toBeVisible();
  await expect(claims(host)).toHaveText("Dana");
  scans.setAnswer("crash");
  await rescan(host, scans.photo);
  await expect(
    receipt.getByText(
      "Something went wrong while scanning the receipt. Please try again.",
    ),
  ).toBeVisible();
  await expect(takePhoto(host)).toBeEnabled();
  await expectNoSidewaysScroll(host);
});
