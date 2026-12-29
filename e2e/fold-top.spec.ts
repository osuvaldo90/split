import { expect, type Page } from "@playwright/test";
import {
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
  expectWholeInWideFont,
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
  startBill,
  test,
  topRow,
  UPLOAD_FAILURES,
} from "./items-top";

test.describe("Folding the top of the Items tab", () => {
  test("E2E-24: the first typed item brings the folded row", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await expect(chooseImage(host)).toBeVisible();
    await join(guest, code, "Maya");
    await expectScanCard(host, 2);
    await expectGuestLine(guest, 2);

    // Typing an item folds nothing until it's saved
    await guest.click('button:has-text("+ Add Item")');
    await guest.fill('input[placeholder="Item name"]', "Fries");
    await expectGuestLine(guest, 2);
    await guest.fill('input[inputmode="decimal"]', "8.00");
    await guest.click('button:has-text("Save")');

    await expectFolded(guest);
    await expectFolded(host);
    await expect(peopleButton(host)).toHaveText(/2 people\s*Claim for others/);
    await openPeople(host);
    await expect(peopleButton(host)).toHaveText(/2 people\s*Dana, Maya/);
    await peopleButton(host).click();
    await expectFolded(host);
    await expect(receiptButton(host)).toHaveText(/Receipt\s*Tap to scan/);
    await expect(receiptButton(host)).toHaveAttribute("aria-expanded", "false");

    // Without a photo, a guest has People alone at full width
    await expect(receiptButton(guest)).toHaveCount(0);
    const heading = (await guest
      .getByRole("heading", { name: "Items (1)" })
      .locator("..")
      .boundingBox())!;
    const people = (await peopleButton(guest).boundingBox())!;
    expect(people.width).toBeCloseTo(heading.width, 0);
  });

  test("E2E-25: the first scan folds it for host and guest, and each part opens and closes", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await join(guest, code, "Maya");
    await scan(host, RECEIPT_FIXTURE);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expectFolded(host);
    await expect(receiptButton(host)).toHaveAttribute("aria-expanded", "false");
    await expect(receiptButton(host)).toContainText("View or rescan");
    await expectFolded(guest);

    // Host: one at a time, and each button closes its own part
    await openPeople(host);
    await expect(host.getByRole("group", { name: "People" })).toBeVisible();
    await expect(nameInput(host)).toBeVisible();
    await openReceipt(host);
    await expect(host.getByRole("group", { name: "Receipt" })).toBeVisible();
    await expect(chooseImage(host)).toBeVisible();
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "false");
    await expect(part(host, "people")).toBeHidden();
    await openPeople(host);
    await expect(receiptButton(host)).toHaveAttribute("aria-expanded", "false");
    await expect(part(host, "receipt")).toBeHidden();
    await peopleButton(host).click();
    await expectFolded(host);
    await openReceipt(host);
    await receiptButton(host).click();
    await expectFolded(host);

    // Guest: People opens, Receipt goes straight to the photo
    await openPeople(guest);
    await expect(chip(guest, "Dana")).toBeVisible();
    await expect(receiptButton(guest)).toHaveText(/Receipt\s*View photo/);
    await expect(receiptButton(guest)).not.toHaveAttribute("aria-expanded");
    await expect(receiptButton(guest).locator("svg")).toHaveCount(1);
    await receiptButton(guest).click();
    await expect(guest.getByRole("img", { name: "Receipt" })).toBeVisible();
    await guest.getByRole("button", { name: "Close" }).click();
    await expect(guest.getByRole("img", { name: "Receipt" })).toHaveCount(0);
    await expect(peopleButton(guest)).toHaveAttribute("aria-expanded", "true");
    await peopleButton(guest).click();
    await expectFolded(guest);

    // Leaving the tab folds everything
    for (const page of [host, guest]) {
      await openPeople(page);
      await page.getByRole("link", { name: "Totals" }).click();
      await expect(page).toHaveURL(/summary$/);
      await page.getByRole("link", { name: "Items" }).click();
      await expectFolded(page);
    }

    // Opening the bill shows it folded right away: never the scan card,
    // nor a guest's row for the host, nor the open people part
    await host.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { seen: string[] }).seen = seen;
      new MutationObserver(() => {
        const text = document.body?.textContent ?? "";
        for (const wrong of ["Scan the receipt", "View photo"]) {
          if (text.includes(wrong)) seen.push(wrong);
        }
        const nameBox = '[aria-label="Person\'s name"]';
        if (document.querySelector(nameBox)) seen.push(nameBox);
      }).observe(document, { childList: true, subtree: true });
    });
    await host.reload();
    await expectFolded(host);
    expect(
      await host.evaluate(() => (window as unknown as { seen: string[] }).seen),
    ).toEqual([]);
  });

  test("E2E-26: deleting every item brings the card back, and new items fold it again", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await addItem(host, "Fries");
    await join(guest, code, "Maya");
    await expectFolded(guest);

    await openPeople(guest);
    await openReceipt(host);
    await chooseImage(host).click();
    await expect(question(host)).toBeVisible();
    await deleteItem(host, "Fries");
    await expectScanCard(host, 2);
    await expectGuestLine(guest, 2);
    // What's open stays open
    await expect(peopleButton(guest)).toHaveAttribute("aria-expanded", "true");
    // The question went with the item, and there is nothing to ask about
    await expect(question(host)).toHaveCount(0);

    // Folds even though both had a part open before
    await addItem(guest, "Salad");
    await expectFolded(guest);
    await expectFolded(host);
    await openReceipt(host);
    await expect(question(host)).toHaveCount(0);
  });

  test("E2E-27: the host can finish adding people while items arrive", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await join(guest, code, "Maya");
    await openPeople(host);
    await nameInput(host).click();
    await host.keyboard.type("Jul");

    await addItem(guest, "Fries");
    await expectFolded(guest);
    await expect(topRow(host)).toBeVisible();
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "true");
    await expect(part(host, "receipt")).toBeHidden();
    await expect(nameInput(host)).toBeFocused();
    await host.keyboard.type("es");
    await expect(nameInput(host)).toHaveValue("Jules");

    // Still open after adding someone, and after more items
    await host.keyboard.press("Enter");
    await expect(chip(host, "Jules")).toBeVisible();
    await expect(peopleButton(host)).toContainText("1 not joined yet");
    await addItem(guest, "Salad");
    await expect(
      host.getByRole("heading", { name: "Items (2)" }),
    ).toBeVisible();
    await host.keyboard.type("maya");
    await host.keyboard.press("Enter");
    await expect(host.getByText("already taken")).toBeVisible();

    // Once the box is empty and left, it folds
    await expect(nameInput(host)).toHaveValue("maya");
    await host.keyboard.press("Escape");
    await expect(nameInput(host)).toHaveValue("");
    await expect(nameInput(host)).toBeFocused();
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "true");
    await host.keyboard.press("Tab");
    await expectFolded(host);
    await expect(peopleButton(host)).toBeFocused();

    // Opened later, it stays open after adding, also when the box is left
    await openPeople(host);
    await addPerson(host, "Theo");
    await nameInput(host).blur();
    await expect(host.getByText("They can pick this name")).toHaveCount(0);
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "true");
    await expect(chip(host, "Theo")).toBeVisible();
    await expect(peopleButton(host)).toContainText("2 not joined yet");

    // One tap on the button folds it from an open, empty box
    await nameInput(host).click();
    await peopleButton(host).click();
    await expectFolded(host);
  });

  test("E2E-28: a confirmation that is open when items arrive is finished first", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await openPeople(host);
    await addPerson(host, "Jules");
    await join(guest, code, "Julie");
    await host.getByRole("button", { name: "Remove Julie from bill" }).click();
    await openPeople(guest);
    await chip(guest, "Jules").getByRole("button").click();

    await addItem(guest, "Fries");
    for (const [page, text] of [
      [host, "Remove Julie from this bill?"],
      [guest, "Are you Jules?"],
    ] as const) {
      await expect(topRow(page)).toBeVisible();
      await expect(page.getByText(text)).toBeVisible();
      await expect(peopleButton(page)).toHaveAttribute("aria-expanded", "true");
      // Its own button doesn't close it either
      await expect(peopleButton(page)).toHaveAttribute("aria-disabled", "true");
      await peopleButton(page).click({ force: true });
      await expect(page.getByText(text)).toBeVisible();
    }

    // The receipt can open next to it, and stays when People folds
    await openReceipt(host);
    await expect(host.getByText("Remove Julie from this bill?")).toBeVisible();
    await part(host, "people").getByRole("button", { name: "Cancel" }).click();
    await expect(part(host, "people")).toBeHidden();
    await expect(chooseImage(host)).toBeVisible();

    await guest.getByRole("button", { name: "That's me" }).click();
    await expectFolded(guest);
    await expect(peopleButton(guest)).toHaveText(/2 people\s*Dana, Julie/);
  });

  test("E2E-29: a guest takes a spot from the folded screen", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await openPeople(host);
    await addPerson(host, "Jules");
    await addItem(host, "Fries");

    // Claiming for someone folds the people part by itself
    await openPeople(host);
    await chip(host, "Jules")
      .getByRole("button", { name: /not joined/ })
      .click();
    const banner = host.getByTestId("claim-for-banner");
    await expect(banner).toContainText("Claiming for Jules");
    await expectFolded(host);
    await item(host, "Fries").click();
    await expect(item(host, "Fries").getByTestId("claimer-chips")).toHaveText(
      "Jules",
    );
    // Tapping them again to stop leaves it open
    await openPeople(host);
    await chip(host, "Jules")
      .getByRole("button", { name: /not joined/ })
      .click();
    await expect(banner).toHaveCount(0);
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "true");

    await join(guest, code, "Julie");
    await expectFolded(guest);
    await expect(peopleButton(guest)).toHaveText(/3 people\s*1 not joined yet/);
    await openPeople(guest);
    await chip(guest, "Jules").getByRole("button").click();
    await guest.getByRole("button", { name: "That's me" }).click();
    await expect(chip(guest, "Jules")).toHaveCount(0);
    await expect(peopleButton(guest)).toContainText("2 people");
    await expect(item(guest, "Fries").getByTestId("claimer-chips")).toHaveText(
      "Julie",
    );
  });
});

