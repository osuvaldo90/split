import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  test as base,
  expect,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";
import {
  openPeople,
  openReceipt,
  peopleButton,
  receiptButton,
  topRow,
} from "./items-top";

// The scan of this fixture is mocked, see convex/e2eReceipt.ts
const RECEIPT_FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "receipt.png",
);
// Rejected before the scan would call the API
const UNSUPPORTED_PHOTO = {
  name: "receipt.bmp",
  mimeType: "image/bmp",
  buffer: Buffer.from("BM not a receipt"),
};
type Photo = string | typeof UNSUPPORTED_PHOTO;

const PHONE = { width: 390, height: 844 };

/** Opens pages of different people, closed again after the test. */
const test = base.extend<{
  open: (options?: BrowserContextOptions) => Promise<Page>;
}>({
  open: async ({ browser }: { browser: Browser }, use) => {
    const contexts: Awaited<ReturnType<Browser["newContext"]>>[] = [];
    await use(async (options) => {
      const context = await browser.newContext({ viewport: PHONE, ...options });
      contexts.push(context);
      return context.newPage();
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
});

async function startBill(page: Page, name = "Dana") {
  await page.goto("/");
  await page.fill("input#name", name);
  await page.click('button:has-text("Start Bill")');
  await expectOpenLayout(page, 1);
  return page.url().match(/\/bill\/([A-Z0-9]{6})/)![1];
}

async function join(page: Page, code: string, name: string) {
  await page.goto(`/bill/${code}`);
  await page.fill("input#join-name", name);
  await page.click('button:has-text("Join Bill")');
  await expect(
    page.getByText("Who's Here").or(peopleButton(page)),
  ).toBeVisible();
}

function item(page: Page, name: string) {
  return page.locator(".rounded-lg").filter({ hasText: name });
}

async function addItem(page: Page, name: string) {
  await page.click('button:has-text("+ Add Item")');
  await page.fill('input[placeholder="Item name"]', name);
  await page.fill('input[inputmode="decimal"]', "10.00");
  await page.click('button:has-text("Save")');
  await expect(item(page, name)).toBeVisible();
}

async function deleteItem(page: Page, name: string) {
  await item(page, name).getByRole("button", { name: "Edit item" }).click();
  await page.getByRole("button", { name: "Delete item" }).click();
}

const nameInput = (page: Page) => page.getByLabel("Person's name");

async function addPerson(page: Page, name: string) {
  await page.getByRole("button", { name: "+ Add person" }).click();
  await nameInput(page).fill(name);
  await nameInput(page).press("Enter");
  await expect(chip(page, name)).toContainText("not joined yet");
  await part(page, "people").getByRole("button", { name: "Done" }).click();
}

function chip(page: Page, name: string) {
  return page.getByTestId("participant-chip").filter({ hasText: name });
}

function part(page: Page, name: "people" | "receipt") {
  return page.locator(`#${name}-part`);
}

const chooseImage = (page: Page) =>
  page.getByRole("button", { name: "Choose Image" });
const question = (page: Page) => page.getByTestId("replace-question");

/** Picks a photo on a bill without items. */
async function scan(page: Page, photo: Photo) {
  const fileChooser = page.waitForEvent("filechooser");
  await chooseImage(page).click();
  await (await fileChooser).setFiles(photo);
}

/** Picks a photo on a bill with items, answering the question with Replace. */
async function rescan(page: Page, photo: Photo) {
  await chooseImage(page).click();
  const fileChooser = page.waitForEvent("filechooser");
  await question(page).getByRole("button", { name: "Replace" }).click();
  await (await fileChooser).setFiles(photo);
}

async function expectOpenLayout(page: Page, people: number) {
  await expect(
    page.getByRole("heading", { name: `Who's Here (${people})` }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Receipt", exact: true }),
  ).toBeVisible();
  await expect(topRow(page)).toHaveCount(0);
}

async function expectFolded(page: Page) {
  await expect(topRow(page)).toBeVisible();
  await expect(page.getByText("Who's Here")).toHaveCount(0);
  await expect(peopleButton(page)).toHaveAttribute("aria-expanded", "false");
  await expect(part(page, "people")).toBeHidden();
  await expect(part(page, "receipt")).toBeHidden();
}

/** Holds photo uploads back until released, and counts them. */
async function controlUploads(page: Page) {
  let release = () => {};
  let gate = Promise.resolve();
  let count = 0;
  await page.route("**/api/storage/upload**", async (route) => {
    if (route.request().method() === "POST") {
      count++;
      await gate;
    }
    await route.continue();
  });
  return {
    count: () => count,
    hold() {
      gate = new Promise((resolve) => (release = resolve));
    },
    release: () => release(),
  };
}

test.describe("Folding the top of the Items tab", () => {
  test("E2E-24: an empty bill stays open and the first typed item folds it", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await expect(chooseImage(host)).toBeVisible();
    await join(guest, code, "Maya");
    await expectOpenLayout(host, 2);
    await expectOpenLayout(guest, 2);
    await expect(
      guest.getByText("The host can scan the receipt"),
    ).toBeVisible();

    // Typing an item folds nothing until it's saved
    await guest.click('button:has-text("+ Add Item")');
    await guest.fill('input[placeholder="Item name"]', "Fries");
    await expectOpenLayout(guest, 2);
    await guest.fill('input[inputmode="decimal"]', "8.00");
    await guest.click('button:has-text("Save")');

    await expectFolded(guest);
    await expectFolded(host);
    await expect(peopleButton(host)).toHaveText(/2 people\s*Dana, Maya/);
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
    await expect(
      host.getByRole("button", { name: "+ Add person" }),
    ).toBeVisible();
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

    // Opening the bill shows it folded right away: never the open layout, nor
    // a guest's row for the host
    await host.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { seen: string[] }).seen = seen;
      new MutationObserver(() => {
        const text = document.body?.textContent ?? "";
        for (const wrong of ["Who's Here", "View photo", "+ Add person"]) {
          if (text.includes(wrong)) seen.push(wrong);
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await host.reload();
    await expectFolded(host);
    expect(
      await host.evaluate(() => (window as unknown as { seen: string[] }).seen),
    ).toEqual([]);
  });

  test("E2E-26: deleting every item opens it again, and new items fold it again", async ({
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
    await expectOpenLayout(host, 2);
    await expectOpenLayout(guest, 2);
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
    await host.getByRole("button", { name: "+ Add person" }).click();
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

    await host.getByRole("button", { name: "Done" }).press("Enter");
    await expectFolded(host);
    await expect(peopleButton(host)).toBeFocused();

    // Opened later, Done only closes the form
    await openPeople(host);
    await addPerson(host, "Theo");
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "true");
    await expect(chip(host, "Theo")).toBeVisible();
    await expect(peopleButton(host)).toContainText("2 not joined yet");

    // With only the form open, the button closes it like Done
    await host.getByRole("button", { name: "+ Add person" }).click();
    await peopleButton(host).click();
    await expectFolded(host);
  });

  test("E2E-28: a confirmation that is open when items arrive is finished first", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await addPerson(host, "Jules");
    await join(guest, code, "Julie");
    await host.getByRole("button", { name: "Remove Julie from bill" }).click();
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

  test("E2E-31: a scan stays in view until it works or its message is dismissed", async ({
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
    const expectHeld = async (detail: string) => {
      await expect(receiptButton(host)).toHaveText(
        new RegExp(`Receipt\\s*${detail}`),
      );
      await expect(receiptButton(host)).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(receiptButton(host)).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await expect(part(host, "receipt")).toBeVisible();
    };
    await expectHeld("Reading\\.\\.\\.");
    await receiptButton(host).click({ force: true });
    await host.getByRole("link", { name: "Totals" }).click();
    await expect(host).toHaveURL(/summary$/);
    await host.getByRole("link", { name: "Items" }).click();
    await expectHeld("Reading\\.\\.\\.");
    uploads.release();

    // Failed: still there next to People, and after another tab
    const message = host.getByText("This image format isn't supported");
    await expect(message).toBeVisible();
    await expectHeld("Couldn't read it");
    await openPeople(host);
    await expect(message).toBeVisible();
    await host.getByRole("link", { name: "Totals" }).click();
    await expect(host).toHaveURL(/summary$/);
    await host.getByRole("link", { name: "Items" }).click();
    await expect(message).toBeVisible();
    await expectHeld("Couldn't read it");
    await expect(item(host, "Fries")).toBeVisible();
    // The guest only has the new photo to view
    await expectFolded(guest);
    await expect(receiptButton(guest)).toContainText("View photo");

    // Try Again: the buttons, with People folded, and the question once more
    await openPeople(host);
    await host.getByRole("button", { name: "Try Again" }).click();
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

  test("E2E-33: a photo that can't be uploaded leaves the buttons ready", async ({
    open,
  }) => {
    const host = await open();
    await startBill(host);
    await addItem(host, "Fries");
    await host.route("**/api/storage/upload**", (route) => route.abort());
    await openReceipt(host);
    await rescan(host, RECEIPT_FIXTURE);
    await expect(chooseImage(host)).toBeEnabled();
    await expect(receiptButton(host)).toHaveAttribute("aria-expanded", "true");
    await expect(receiptButton(host)).toContainText("Tap to scan");
    await expect(item(host, "Fries")).toBeVisible();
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

    // On a 360px phone the second lines are whole too
    await addPerson(host, "Jules");
    await openReceipt(host);
    await rescan(host, RECEIPT_FIXTURE);
    await expect(receiptButton(host)).toContainText("View or rescan");
    await host.setViewportSize({ width: 360, height: 640 });
    for (const text of ["1 not joined yet", "View or rescan"]) {
      expect(
        await topRow(host)
          .getByText(text)
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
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

    // Try Again
    await receiptButton(host).press("Enter");
    await rescan(host, UNSUPPORTED_PHOTO);
    await host.getByRole("button", { name: "Try Again" }).press("Enter");
    await expect(takePhoto).toBeFocused();
  });
});
