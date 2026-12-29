import { expect, type Locator, type Page } from "@playwright/test";
import {
  PHONE,
  UNSUPPORTED_PHOTO,
  addItem,
  addNameButton,
  addPerson,
  chip,
  controlMutations,
  controlScans,
  deleteItem,
  expectFolded,
  expectPeople,
  item,
  join,
  nameInput,
  openPeople,
  openReceipt,
  part,
  peopleButton,
  receiptButton,
  rescan,
  scanCard,
  startBill,
  test,
} from "./items-top";

// The host's name box under the names

const TOUCH = { viewport: PHONE, hasTouch: true };

const hint = (page: Page) =>
  page.getByText(
    "They can pick this name when they join, even if they spell it differently.",
  );
const taken = (page: Page) => page.getByText("That name is already taken");
const claimers = (page: Page, name: string) =>
  item(page, name).getByTestId("claimer-chips");
const box = async (locator: Locator) => (await locator.boundingBox())!;

async function expectOpen(page: Page) {
  await expect(peopleButton(page)).toHaveAttribute("aria-expanded", "true");
}

/** Counts how often the box loses focus from now on. */
async function countBlurs(page: Page) {
  await nameInput(page).evaluate((el) => {
    const counts = window as unknown as { blurs: number };
    counts.blurs = 0;
    el.addEventListener("blur", () => counts.blurs++);
  });
  return () =>
    page.evaluate(() => (window as unknown as { blurs: number }).blurs);
}

/** Leaves the box long enough for anything that would follow. */
async function settle(page: Page) {
  await page.waitForTimeout(300);
}

/**
 * The first item arrives while the host is in the empty box, which holds People
 * open.
 */
async function openHeldOpen(host: Page, guest: Page, ...people: string[]) {
  const code = await startBill(host);
  await join(guest, code, "Maya");
  await openPeople(host);
  for (const name of people) await addPerson(host, name);
  await nameInput(host).click();
  await addItem(guest, "Fries");
  await expect(item(host, "Fries")).toBeVisible();
  await expectOpen(host);
}

/** Deletes the only item, which only the host can. */
async function emptyBill(host: Page) {
  await deleteItem(host, "Fries");
  await expect(scanCard(host)).toBeVisible();
}