test.describe("Scanning again on a bill with items", () => {
  test("E2E-30: Cancel leaves items, claims and photo alone, Replace replaces them", async ({
    open,
  }) => {
    const host = await open();
    const uploads = await controlUploads(host);
    await startBill(host);
    // Nothing to ask about without items
    await scan(host, RECEIPT_FIXTURE);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expectFolded(host);
    expect(uploads.count()).toBe(1);
    await addItem(host, "Tiramisu");
    await item(host, "Tiramisu").click();
    const claims = host.getByTestId("claimer-chips");
    await expect(claims).toHaveText("Dana");

    const photoUrl = async () => {
      await host.getByRole("button", { name: "View original receipt" }).click();
      const image = host.getByRole("img", { name: "Receipt" });
      await expect(image).toBeVisible();
      const src = await image.getAttribute("src");
      await host.getByRole("button", { name: "Close" }).click();
      return src;
    };
    await openReceipt(host);
    const before = await photoUrl();

    let pickers = 0;
    const countPicker = () => pickers++;
    host.on("filechooser", countPicker);
    for (const name of ["Take Photo", "Choose Image"]) {
      await host.getByRole("button", { name }).click();
      await expect(question(host)).toContainText(
        "Replace all 4 items with the new receipt? Everyone's claims will be cleared.",
      );
      for (const answer of ["Cancel", "Replace"]) {
        const box = (await question(host)
          .getByRole("button", { name: answer })
          .boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
      await question(host).getByRole("button", { name: "Cancel" }).click();
      await expect(question(host)).toHaveCount(0);
    }
    // Folding the receipt drops the question as well
    await chooseImage(host).click();
    await receiptButton(host).click();
    await openReceipt(host);
    await expect(question(host)).toHaveCount(0);

    expect(pickers).toBe(0);
    expect(uploads.count()).toBe(1);
    host.off("filechooser", countPicker);
    await expect(
      host.getByRole("heading", { name: "Items (4)" }),
    ).toBeVisible();
    await expect(claims).toHaveText("Dana");
    expect(await photoUrl()).toBe(before);

    // The other photo button switches what Replace opens
    await chooseImage(host).click();
    await host.getByRole("button", { name: "Take Photo" }).click();
    const fileChooser = host.waitForEvent("filechooser");
    await question(host).getByRole("button", { name: "Replace" }).click();
    const camera = await fileChooser;
    expect(await camera.element().getAttribute("capture")).toBe("environment");
    await expect(question(host)).toHaveCount(0);
    await camera.setFiles(RECEIPT_FIXTURE);

    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expectFolded(host);
    await expect(item(host, "Tiramisu")).toHaveCount(0);
    await expect(claims).toHaveCount(0);
    expect(uploads.count()).toBe(2);
    await openReceipt(host);
    expect(await photoUrl()).not.toBe(before);
  });

  test("E2E-31: a scan stays in view until it works or its error is closed", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const uploads = await controlUploads(host);
    const code = await startBill(host);
    await addItem(host, "Fries");
    await join(guest, code, "Maya");

    await openReceipt(host);
    await chooseImage(host).click();
    await expect(question(host)).toContainText(
      "Replace this item with the new receipt? Everyone's claims will be cleared.",
    );
    uploads.hold();
    await rescan(host, UNSUPPORTED_PHOTO);

    // Uploading: neither button nor another tab gets rid of it
    const expectInView = async (detail: string) => {
      await expect(receiptButton(host)).toHaveText(
        new RegExp(`Receipt\\s*${detail}`),
      );
      await expect(receiptButton(host)).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(part(host, "receipt")).toBeVisible();
    };
    const expectHeld = async (detail: string) => {
      await expectInView(detail);
      await expect(receiptButton(host)).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    };
    await expectHeld("Reading\\.\\.\\.");
    await receiptButton(host).click({ force: true });
    await host.getByRole("link", { name: "Totals" }).click();
    await expect(host).toHaveURL(/summary$/);
    await host.getByRole("link", { name: "Items" }).click();
    await expectHeld("Reading\\.\\.\\.");
    uploads.release();

    // Failed: still there next to People, and after another tab
    const message = part(host, "receipt").getByText(
      "This image format isn't supported",
    );
    await expect(message).toBeVisible();
    await expectInView("Couldn't read it");
    await openPeople(host);
    await expect(message).toBeVisible();
    await host.getByRole("link", { name: "Totals" }).click();
    await expect(host).toHaveURL(/summary$/);
    await host.getByRole("link", { name: "Items" }).click();
    await expect(message).toBeVisible();
    await expectInView("Couldn't read it");
    await expect(item(host, "Fries")).toBeVisible();
    // The guest only has the new photo to view
    await expectFolded(guest);
    await expect(receiptButton(guest)).toContainText("View photo");

    // The receipt button closes it, and leaves People alone
    await openPeople(host);
    await expect(receiptButton(host)).not.toHaveAttribute("aria-disabled");
    await receiptButton(host).click();
    await expect(message).toHaveCount(0);
    await expect(part(host, "receipt")).toBeHidden();
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "true");
    await openReceipt(host);
    await expect(message).toHaveCount(0);
    await expect(part(host, "people")).toBeHidden();
    await rescan(host, RECEIPT_FIXTURE);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expectFolded(host);
    await expect(receiptButton(host)).toHaveAttribute("aria-expanded", "false");
  });

  test("E2E-32: items arriving during a first scan keep it in view", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const uploads = await controlUploads(host);
    const code = await startBill(host);
    await join(guest, code, "Maya");

    // The picker is still open when the first item folds the buttons away
    const fileChooser = host.waitForEvent("filechooser");
    await chooseImage(host).click();
    const picker = await fileChooser;
    await addItem(guest, "Fries");
    await expectFolded(host);
    uploads.hold();
    await picker.setFiles(RECEIPT_FIXTURE);
    await expect(receiptButton(host)).toContainText("Reading...");
    await expect(part(host, "receipt")).toBeVisible();
    await expectFolded(guest);

    // It works while the host is on another tab: folded on return
    await host.getByRole("link", { name: "Tax & Tip" }).click();
    uploads.release();
    await expect(host.locator('input[value="Sales Tax"]')).toBeVisible();
    await host.getByRole("link", { name: "Items" }).click();
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expectFolded(host);
  });

  test("E2E-33: a photo that can't be uploaded says so, until it's closed or the next one works", async ({
    open,
  }) => {
    const host = await open();
    const scans = await controlScans(host);
    await startBill(host);
    await addItem(host, "Fries");
    await item(host, "Fries").click();
    const claims = host.getByTestId("claimer-chips");
    await expect(claims).toHaveText("Dana");
    const receipt = part(host, "receipt");
    const title = receipt.getByText("The photo didn't upload");
    const blurry = receipt.getByText("The image is too blurry");

    // After a scan that failed, whose message doesn't come back
    scans.setAnswer({ error: "Not a receipt", rejection_reason: "blurry" });
    await openReceipt(host);
    await rescan(host, scans.photo);
    await expect(blurry).toBeVisible();
    const picker = host.waitForEvent("filechooser");
    await host.locator('input[type="file"]').last().dispatchEvent("click");
    await host.route("**/api/storage/upload**", UPLOAD_FAILURES[0]);
    await (await picker).setFiles(scans.photo);

    await expect(title).toBeVisible();
    await expect(blurry).toHaveCount(0);
    await expect(
      receipt.getByText("Check your connection and try again."),
    ).toBeVisible();
    await expect(receiptButton(host)).toHaveText(/Receipt\s*Didn't upload/);
    await expect(receiptButton(host)).toHaveAttribute("aria-expanded", "true");
    await expect(host.locator('p.sr-only[role="status"]')).toHaveText(
      "The photo didn't upload. Check your connection and try again.",
    );
    await expect(claims).toHaveText("Dana");
    await receiptButton(host).click();
    await expectFolded(host);
    await expect(receiptButton(host)).toContainText("View or rescan");
    await openReceipt(host);
    await expect(chooseImage(host)).toBeEnabled();
    await expect(title).toHaveCount(0);
    await expect(blurry).toHaveCount(0);
    await expect(item(host, "Fries")).toBeVisible();

    // Both messages are closed for good
    await host.reload();
    await expectFolded(host);
    await expect(receiptButton(host)).toContainText("View or rescan");
    expect(scans.count()).toBe(1);

    // A good one, with the usual question
    await openReceipt(host);
    await rescan(host, scans.photo);
    await expect(title).toBeVisible();
    await host.unroute("**/api/storage/upload**");
    scans.setAnswer(undefined);
    await rescan(host, scans.photo);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expectFolded(host);
    await expect(item(host, "Fries")).toHaveCount(0);
    await expect(claims).toHaveCount(0);
  });
});

