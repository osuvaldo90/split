import { expect, type Page } from "@playwright/test";
import {
  addItem,
  chip,
  controlConnection,
  controlScans,
  controlUploads,
  expectFolded,
  item,
  join,
  openPeople,
  openReceipt,
  part,
  receiptButton,
  rescan,
  scan,
  scanCard,
  startBill,
  test,
} from "./items-top";

// The server runs a scan and saves it, whatever happens to the host's phone.

const BLURRY = { error: "Not a receipt", rejection_reason: "blurry" };

const heading = (page: Page, count: number) =>
  page.getByRole("heading", { name: `Items (${count})` });
const reading = (page: Page) =>
  scanCard(page).getByText("Analyzing receipt...");
const blurry = (page: Page) =>
  scanCard(page).getByText("The image is too blurry");
const claims = (page: Page) => page.getByTestId("claimer-chips");

/** Notes every error message that is ever on the page, also for a moment. */
async function watchForErrors(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { errors: string[] }).errors = seen;
    new MutationObserver(() => {
      const text = document.body.textContent ?? "";
      for (const message of ["Something went wrong", "didn't upload"]) {
        if (text.includes(message)) seen.push(message);
      }
    }).observe(document, { childList: true, subtree: true });
  });
  return () =>
    page.evaluate(() => (window as unknown as { errors: string[] }).errors);
}

test.describe("Scanning with a bad connection", () => {
  test("E2E-64: a first scan arrives although the connection was lost", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const connection = await controlConnection(host);
    const scans = await controlScans(host);
    const code = await startBill(host);
    await join(guest, code, "Maya");
    const errors = await watchForErrors(host);

    scans.hold();
    await scan(host, scans.photo);
    await expect(reading(host)).toBeVisible();
    await expect.poll(() => scans.count()).toBe(1);
    await connection.cut();
    await expect(reading(host)).toBeVisible();

    // It finishes while the host is cut off: the guest has the items
    scans.release();
    await expect(heading(guest, 3)).toBeVisible();
    await expect(reading(host)).toBeVisible();
    await connection.restore();
    await expect(heading(host, 3)).toBeVisible();
    await expectFolded(host);
    await expect(host.getByText("E2E Test Bistro")).toBeVisible();
    expect(await errors()).toEqual([]);

    // Once: a claim survives another cut and a reload
    await item(host, "Lemonade").click();
    await expect(claims(host)).toHaveText("Dana");
    await connection.cut();
    await connection.restore();
    await expect(claims(host)).toHaveText("Dana");
    await host.reload();
    await expect(heading(host, 3)).toBeVisible();
    await expect(claims(host)).toHaveText("Dana");
    await expect(claims(guest)).toHaveText("Dana");
    await host.getByRole("link", { name: "Tax & Tip" }).click();
    await expect(host.locator('input[value="Sales Tax"]')).toHaveCount(1);
    expect(scans.count()).toBe(1);
  });

  test("E2E-65: a rescan arrives although the connection was lost", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const connection = await controlConnection(host);
    const scans = await controlScans(host);
    const code = await startBill(host);
    await join(guest, code, "Maya");
    await addItem(host, "Fries");
    await item(host, "Fries").click();
    await expect(claims(host)).toHaveText("Dana");
    await openPeople(host);
    await chip(host, "Maya").locator("button[aria-pressed]").click();
    const bar = host.getByTestId("claim-for-banner");
    await expect(bar).toContainText("Claiming for Maya");
    const errors = await watchForErrors(host);

    scans.hold();
    await openReceipt(host);
    await rescan(host, scans.photo);
    const receiptPart = part(host, "receipt");
    await expect(receiptPart.getByText("Analyzing receipt...")).toBeVisible();
    await expect.poll(() => scans.count()).toBe(1);
    await connection.cut();
    scans.release();
    await expect(heading(guest, 3)).toBeVisible();
    // A tap on an old item is sent after the reconnect, too late
    await expect(heading(host, 1)).toBeVisible();
    await item(host, "Fries").click();
    await connection.restore();
    await expect(heading(host, 3)).toBeVisible();
    await expectFolded(host);
    await expect(item(host, "Fries")).toHaveCount(0);
    await expect(bar).toContainText("Claiming for Maya");
    await host.waitForTimeout(500); // Long enough for the tap to come through
    await expect(claims(host)).toHaveCount(0);
    await expect(claims(guest)).toHaveCount(0);
    expect(await errors()).toEqual([]);
  });

  test("E2E-66: a scan's own error arrives, too", async ({ open }) => {
    const host = await open();
    const connection = await controlConnection(host);
    const scans = await controlScans(host);
    await startBill(host);
    scans.hold();
    scans.setAnswer(BLURRY);
    await scan(host, scans.photo);
    await expect(reading(host)).toBeVisible();
    await expect.poll(() => scans.count()).toBe(1);
    await connection.cut();
    scans.release();
    await connection.restore();
    await expect(blurry(host)).toBeVisible();
  });

  test("E2E-67: a photo that was uploaded while cut off is scanned later", async ({
    open,
  }) => {
    const host = await open();
    const connection = await controlConnection(host);
    const uploads = await controlUploads(host);
    const scans = await controlScans(host);
    await startBill(host);
    const errors = await watchForErrors(host);
    uploads.hold();
    await scan(host, scans.photo);
    await expect.poll(() => uploads.count()).toBe(1);
    await connection.cut();
    uploads.release();
    await expect(
      scanCard(host).getByRole("button", { name: "Uploading..." }),
    ).toHaveCount(2);
    expect(scans.count()).toBe(0);
    await connection.restore();
    await expect(heading(host, 3)).toBeVisible();
    expect(await errors()).toEqual([]);
    expect(scans.count()).toBe(1);
  });
});

