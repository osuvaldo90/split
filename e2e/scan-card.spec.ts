import { expect, type Locator, type Page } from "@playwright/test";
import {
  HOST_CAN_SCAN,
  RECEIPT_FIXTURE,
  UNSUPPORTED_PHOTO,
  addItem,
  addPerson,
  chip,
  chooseImage,
  controlScans,
  controlUploads,
  deleteItem,
  expectFolded,
  expectGuestLine,
  expectScanCard,
  item,
  join,
  nameInput,
  openPeople,
  openReceipt,
  part,
  peopleButton,
  question,
  receiptButton,
  rescan,
  scan,
  scanCard,
  startBill,
  test,
  UPLOAD_FAILURES,
} from "./items-top";

const SMALL = { viewport: { width: 320, height: 640 } };
const BLURRY = { error: "Not a receipt", rejection_reason: "blurry" };
const LIMIT = { error: "Scan limit reached", rejection_reason: "bill_limit" };

const EMPTY = { merchant: null, items: [], fees: [], discounts: [] };

const takePhoto = (page: Page) =>
  page.getByRole("button", { name: "Take Photo" });
const photoLink = (page: Page) =>
  scanCard(page).getByRole("button", { name: "View the last photo" });
const addButton = (page: Page) =>
  page.getByRole("button", { name: "+ Add Item" });
const gotIt = (page: Page) => page.getByRole("button", { name: "Got it" });
const reading = (page: Page) =>
  scanCard(page).getByText("Analyzing receipt...");
const failure = (page: Page) =>
  scanCard(page).getByText("This image format isn't supported");
const uploadFailure = (page: Page) =>
  scanCard(page).getByText("The photo didn't upload");
const photo = (page: Page) => page.getByRole("img", { name: "Receipt" });
/** What screen readers were last told about the scan. */
const announcement = (page: Page) => page.locator('p.sr-only[role="status"]');

async function box(locator: Locator) {
  return (await locator.boundingBox())!;
}

async function openPicker(page: Page, button: Locator) {
  const fileChooser = page.waitForEvent("filechooser");
  await button.click();
  return fileChooser;
}

async function expectReady(page: Page) {
  await expect(scanCard(page).getByText("Scan the receipt")).toBeVisible();
  await expect(takePhoto(page)).toBeEnabled();
  await expect(chooseImage(page)).toBeEnabled();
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

/** Records which of these are ever on the page, also for a moment. */
async function watchFor(page: Page, selectors: string[], texts: string[] = []) {
  const start = ([selectors, texts]: string[][]) => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    new MutationObserver(() => {
      const text = document.body?.textContent ?? "";
      seen.push(
        ...selectors.filter((s) => document.querySelector(s)),
        ...texts.filter((t) => text.includes(t)),
      );
    }).observe(document, { childList: true, subtree: true, attributes: true });
  };
  await page.addInitScript(start, [selectors, texts]);
  await page.evaluate(start, [selectors, texts]);
  return () =>
    page.evaluate(() => (window as unknown as { seen: string[] }).seen);
}