test.describe("The folded row's buttons", () => {
  test("E2E-34: long names fit a 320px screen, with buttons big enough to tap", async ({
    open,
  }) => {
    const small = { viewport: { width: 320, height: 640 } };
    const host = await open(small);
    const guest = await open(small);
    const code = await startBill(host, "X".repeat(100));
    await join(guest, code, "Y".repeat(100));
    await addItem(host, "Fries");

    const expectFits = async (page: Page) => {
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    };
    for (const page of [host, guest]) {
      await expectFolded(page);
      for (const button of await topRow(page).getByRole("button").all()) {
        const box = (await button.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        // The first line is whole
        const title = button.locator("span span").first();
        expect(
          await title.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
      }
      await expectFits(page);
      await openPeople(page);
      await expectFits(page);
    }
    const [people, receipt] = await Promise.all(
      [peopleButton(host), receiptButton(host)].map((b) => b.boundingBox()),
    );
    expect(people!.width).toBeCloseTo(receipt!.width, 0);

    // The second lines are whole too
    await addPerson(host, "Jules");
    await openReceipt(host);
    await rescan(host, RECEIPT_FIXTURE);
    await expect(receiptButton(host)).toContainText("View or rescan");
    for (const width of [320, 360, 390]) {
      await host.setViewportSize({ width, height: 640 });
      await expectWholeInWideFont(host, "Claim for others");
      await expectWholeInWideFont(host, "View or rescan");
      await openPeople(host);
      await expectWholeInWideFont(host, "1 not joined yet");
      await peopleButton(host).click();
      await expectFolded(host);
    }
  });

  test("E2E-35: keyboard focus stays on screen when something folds or closes", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await scan(host, RECEIPT_FIXTURE);
    await expectFolded(host);
    await join(guest, code, "Maya");

    // The focused button is outlined
    await peopleButton(host).focus();
    await host.keyboard.press("Tab");
    await expect(receiptButton(host)).toBeFocused();
    expect(
      await receiptButton(host).evaluate(
        (el) => getComputedStyle(el).outlineStyle,
      ),
    ).toBe("solid");

    // Rescan question
    await host.keyboard.press("Enter");
    await chooseImage(host).press("Enter");
    await question(host).getByRole("button", { name: "Cancel" }).press("Enter");
    const takePhoto = host.getByRole("button", { name: "Take Photo" });
    await expect(takePhoto).toBeFocused();

    // Claim for
    await peopleButton(host).press("Enter");
    await addPerson(host, "Jules");
    await chip(host, "Jules")
      .getByRole("button", { name: /not joined/ })
      .press("Enter");
    await expectFolded(host);
    await expect(peopleButton(host)).toBeFocused();

    // The guest's photo
    await receiptButton(guest).press("Enter");
    await guest.getByRole("button", { name: "Close" }).press("Enter");
    await expect(receiptButton(guest)).toBeFocused();

    // Taking a spot
    await peopleButton(guest).press("Enter");
    await chip(guest, "Jules").getByRole("button").press("Enter");
    await guest.getByRole("button", { name: "That's me" }).press("Enter");
    await expect(chip(guest, "Jules")).toHaveCount(0);
    await expect(peopleButton(guest)).toBeFocused();

    // Closing an error
    await receiptButton(host).press("Enter");
    await rescan(host, UNSUPPORTED_PHOTO);
    await expect(receiptButton(host)).toContainText("Couldn't read it");
    await receiptButton(host).press("Enter");
    await expectFolded(host);
    await expect(receiptButton(host)).toBeFocused();
  });
});