test.describe("Reloading around a scan", () => {
  test("E2E-68: a reload during a scan shows it's still running, then its items", async ({
    open,
  }) => {
    const host = await open();
    const scans = await controlScans(host);
    await startBill(host);
    scans.hold();
    await scan(host, scans.photo);
    await expect(reading(host)).toBeVisible();

    // The buttons are never ready in between
    await host.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { ready: string[] }).ready = seen;
      new MutationObserver(() => {
        for (const button of document.querySelectorAll("button")) {
          const text = button.textContent ?? "";
          if (
            /Take Photo|Choose Image/.test(text) &&
            !(button as HTMLButtonElement).disabled
          ) {
            seen.push(text);
          }
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await host.reload();
    await expect(reading(host)).toBeVisible();
    const otherTab = await host.context().newPage();
    await otherTab.goto(host.url());
    await expect(reading(otherTab)).toBeVisible();
    expect(
      await host.evaluate(
        () => (window as unknown as { ready: string[] }).ready,
      ),
    ).toEqual([]);

    scans.release();
    for (const page of [host, otherTab]) {
      await expect(heading(page, 3)).toBeVisible();
      await expectFolded(page);
    }
    expect(scans.count()).toBe(1);
  });

  test("E2E-69: a failed scan's message survives a reload until it's closed", async ({
    open,
  }) => {
    const host = await open();
    const scans = await controlScans(host);
    await startBill(host);

    // In the card, until the next scan
    scans.setAnswer(BLURRY);
    await scan(host, scans.photo);
    await expect(blurry(host)).toBeVisible();
    await host.reload();
    await expect(blurry(host)).toBeVisible();
    scans.setAnswer("crash");
    await scan(host, scans.photo);
    const generic =
      "Something went wrong while scanning the receipt. Please try again.";
    await expect(scanCard(host).getByText(generic)).toBeVisible();
    await host.reload();
    await expect(scanCard(host).getByText(generic)).toBeVisible();

    // In the Receipt part, until it's closed there
    await addItem(host, "Fries");
    const receiptPart = part(host, "receipt");
    await expect(receiptPart.getByText(generic)).toBeVisible();
    await expect(receiptButton(host)).toContainText("Couldn't read it");
    await host.reload();
    await expect(receiptPart.getByText(generic)).toBeVisible();
    await receiptButton(host).click();
    await expectFolded(host);
    await host.reload();
    await expectFolded(host);
    await expect(receiptButton(host)).toContainText("View or rescan");
  });

  test("E2E-70: a limit's notice is gone when its day is over", async ({
    open,
  }) => {
    const host = await open();
    const scans = await controlScans(host);
    await startBill(host);
    scans.setAnswer({ error: "scan_limit", rejection_reason: "bill_limit" });
    await scan(host, scans.photo);
    const notice = host.getByTestId("scan-limit-notice");
    await expect(notice).toBeVisible();
    await host.reload();
    await expect(notice).toBeVisible();

    // The scan day ends within 24 hours
    await host.clock.install();
    await host.reload();
    await expect(notice).toBeVisible();
    await host.clock.fastForward("24:01:00");
    await expect(notice).toHaveCount(0);
    await expect(
      scanCard(host).getByRole("button", { name: "Take Photo" }),
    ).toBeEnabled();
  });
});

test("E2E-71: a bill works although its scan can't be loaded", async ({
  open,
}) => {
  const host = await open();
  // Like a backend that doesn't have the query yet
  let asked = 0;
  await host.routeWebSocket(/\/sync$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const text = String(message);
      if (text.includes("receiptScans:current")) asked++;
      server.send(
        text.replaceAll("receiptScans:current", "receiptScans:notThereYet"),
      );
    });
  });
  await startBill(host);
  await expect(
    scanCard(host).getByRole("button", { name: "Take Photo" }),
  ).toBeEnabled();
  expect(asked).toBeGreaterThan(0);
  await addItem(host, "Fries");
  await expectFolded(host);
  await host.reload();
  await expectFolded(host);
  await expect(item(host, "Fries")).toBeVisible();
});