test.describe("The host's name box", () => {
  test("E2E-81: it is always there for the host, without focus, and never for a guest", async ({
    open,
  }) => {
    const host = await open({ viewport: { width: 320, height: 640 } });
    const guest = await open();
    const code = await startBill(host);
    await join(guest, code, "Maya");
    const expectBox = async () => {
      await expect(nameInput(host)).toBeVisible();
      await expect(nameInput(host)).toHaveValue("");
      await settle(host);
      await expect(nameInput(host)).not.toBeFocused();
      await expect(hint(host)).toHaveCount(0);
      await expect(addNameButton(host)).toHaveText("Add");
      await expect(addNameButton(host)).toBeDisabled();
      const buttons = part(host, "people").getByRole("button");
      await expect(buttons.filter({ hasText: /Add person|Done/ })).toHaveCount(
        0,
      );
      const names = await box(host.getByTestId("participants"));
      for (const control of [nameInput(host), addNameButton(host)]) {
        const { y, height } = await box(control);
        expect(height).toBeGreaterThanOrEqual(44);
        expect(y).toBeGreaterThanOrEqual(names.y + names.height);
      }
      const { size, overflow } = await nameInput(host).evaluate((el) => ({
        size: parseFloat(getComputedStyle(el).fontSize),
        overflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      }));
      expect(size).toBeGreaterThanOrEqual(16);
      expect(overflow).toBeLessThanOrEqual(0);
    };
    const expectNoBox = async () => {
      await expect(chip(guest, "Dana")).toBeVisible();
      await expect(guest.getByRole("textbox")).toHaveCount(0);
      await expect(
        guest.getByRole("button", { name: "Add", exact: true }),
      ).toHaveCount(0);
      await expect(hint(guest)).toHaveCount(0);
    };

    // Without items, and opened again
    await openPeople(host);
    await expectBox();
    await openPeople(guest);
    await expectNoBox();
    await peopleButton(host).click();
    await openPeople(host);
    await expectBox();

    // With items
    await peopleButton(guest).click();
    await addItem(guest, "Fries");
    await expectFolded(host);
    await openPeople(host);
    await expectBox();
    await openPeople(guest);
    await expectNoBox();

    // Opened by Change, which focuses the chosen name
    const maya = chip(host, "Maya").locator("button[aria-pressed]");
    await maya.click();
    await host.getByRole("button", { name: "Change" }).click();
    await expect(maya).toBeFocused();
    await expectBox();
  });

  test("E2E-82: people are added in a row, by tapping Add or with Enter, without leaving the box", async ({
    open,
  }) => {
    const host = await open(TOUCH);
    const mutations = await controlMutations(host);
    await startBill(host);
    await openPeople(host);
    const add = addNameButton(host);

    // Tapped without focus, gray Add doesn't give the box any
    await add.tap({ force: true });
    await settle(host);
    await expect(nameInput(host)).not.toBeFocused();

    await nameInput(host).tap();
    const blurs = await countBlurs(host);
    const expectReady = async () => {
      await expect(nameInput(host)).toHaveValue("");
      await expect(nameInput(host)).toBeFocused();
      await expect(add).toHaveText("Add");
      await expect(add).toBeDisabled();
    };
    await host.keyboard.type("Jules");
    await add.tap();
    await expect(chip(host, "Jules")).toContainText("not joined yet");
    await expectReady();
    await host.keyboard.type("  Bea ");
    await host.keyboard.press("Enter");
    await expect(chip(host, "Bea")).toBeVisible();
    await expectReady();

    // Gray Add does nothing, for spaces too, tapped or clicked
    await add.tap({ force: true });
    await add.click({ force: true });
    await host.keyboard.type("  ");
    await expect(add).toBeDisabled();
    await add.tap({ force: true });
    await expect(nameInput(host)).toHaveValue("  ");
    await expect(nameInput(host)).toBeFocused();
    await host.keyboard.press("Escape");

    // Again and again while it runs: added once
    mutations.hold();
    await host.keyboard.type("Cleo");
    await add.tap();
    await expect(add).toHaveText("Adding...");
    await expect(add).toBeDisabled();
    await expect(nameInput(host)).toBeEditable();
    await add.tap({ force: true });
    await host.keyboard.press("Enter");
    await settle(host);
    expect(mutations.heldCount()).toBe(1);
    mutations.release();
    await expectReady();
    await expect(taken(host)).toHaveCount(0);
    await expectPeople(host, 4);

    // What is typed meanwhile stays
    mutations.hold();
    await host.keyboard.type("Ravi");
    await host.keyboard.press("Enter");
    await expect(add).toHaveText("Adding...");
    await nameInput(host).fill("Ines");
    mutations.release();
    await expect(add).toHaveText("Add");
    await expect(chip(host, "Ravi")).toBeVisible();
    await expect(nameInput(host)).toHaveValue("Ines");
    expect(await blurs()).toBe(0);

    // Tapped without focus, Add adds, but doesn't bring up the keyboard
    await nameInput(host).blur();
    await add.tap();
    await expect(chip(host, "Ines")).toBeVisible();
    await expect(nameInput(host)).toHaveValue("");
    await settle(host);
    await expect(nameInput(host)).not.toBeFocused();
  });

  test("E2E-83: pressing Add with the keyboard moves on to the box", async ({
    open,
  }) => {
    const host = await open();
    const mutations = await controlMutations(host);
    await startBill(host);
    await openPeople(host);
    await nameInput(host).click();
    for (const [name, key] of [
      ["Jules", "Enter"],
      ["Bea", "Space"],
    ]) {
      await host.keyboard.type(name);
      await host.keyboard.press("Tab");
      await expect(addNameButton(host)).toBeFocused();
      mutations.hold();
      await host.keyboard.press(key);
      await expect(nameInput(host)).toBeFocused();
      await expect(nameInput(host)).toHaveValue(name);
      mutations.release();
      await expect(chip(host, name)).toBeVisible();
      await expect(nameInput(host)).toHaveValue("");
      await expect(nameInput(host)).toBeFocused();
    }
    await expectPeople(host, 3);
  });

  test("E2E-84: a taken name stays with its message, over a fold too, until the host clears it or leaves the tab", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await join(guest, code, "Maya");
    await openPeople(host);
    await expect(hint(host)).toHaveCount(0);
    await nameInput(host).click();
    await expect(hint(host)).toBeVisible();
    await host.keyboard.type("maya");
    await addNameButton(host).click();
    await expect(taken(host)).toBeVisible();
    await expect(nameInput(host)).toHaveValue("maya");
    await expect(nameInput(host)).toBeFocused();

    // Typing removes the message
    await host.keyboard.type("b");
    await expect(taken(host)).toHaveCount(0);
    await host.keyboard.press("Backspace");
    await host.keyboard.press("Enter");
    await expect(taken(host)).toBeVisible();

    // Folded and opened again
    const reopen = async () => {
      await openPeople(host);
      await expect(nameInput(host)).toHaveValue("maya");
      await expect(taken(host)).toBeVisible();
      await expect(hint(host)).toBeVisible();
      await settle(host);
      await expect(nameInput(host)).not.toBeFocused();
    };
    await peopleButton(host).click();
    await expect(part(host, "people")).toBeHidden();
    await reopen();

    // Folded, it doesn't open People when items arrive, or go and come back
    await peopleButton(host).click();
    await addItem(guest, "Fries");
    await expect(item(host, "Fries")).toBeVisible();
    await settle(host);
    await expectFolded(host);
    await emptyBill(host);
    await addItem(guest, "Salad");
    await expect(item(host, "Salad")).toBeVisible();
    await settle(host);
    await expectFolded(host);

    // Nor when a scan fails
    await openReceipt(host);
    await rescan(host, UNSUPPORTED_PHOTO);
    await expect(receiptButton(host)).toContainText("Couldn't read it");
    await settle(host);
    await expect(part(host, "people")).toBeHidden();
    await receiptButton(host).click();
    await expectFolded(host);
    // Folded by the receipt and by claiming for someone
    await reopen();
    await openReceipt(host);
    await expect(part(host, "people")).toBeHidden();
    await reopen();
    await chip(host, "Maya").locator("button[aria-pressed]").click();
    await expectFolded(host);
    await reopen();

    // Escape empties the box, and that's all
    await nameInput(host).click();
    await host.keyboard.press("Escape");
    await expect(nameInput(host)).toHaveValue("");
    await expect(taken(host)).toHaveCount(0);
    await expect(nameInput(host)).toBeFocused();
    await expect(hint(host)).toBeVisible();
    await expectOpen(host);
    await nameInput(host).blur();
    await expect(hint(host)).toHaveCount(0);
    await expectOpen(host);

    // Leaving the tab drops a name
    await nameInput(host).fill("Sam");
    await nameInput(host).blur();
    await expect(hint(host)).toBeVisible();
    for (const tab of ["Totals", "Tax & Tip"]) {
      await nameInput(host).fill("Sam");
      await host.getByRole("link", { name: tab }).click();
      await expect(nameInput(host)).toHaveCount(0);
      await host.getByRole("link", { name: "Items" }).click();
      await expectFolded(host);
      await openPeople(host);
      await expect(nameInput(host)).toHaveValue("");
    }
  });

  test("E2E-85: an add that is still running when People folds finishes", async ({
    open,
  }) => {
    const host = await open();
    const mutations = await controlMutations(host);
    await startBill(host);
    await openPeople(host);
    for (const [name, message] of [
      ["Jules", 0],
      ["jules", 1],
    ] as const) {
      mutations.hold();
      await nameInput(host).fill(name);
      await nameInput(host).press("Enter");
      await expect.poll(() => mutations.heldCount()).toBe(1);
      await peopleButton(host).click();
      await expect(part(host, "people")).toBeHidden();

      // Opened again meanwhile, it's still at it
      await openPeople(host);
      await expect(addNameButton(host)).toHaveText("Adding...");
      await expect(nameInput(host)).toHaveValue(name);
      await peopleButton(host).click();
      mutations.release();
      await settle(host);
      await expect(part(host, "people")).toBeHidden();
      await openPeople(host);
      await expect(nameInput(host)).toHaveValue(message ? name : "");
      await expect(taken(host)).toHaveCount(message);
      await expect(addNameButton(host)).toHaveText("Add");
      await expectPeople(host, 2);
    }
  });
});