test.describe("The scan card on a bill without items", () => {
  test("E2E-36: a new bill has the card for the host, and not for a guest", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await expect(peopleButton(host)).toHaveText(/1 person\s*Add people/);
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "false");
    await expectReady(host);
    await expect(
      scanCard(host).getByText("Take a photo and split fills in the items."),
    ).toBeVisible();
    await expect(photoLink(host)).toHaveCount(0);

    // People, heading, card, Add Item, each at full width
    const heading = host.getByRole("heading", { name: "Items", exact: true });
    const boxes = await Promise.all(
      [
        peopleButton(host),
        heading.locator(".."),
        scanCard(host),
        addButton(host),
      ].map(box),
    );
    boxes.forEach((b, i) => {
      expect(b.width).toBeCloseTo(boxes[0].width, 0);
      if (i > 0) {
        expect(b.y).toBeGreaterThanOrEqual(
          boxes[i - 1].y + boxes[i - 1].height,
        );
      }
    });
    expect((await box(takePhoto(host))).width).toBeCloseTo(
      (await box(chooseImage(host))).width,
      0,
    );
    expect((await box(takePhoto(host))).y).toBeLessThan(
      (await box(chooseImage(host))).y,
    );

    // Each button opens its own picker
    for (const [button, capture] of [
      [takePhoto(host), "environment"],
      [chooseImage(host), null],
    ] as const) {
      const picker = await openPicker(host, button);
      expect(await picker.element().getAttribute("capture")).toBe(capture);
    }

    await join(guest, code, "Maya");
    await expectGuestLine(guest, 2);
    expect((await box(peopleButton(guest))).width).toBeCloseTo(
      (await box(addButton(guest))).width,
      0,
    );
    await expectScanCard(host, 2);
  });

  test("E2E-37: nothing moves while the photo is uploaded and read", async ({
    open,
  }) => {
    for (const options of [{}, SMALL]) {
      const host = await open(options);
      const uploads = await controlUploads(host);
      const scans = await controlScans(host);
      await startBill(host);
      const seen = await watchFor(host, ["#receipt-part:not([hidden])"]);
      const people = await box(peopleButton(host));

      // The first scan finds nothing, so the second starts with the link
      for (const hasLink of [false, true]) {
        await expect(photoLink(host)).toHaveCount(hasLink ? 1 : 0);
        const { y } = await box(addButton(host));
        const expectStill = async () =>
          expect((await box(addButton(host))).y).toBe(y);

        uploads.hold();
        scans.hold();
        await scan(host, scans.photo);
        const buttons = scanCard(host).getByRole("button", {
          name: "Uploading...",
        });
        await expect(buttons).toHaveCount(2);
        await expect(buttons.first()).toBeDisabled();
        await expect(buttons.last()).toBeDisabled();
        await expect(
          scanCard(host).getByText("Scan the receipt"),
        ).toBeVisible();
        await expect(photoLink(host)).toHaveCount(hasLink ? 1 : 0);
        await expect(announcement(host)).toHaveText("");
        await expectStill();

        uploads.release();
        await expect(reading(host)).toBeVisible();
        await expect(
          scanCard(host).getByText("Extracting items with AI"),
        ).toBeVisible();
        await expect(scanCard(host).getByText("Scan the receipt")).toBeHidden();
        await expect(scanCard(host).getByRole("button")).toHaveCount(0);
        await expect(announcement(host)).toHaveText("Analyzing receipt...");
        await expectStill();

        if (!hasLink) {
          scans.setAnswer(EMPTY);
          scans.release();
          await expectReady(host);
          await expect(photoLink(host)).toBeVisible();
          scans.setAnswer(undefined);
        }
      }

      // It worked: straight to the folded row, without the receipt part
      scans.release();
      await expect(
        host.getByRole("heading", { name: "Items (3)" }),
      ).toBeVisible();
      await expectFolded(host);
      await expect(receiptButton(host)).toHaveText(/Receipt\s*View or rescan/);
      await host.getByRole("link", { name: "Tax & Tip" }).click();
      await expect(host.locator('input[value="Sales Tax"]')).toBeVisible();
      await host.getByRole("link", { name: "Items" }).click();
      await expectFolded(host);
      expect(await seen()).toEqual([]);
      const after = await box(peopleButton(host));
      expect([after.x, after.y]).toEqual([people.x, people.y]);
    }
  });

  test("E2E-38: after a photo that failed, the next one starts from the card", async ({
    open,
  }) => {
    const host = await open();
    const uploads = await controlUploads(host);
    await startBill(host);
    const expectFailed = async () => {
      await expect(failure(host)).toBeVisible();
      await expect(
        scanCard(host).getByText("Use a JPEG, PNG, GIF or WebP photo"),
      ).toBeVisible();
      await expect(takePhoto(host)).toBeEnabled();
      await expect(chooseImage(host)).toBeEnabled();
      await expect(photoLink(host)).toBeVisible();
      await expect(host.getByRole("button", { name: "Try Again" })).toHaveCount(
        0,
      );
      await expect(announcement(host)).toHaveText(
        /^This image format isn't supported\. Use a JPEG/,
      );
    };
    await scan(host, UNSUPPORTED_PHOTO);
    await expectFailed();

    // Closing the picker without a photo, more than once
    for (const button of [takePhoto(host), chooseImage(host)]) {
      await openPicker(host, button);
      await expectFailed();
    }
    expect(uploads.count()).toBe(1);

    // The same photo again, and then a good one
    await scan(host, UNSUPPORTED_PHOTO);
    await expect.poll(() => uploads.count()).toBe(2);
    await expectFailed();
    await scan(host, RECEIPT_FIXTURE);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expectFolded(host);
    await expect(announcement(host)).toHaveText("");
  });

  test("E2E-39: at the scan limit, Got it brings the photo buttons back", async ({
    open,
  }) => {
    const host = await open();
    const uploads = await controlUploads(host);
    const scans = await controlScans(host);
    await startBill(host);

    // Uses up the bill's 10 scans, without getting any items
    scans.setAnswer(BLURRY);
    let height = 0;
    for (let i = 1; i <= 10; i++) {
      if (i === 10) scans.hold();
      await scan(host, scans.photo);
      await expect.poll(() => uploads.count()).toBe(i);
      await expect.poll(() => scans.count()).toBe(i);
      if (i === 10) {
        await expect(reading(host)).toBeVisible();
        height = (await box(scanCard(host))).height;
        scans.release();
      }
      await expect(
        scanCard(host).getByText("The image is too blurry"),
      ).toBeVisible();
    }

    // The next one isn't read at all
    await scan(host, scans.photo);
    const notice = scanCard(host).getByTestId("scan-limit-notice");
    await expect(notice).toContainText(
      "This bill has used its scans for today",
    );
    await expect(notice).toContainText("You can still add your items by hand");
    await expect(announcement(host)).toHaveText(
      "This bill has used its scans for today. You can still add your items by hand below.",
    );
    expect(scans.count()).toBe(10);
    expect((await box(scanCard(host))).height).toBeGreaterThanOrEqual(height);
    await expect(takePhoto(host)).toHaveCount(0);
    await expect(photoLink(host)).toHaveCount(0);

    await gotIt(host).click();
    await expect(notice).toHaveCount(0);
    await expectReady(host);
    await expect(announcement(host)).toHaveText("");
  });

  test("E2E-40: a photo that can't be uploaded says so in the card, and the next one works", async ({
    open,
  }) => {
    const host = await open();
    const scans = await controlScans(host);
    await startBill(host);
    await openPeople(host);
    const expectUploadFailed = async () => {
      await expect(uploadFailure(host)).toBeVisible();
      await expect(uploadFailure(host)).toHaveClass(/text-red-700/);
      await expect(
        scanCard(host).getByText("Check your connection and try again."),
      ).toBeVisible();
      await expect(takePhoto(host)).toBeEnabled();
      await expect(chooseImage(host)).toBeEnabled();
      await expect(host.getByRole("button", { name: "Try Again" })).toHaveCount(
        0,
      );
      await expect(announcement(host)).toHaveText(
        "The photo didn't upload. Check your connection and try again.",
      );
    };

    // However it fails, nothing is scanned and the bill has no photo
    for (const fail of UPLOAD_FAILURES) {
      await host.route("**/api/storage/upload**", fail);
      await scan(host, scans.photo);
      await expectUploadFailed();
      await expect(photoLink(host)).toHaveCount(0);
      await host.unroute("**/api/storage/upload**");
    }
    expect(scans.count()).toBe(0);

    // It takes the place of an earlier message, and a reload clears it
    scans.setAnswer(BLURRY);
    await scan(host, scans.photo);
    const blurry = scanCard(host).getByText("The image is too blurry");
    await expect(blurry).toBeVisible();
    await expect(uploadFailure(host)).toHaveCount(0);
    await host.route("**/api/storage/upload**", UPLOAD_FAILURES[0]);
    await scan(host, scans.photo);
    await expectUploadFailed();
    await expect(blurry).toHaveCount(0);
    // The scan has nothing to do with the people part
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "true");
    await host.reload();
    await expect(takePhoto(host)).toBeEnabled();
    await expect(uploadFailure(host)).toHaveCount(0);

    // A good one, after one that failed
    await scan(host, scans.photo);
    await expectUploadFailed();
    await host.unroute("**/api/storage/upload**");
    scans.setAnswer(undefined);
    await scan(host, scans.photo);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expectFolded(host);
    await expect(announcement(host)).toHaveText("");
  });

  test("E2E-41: the card stays while the first item is typed", async ({
    open,
  }) => {
    const host = await open();
    await startBill(host);
    const people = await box(peopleButton(host));
    const draft = host.getByPlaceholder("Item name");
    await addButton(host).click();
    await draft.fill("Pork buns");
    await expect(scanCard(host)).toBeVisible();
    const { y } = await box(draft);
    expect(y).toBeGreaterThan((await box(takePhoto(host))).y);
    expect(y).toBeLessThan((await box(addButton(host))).y);
    await host.getByRole("button", { name: "Cancel" }).click();
    await expect(draft).toHaveCount(0);
    await expectReady(host);

    await addItem(host, "Pork buns");
    await expectFolded(host);
    await expect(receiptButton(host)).toHaveText(/Receipt\s*Tap to scan/);
    const after = await box(peopleButton(host));
    expect([after.x, after.y]).toEqual([people.x, people.y]);
  });

  test("E2E-42: an item that arrives during the first scan keeps it in view", async ({
    open,
  }) => {
    const guest = await open();
    for (const step of ["uploading", "reading", "limit"] as const) {
      const host = await open();
      const uploads = await controlUploads(host);
      const scans = await controlScans(host);
      const code = await startBill(host);
      await join(guest, code, "Maya");
      if (step === "uploading") uploads.hold();
      if (step === "reading") scans.hold();
      if (step === "limit") scans.setAnswer(LIMIT);
      await scan(host, scans.photo);
      const shown = (within: Locator) =>
        step === "uploading"
          ? within.getByRole("button", { name: "Uploading..." }).first()
          : within.getByText(
              step === "reading" ? "Analyzing receipt..." : "used its scans",
            );
      await expect(shown(scanCard(host))).toBeVisible();

      // Someone typing an item themselves isn't interrupted either
      await addButton(host).click();
      await host.getByPlaceholder("Item name").click();
      await host.keyboard.type("Sal");
      await addItem(guest, "Fries");
      await expect(shown(part(host, "receipt"))).toBeVisible();
      await expect(scanCard(host)).toHaveCount(0);
      await expect(receiptButton(host)).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(host.getByPlaceholder("Item name")).toBeFocused();
      await expect(host.getByPlaceholder("Item name")).toHaveValue("Sal");

      if (step === "limit") {
        await gotIt(host).click();
        await expect(chooseImage(host)).toBeVisible();
      } else {
        uploads.release();
        scans.release();
        await expect(
          host.getByRole("heading", { name: "Items (3)" }),
        ).toBeVisible();
        await expect(part(host, "receipt")).toBeHidden();
      }
    }
  });

  test("E2E-43: a failed first scan stays in view when an item arrives, and an open picker still works", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await join(guest, code, "Maya");
    await scan(host, UNSUPPORTED_PHOTO);
    await expect(failure(host)).toBeVisible();
    // With a photo, a guest has Receipt instead of the line about the host
    await expect(receiptButton(guest)).toHaveText(/Receipt\s*View photo/);
    await expect(guest.getByText(HOST_CAN_SCAN)).toHaveCount(0);
    await expect(scanCard(guest)).toHaveCount(0);

    const picker = await openPicker(host, takePhoto(host));
    await addItem(guest, "Fries");
    await expect(receiptButton(host)).toContainText("Couldn't read it");
    const receipt = part(host, "receipt");
    await expect(
      receipt.getByText("This image format isn't supported"),
    ).toBeVisible();
    await expect(chooseImage(host)).toBeEnabled();
    await expect(host.getByRole("button", { name: "Try Again" })).toHaveCount(
      0,
    );

    await picker.setFiles(RECEIPT_FIXTURE);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expectFolded(host);
  });

  test("E2E-44: opening a bill never flashes the wrong screen", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await join(guest, code, "Maya");
    const card = '[data-testid="scan-card"]';
    const hostSeen = await watchFor(host, [], [HOST_CAN_SCAN]);
    const guestSeen = await watchFor(guest, [card]);
    await host.reload();
    await guest.reload();
    await expectScanCard(host, 2);
    await expectGuestLine(guest, 2);
    expect(await hostSeen()).toEqual([]);
    expect(await guestSeen()).toEqual([]);

    await addItem(host, "Fries");
    await expectFolded(guest);
    for (const page of [host, guest]) {
      const seen = await watchFor(page, [card], [HOST_CAN_SCAN]);
      await page.reload();
      await expectFolded(page);
      expect(await seen()).toEqual([]);
    }
  });

  test("E2E-45: people can be added before and during the first scan", async ({
    open,
  }) => {
    const host = await open();
    const scans = await controlScans(host);
    await startBill(host);
    await openPeople(host);
    await expect(host.getByRole("group", { name: "People" })).toBeVisible();
    await addPerson(host, "Priya");
    await addPerson(host, "Theo");
    await expect(peopleButton(host)).toHaveText(/3 people\s*2 not joined yet/);
    await expectReady(host);

    // Nothing to claim yet: the only button on a name removes it
    await expect(chip(host, "Priya").getByRole("button")).toHaveCount(1);
    await expect(
      chip(host, "Priya").getByRole("button", { name: /not joined/ }),
    ).toHaveCount(0);
    await expect(part(host, "people")).not.toContainText("claim");
    await peopleButton(host).click();

    // Items arrive while a name is typed
    scans.hold();
    await scan(host, scans.photo);
    await expect(reading(host)).toBeVisible();
    await openPeople(host);
    await host.getByRole("button", { name: "+ Add person" }).click();
    await host.keyboard.type("Sa");
    scans.release();
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expect(nameInput(host)).toBeFocused();
    await host.keyboard.type("m");
    await expect(nameInput(host)).toHaveValue("Sam");
    await expect(part(host, "receipt")).toBeHidden();
    await part(host, "people").getByRole("button", { name: "Done" }).click();
    await expectFolded(host);

    // Now there is something to claim: tapping a name folds the people part
    await openPeople(host);
    await chip(host, "Priya")
      .getByRole("button", { name: /not joined/ })
      .click();
    const banner = host.getByTestId("claim-for-banner");
    await expect(banner).toContainText("Claiming for Priya");
    await expect(part(host, "people")).toBeHidden();
    const heading = host.getByRole("heading", { name: "Items (3)" });
    expect((await box(banner)).y).toBeLessThan((await box(heading)).y);
    await banner.getByRole("button", { name: "Done" }).click();

    // The name survives the last items going, too
    await openPeople(host);
    await host.getByRole("button", { name: "+ Add person" }).click();
    await host.keyboard.type("Sam");
    for (const name of ["Margherita Pizza", "Caesar Salad", "Lemonade"]) {
      await deleteItem(host, name);
      await expect(item(host, name)).toHaveCount(0);
    }
    await expectScanCard(host, 3);
    await expect(nameInput(host)).toHaveValue("Sam");
  });

  test("E2E-46: deleting every item brings the card back", async ({ open }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await join(guest, code, "Maya");

    // Without a photo
    await addItem(host, "Fries");
    await deleteItem(host, "Fries");
    await expectScanCard(host, 2);
    await expectReady(host);
    await expect(photoLink(host)).toHaveCount(0);
    await expectGuestLine(guest, 2);

    // With a photo
    await scan(host, RECEIPT_FIXTURE);
    await expectFolded(host);
    await openReceipt(host);
    await chooseImage(host).click();
    await expect(question(host)).toBeVisible();
    for (const name of ["Margherita Pizza", "Caesar Salad", "Lemonade"]) {
      await deleteItem(host, name);
      await expect(item(host, name)).toHaveCount(0);
    }
    await expectScanCard(host, 2);
    await expect(question(host)).toHaveCount(0);
    await expect(host.getByText("E2E Test Bistro")).toBeVisible();
    await expect(receiptButton(guest)).toHaveText(/Receipt\s*View photo/);
    await expect(guest.getByText(HOST_CAN_SCAN)).toHaveCount(0);
    await expect(scanCard(guest)).toHaveCount(0);
    for (const button of [photoLink(host), receiptButton(guest)]) {
      const page = button.page();
      await button.click();
      await expect(photo(page)).toBeVisible();
      await page.getByRole("button", { name: "Close" }).click();
      await expect(photo(page)).toHaveCount(0);
    }

    // The question is gone for good, and the next photo doesn't ask
    await addItem(guest, "Salad");
    await expectFolded(host);
    await openReceipt(host);
    await expect(question(host)).toHaveCount(0);
    await deleteItem(host, "Salad");
    await scan(host, RECEIPT_FIXTURE);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
  });

  test("E2E-47: the card shows a rescan when the last item goes", async ({
    open,
  }) => {
    const host = await open();
    const scans = await controlScans(host);
    await startBill(host);
    await addItem(host, "Fries");
    await openReceipt(host);
    scans.hold();
    scans.setAnswer(BLURRY);
    await rescan(host, scans.photo);
    await expect(
      part(host, "receipt").getByText("Analyzing receipt..."),
    ).toBeVisible();
    await deleteItem(host, "Fries");
    await expect(reading(host)).toBeVisible();
    scans.release();
    await expect(
      scanCard(host).getByText("The image is too blurry"),
    ).toBeVisible();
  });

  test("E2E-48: keyboard focus stays in the card, then moves to what replaces it", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const uploads = await controlUploads(host);
    const scans = await controlScans(host);
    const code = await startBill(host);
    await join(guest, code, "Maya");
    const pick = async (button: Locator) => {
      const fileChooser = host.waitForEvent("filechooser");
      await button.press("Enter");
      await (await fileChooser).setFiles(scans.photo);
    };

    // Uploading, reading, failed
    await host.keyboard.press("Tab");
    await chooseImage(host).focus();
    await host.keyboard.press("Shift+Tab");
    await expect(takePhoto(host)).toBeFocused();
    await expect(takePhoto(host)).toHaveCSS("outline-style", "solid");
    uploads.hold();
    scans.hold();
    scans.setAnswer(BLURRY);
    await pick(chooseImage(host));
    await expect(scanCard(host)).toBeFocused();
    uploads.release();
    await expect(reading(host)).toBeVisible();
    await expect(scanCard(host)).toBeFocused();
    scans.release();
    await expect(takePhoto(host)).toBeFocused();

    // Limit, Got it
    scans.setAnswer(LIMIT);
    await pick(takePhoto(host));
    await expect(gotIt(host)).toBeVisible();
    await expect(scanCard(host)).toBeFocused();
    await host.keyboard.press("Tab");
    await expect(gotIt(host)).toBeFocused();
    await host.keyboard.press("Enter");
    await expect(takePhoto(host)).toBeFocused();

    // A photo that can't be uploaded
    await host.route("**/api/storage/upload**", (route) => route.abort());
    await pick(takePhoto(host));
    await expect(uploadFailure(host)).toBeVisible();
    await expect(takePhoto(host)).toBeFocused();
    await host.unroute("**/api/storage/upload**");

    // The photo viewer, also when an item arrives meanwhile
    await photoLink(host).press("Enter");
    const close = host.getByRole("button", { name: "Close" });
    await close.press("Enter");
    await expect(photoLink(host)).toBeFocused();
    await host.keyboard.press("Enter");
    await close.focus();
    await addItem(guest, "Fries");
    await expect(receiptButton(host)).toBeVisible();
    await close.press("Enter");
    // The error has moved to the Receipt part, with its buttons
    await expect(
      host.getByRole("button", { name: "View original receipt" }),
    ).toBeFocused();

    // The last item goes (deleted in the host's other tab), and comes back
    const otherTab = await host.context().newPage();
    await otherTab.goto(host.url());
    await deleteItem(otherTab, "Fries");
    await expect(takePhoto(host)).toBeFocused();
    await expect(scanCard(host)).toBeVisible();
    await addItem(guest, "Fries");
    await expect(scanCard(host)).toHaveCount(0);
    await expect(
      part(host, "receipt").getByRole("button", { name: "Take Photo" }),
    ).toBeFocused();
    await deleteItem(otherTab, "Fries");
    await expect(scanCard(host)).toBeVisible();

    // Items arriving while reading
    scans.setAnswer(undefined);
    scans.hold();
    await pick(takePhoto(host));
    await expect(reading(host)).toBeVisible();
    await expect(scanCard(host)).toBeFocused();
    scans.release();
    await expect(receiptButton(host)).toBeFocused();
    await expectFolded(host);
  });

  test("E2E-49: the card fits a 320px screen in every state", async ({
    open,
  }) => {
    const host = await open(SMALL);
    const uploads = await controlUploads(host);
    const scans = await controlScans(host);
    await startBill(host);
    const expectFits = async () => {
      await expectNoSidewaysScroll(host);
      for (const button of await scanCard(host).getByRole("button").all()) {
        expect((await box(button)).height).toBeGreaterThanOrEqual(44);
      }
    };
    await expectReady(host);
    await expectFits();
    uploads.hold();
    scans.hold();
    await scan(host, scans.photo);
    await expectFits();
    uploads.release();
    await expect(reading(host)).toBeVisible();
    await expectFits();

    // All of a long message, although it has blank lines and no spaces
    const raw = `${"x".repeat(200)}\n\n${"y".repeat(280)} END`;
    scans.setAnswer({ error: "Failed to parse response", raw });
    scans.release();
    await expect(scanCard(host).getByText("OCR failed:")).toBeVisible();
    const hint = scanCard(host).getByText("Raw response:");
    await expect(hint).toContainText("x".repeat(200));
    await expect(hint).toContainText("END");
    for (const text of [scanCard(host), hint]) {
      expect(
        await text.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= el.clientHeight,
        ),
      ).toBe(true);
    }
    await expect(photoLink(host)).toBeVisible();
    await expectFits();

    scans.setAnswer(LIMIT);
    await scan(host, scans.photo);
    await expect(gotIt(host)).toBeVisible();
    await expectFits();
  });

  test("E2E-50: the scan is still in the card after a look at another tab", async ({
    open,
  }) => {
    const host = await open();
    const scans = await controlScans(host);
    await startBill(host);
    const visitTotals = async (meanwhile = () => {}) => {
      await host.getByRole("link", { name: "Totals" }).click();
      await expect(host).toHaveURL(/summary$/);
      meanwhile();
      await host.getByRole("link", { name: "Items" }).click();
    };
    scans.hold();
    scans.setAnswer(BLURRY);
    await scan(host, scans.photo);
    await expect(reading(host)).toBeVisible();
    await visitTotals();
    await expect(reading(host)).toBeVisible();
    scans.release();
    const message = scanCard(host).getByText("The image is too blurry");
    await expect(message).toBeVisible();
    await visitTotals();
    await expect(message).toBeVisible();

    // One that works meanwhile
    scans.setAnswer(undefined);
    scans.hold();
    await scan(host, scans.photo);
    await expect(reading(host)).toBeVisible();
    await visitTotals(scans.release);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expectFolded(host);
  });

  test("E2E-51: a first scan that can't save everything saves nothing, and says so in the card", async ({
    open,
  }) => {
    const host = await open();
    const scans = await controlScans(host);
    await startBill(host);
    // The items are fine, but the fee is over the limit
    scans.setAnswer({
      merchant: null,
      items: [{ name: "Soup", price: 7, quantity: 1 }],
      fees: [{ label: "Tax", amount: 200000 }],
    });
    await scan(host, scans.photo);
    await expect(
      scanCard(host).getByText("cannot exceed $100,000"),
    ).toBeVisible();
    await expect(announcement(host)).toContainText("cannot exceed $100,000");
    await expect(item(host, "Soup")).toHaveCount(0);
    await expect(takePhoto(host)).toBeEnabled();
  });
});