test.describe("When People folds around the name box", () => {
  test("E2E-86: an empty box without focus lets it fold when items arrive", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await join(guest, code, "Maya");

    // Never focused
    await openPeople(host);
    await addItem(guest, "Fries");
    await expectFolded(host);

    // Focused before
    await emptyBill(host);
    await openPeople(host);
    await addPerson(host, "Jules");
    await nameInput(host).blur();
    await addItem(guest, "Fries");
    await expectFolded(host);

    // Held open by the focus. Another app has it for a while: the box is still
    // the page's focused element.
    await emptyBill(host);
    await openPeople(host);
    await nameInput(host).click();
    await addItem(guest, "Fries");
    await expect(item(host, "Fries")).toBeVisible();
    await nameInput(host).evaluate((el) => {
      el.dispatchEvent(new FocusEvent("blur"));
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await settle(host);
    await expectOpen(host);
    await expect(nameInput(host)).toBeFocused();
    await nameInput(host).blur();
    await expectFolded(host);

    // Held open by a name, until it is added
    await emptyBill(host);
    await openPeople(host);
    await nameInput(host).fill("Bea");
    await nameInput(host).blur();
    await addItem(guest, "Fries");
    await expect(item(host, "Fries")).toBeVisible();
    await settle(host);
    await expectOpen(host);
    await addNameButton(host).click();
    await expectFolded(host);
    await expect(peopleButton(host)).toContainText("4 people");

    // Opened with items there, an empty box folds nothing
    await openPeople(host);
    await nameInput(host).click();
    await nameInput(host).blur();
    await settle(host);
    await expectOpen(host);
  });

  test("E2E-87: the same after a scan that hit the limit", async ({ open }) => {
    const host = await open();
    const scans = await controlScans(host);
    scans.setAnswer({ error: "scan_limit", rejection_reason: "bill_limit" });
    await startBill(host);
    await addItem(host, "Fries");
    for (const name of ["Sam", ""]) {
      await openReceipt(host);
      await rescan(host, scans.photo);
      const gotIt = host.getByRole("button", { name: "Got it" });
      await expect(gotIt).toBeVisible();
      await openPeople(host);
      await nameInput(host).fill(name);
      await gotIt.click();
      await expect(gotIt).toHaveCount(0);
      if (name) {
        await settle(host);
        await expectOpen(host);
        await nameInput(host).press("Escape");
        await expectOpen(host);
        await nameInput(host).blur();
      }
      await expect(part(host, "people")).toBeHidden();
      await expect(part(host, "receipt")).toBeVisible();
      await receiptButton(host).click();
    }
  });

  test("E2E-91: people can be added next to a scan's error, and a rescan keeps a typed name", async ({
    open,
  }) => {
    const host = await open(TOUCH);
    const scans = await controlScans(host);
    await startBill(host);
    await addItem(host, "Fries");
    scans.setAnswer({ error: "Not a receipt", rejection_reason: "blurry" });
    await openReceipt(host);
    await rescan(host, scans.photo);
    const error = part(host, "receipt").getByText("The image is too blurry");
    await expect(error).toBeVisible();

    // Both parts are open, and adding leaves the error alone
    await openPeople(host);
    await settle(host);
    await expect(nameInput(host)).not.toBeFocused();
    await nameInput(host).tap();
    for (const name of ["Jules", "Bea"]) {
      await host.keyboard.type(name);
      await addNameButton(host).tap();
      await expect(chip(host, name)).toBeVisible();
      await expect(nameInput(host)).toHaveValue("");
      await expect(nameInput(host)).toBeFocused();
    }
    await expect(error).toBeVisible();
    await host.keyboard.type("jules");
    await host.keyboard.press("Enter");
    await expect(taken(host)).toBeVisible();
    await expect(error).toBeVisible();

    // The next scan works, and replaces the items under the open part
    scans.setAnswer(undefined);
    await rescan(host, scans.photo);
    await expect(
      host.getByRole("heading", { name: "Items (3)" }),
    ).toBeVisible();
    await expect(item(host, "Fries")).toHaveCount(0);
    await expect(part(host, "receipt")).toBeHidden();
    await settle(host);
    await expectOpen(host);
    await expect(nameInput(host)).toHaveValue("jules");
    await expect(taken(host)).toBeVisible();
    await expect(chip(host, "Bea")).toBeVisible();
  });

  for (const touch of [true, false]) {
    test(`E2E-88: a ${touch ? "tap" : "click"} that leaves the box lands where it was aimed`, async ({
      open,
    }) => {
      const press = (target: Locator) =>
        touch ? target.tap() : target.click({ delay: 150 });
      const guest = await open();
      const openHost = () => open(touch ? TOUCH : {});

      // The People button: folds once, and doesn't open again
      let host = await openHost();
      await openHeldOpen(host, guest);
      await press(peopleButton(host));
      await settle(host);
      await expectFolded(host);

      // Opened by the host: the hint goes only after the tap on the item
      await openPeople(host);
      await nameInput(host).click();
      await expect(hint(host)).toBeVisible();
      await press(item(host, "Fries"));
      await expect(claimers(host, "Fries")).toHaveText("Dana");
      await expect(hint(host)).toHaveCount(0);
      await expectOpen(host);

      // An item
      host = await openHost();
      await openHeldOpen(host, guest);
      await press(item(host, "Fries"));
      await expect(claimers(host, "Fries")).toHaveText("Dana");
      await expectFolded(host);

      // A name
      host = await openHost();
      await openHeldOpen(host, guest, "Jules");
      await press(chip(host, "Jules").locator("button[aria-pressed]"));
      await expect(host.getByTestId("claim-for-banner")).toContainText(
        "Claiming for Jules",
      );
      await expectFolded(host);

      // The x of a person
      host = await openHost();
      await openHeldOpen(host, guest, "Jules");
      await press(host.getByRole("button", { name: "Remove Jules from bill" }));
      const question = host.getByText("Remove Jules from this bill?");
      await expect(question).toBeVisible();
      await settle(host);
      await expect(question).toBeVisible();
      await press(host.getByRole("button", { name: "Remove", exact: true }));
      await expectFolded(host);
      await expectPeople(host, 2);
      await expect(nameInput(host)).toHaveCount(0);
    });
  }

  test("E2E-89: nothing moves during a press, also one that ends without a click", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    await openHeldOpen(host, guest);
    const fries = await box(item(host, "Fries"));
    await host.mouse.move(fries.x + 20, fries.y + 20);
    await host.mouse.down();
    await expect(nameInput(host)).not.toBeFocused();
    await settle(host);
    await expect(hint(host)).toBeVisible();
    await expectOpen(host);
    expect((await box(item(host, "Fries"))).y).toBe(fries.y);
    // Let go somewhere else
    const heading = await box(host.getByRole("heading", { name: "Items (1)" }));
    await host.mouse.move(heading.x + 5, heading.y + 5);
    await host.mouse.up();
    await expectFolded(host);
    await expect(claimers(host, "Fries")).toHaveCount(0);
  });

  test("E2E-90: focus goes to the People button after a confirmation, never to the box", async ({
    open,
  }) => {
    const host = await open();
    await startBill(host);
    const answer = async (name: string) => {
      await host
        .getByRole("button", { name: "Remove Jules from bill" })
        .click();
      await host.getByRole("button", { name, exact: true }).click();
      await expect(host.getByText("Remove Jules from")).toHaveCount(0);
      await expect(peopleButton(host)).toBeFocused();
      await expectOpen(host);
    };
    for (const hasItems of [false, true]) {
      if (hasItems) await addItem(host, "Fries");
      await openPeople(host);
      await addPerson(host, "Jules");
      await answer("Cancel");
      await answer("Remove");
      await expect(chip(host, "Jules")).toHaveCount(0);
    }
  });
});
