import { expect, type Locator, type Page } from "@playwright/test";
import {
  addItem,
  addPerson,
  chip,
  controlScans,
  controlUpdates,
  deleteItem,
  expectFolded,
  expectScanCard,
  expectWholeInWideFont,
  item,
  join,
  openPeople,
  openReceipt,
  part,
  peopleButton,
  receiptButton,
  rescan,
  startBill,
  test,
} from "./items-top";

// The host claims items for others, and what those people see of it

const HINT = "Tap a name to claim items for them.";
const HINT_ALONE = "Add someone, then tap their name to claim for them.";

const bar = (page: Page) => page.getByTestId("claim-for-banner");
const toast = (page: Page) => page.getByTestId("bill-toast");
const claimers = (page: Page, name: string) =>
  item(page, name).getByTestId("claimer-chips");
const nameButton = (page: Page, name: string) =>
  chip(page, name).locator("button[aria-pressed]");

/** The host starts claiming for someone from the folded screen. */
async function claimFor(page: Page, name: string) {
  await openPeople(page);
  await nameButton(page, name).click();
  await expect(bar(page)).toContainText(`Claiming for ${name}`);
}

async function done(page: Page) {
  await bar(page).getByRole("button", { name: "Done" }).click();
  await expect(bar(page)).toHaveCount(0);
}

/** Adds people the host expects; leaves People folded. */
async function addPeople(page: Page, ...names: string[]) {
  await openPeople(page);
  for (const name of names) await addPerson(page, name);
  await peopleButton(page).click();
}

async function takeSpot(page: Page, name: string) {
  await openPeople(page);
  await chip(page, name).getByRole("button").click();
  await page.getByRole("button", { name: "That's me" }).click();
  await expect(
    part(page, "people").getByText(name, { exact: true }),
  ).toHaveCount(0);
}

async function openTab(page: Page, name: string) {
  await page.getByRole("link", { name }).click();
}

const box = async (locator: Locator) => (await locator.boundingBox())!;

async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

const isWhole = (locator: Locator) =>
  locator.evaluate((el) => el.scrollWidth <= el.clientWidth);

/** Everything a page's pop-up says from now on. */
async function recordToasts(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { toasts: string[] }).toasts = seen;
    new MutationObserver(() => {
      const text = document
        .querySelector('[data-testid="bill-toast"]')
        ?.textContent?.trim();
      if (text && seen.at(-1) !== text) seen.push(text);
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  return () =>
    page.evaluate(() => (window as unknown as { toasts: string[] }).toasts);
}

test.describe("Claiming for others from the People box", () => {
  test("E2E-52: what the People box says, folded and opened, for host and guest", async ({
    open,
  }) => {
    const host = await open({ viewport: { width: 360, height: 740 } });
    const guest = await open();
    const code = await startBill(host);
    await addItem(host, "Fries");

    // A host who is alone
    await expect(peopleButton(host)).toHaveText(/1 person\s*Add people/);
    await openPeople(host);
    await expect(part(host, "people")).toContainText(HINT_ALONE);
    await expect(chip(host, "Dana").getByRole("button")).toHaveCount(0);
    await expect(peopleButton(host)).toHaveText(/1 person\s*Add people/);

    // With others, joined or not
    await addPerson(host, "Jules");
    await join(guest, code, "Maya");
    await expect(peopleButton(host)).toHaveText(/3 people\s*1 not joined yet/);
    await expect(part(host, "people")).toContainText(HINT);
    await expect(part(host, "people")).not.toContainText(HINT_ALONE);
    expect((await box(host.getByText(HINT))).y).toBeLessThan(
      (await box(chip(host, "Dana"))).y,
    );
    await expect(chip(host, "Dana")).toHaveText(/Dana\s*\(host\)/);
    await expect(chip(host, "Dana").getByRole("button")).toHaveCount(0);

    const people = part(host, "people");
    const buttons = {
      jules: people.getByRole("button", {
        name: "Claim items for Jules, not joined yet",
        exact: true,
      }),
      maya: people.getByRole("button", {
        name: "Claim items for Maya",
        exact: true,
      }),
      remove: people.getByRole("button", { name: "Remove Maya from bill" }),
      add: people.getByRole("button", { name: "+ Add person" }),
    };
    await expect(buttons.jules).toHaveAttribute("aria-pressed", "false");
    await expect(buttons.maya).toHaveAttribute("aria-pressed", "false");
    await expect(chip(host, "Jules")).toHaveCSS("border-style", "dashed");
    await expect(chip(host, "Maya")).toHaveCSS("border-style", "solid");
    // The chips are as small as a guest's, see E2E-63. Keyboard focus shows on each
    await buttons.jules.focus();
    for (const button of [buttons.jules, buttons.maya, buttons.remove]) {
      if (button !== buttons.jules) await button.focus();
      await host.keyboard.press("Shift+Tab");
      await host.keyboard.press("Tab");
      await expect(button).toBeFocused();
      // The ring around a name is a box of its own, clear of the text
      const ring = await button.evaluate((el, isName) => {
        const style = getComputedStyle(el, isName ? "::after" : null);
        return isName
          ? [style.borderTopStyle, style.borderTopWidth]
          : [style.outlineStyle, style.outlineWidth];
      }, button !== buttons.remove);
      expect(ring).toEqual(["solid", "2px"]);
    }

    // Folded again
    await peopleButton(host).click();
    await expectFolded(host);
    await expect(peopleButton(host)).toHaveText(/3 people\s*Claim for others/);
    await expectWholeInWideFont(host, "Claim for others");
    // It looks like the Receipt box's second line, also hovered. The waits are
    // for the color transition.
    const look = async (button: Locator, text: string) => {
      const line = button.getByText(text, { exact: true });
      const read = () =>
        line.evaluate((el) => {
          const { color, fontWeight, fontSize } = getComputedStyle(el);
          return { color, fontWeight, fontSize };
        });
      await host.mouse.move(0, 0);
      await host.waitForTimeout(300);
      const plain = await read();
      await button.hover();
      await host.waitForTimeout(300);
      return { plain, hovered: await read() };
    };
    expect(await look(peopleButton(host), "Claim for others")).toEqual(
      await look(receiptButton(host), "Tap to scan"),
    );

    // Nothing of this for the guest
    await expect(peopleButton(guest)).toHaveText(/3 people\s*1 not joined yet/);
    await openPeople(guest);
    await expect(part(guest, "people")).not.toContainText(/tap .* claim/i);
    await expect(part(guest, "people").getByRole("button")).toHaveCount(1);
    await chip(guest, "Jules").getByRole("button").click();
    await expect(guest.getByText("Are you Jules?")).toBeVisible();
  });

  test("E2E-63: the host's chips are as small as a guest's", async ({
    open,
  }) => {
    const phone = { viewport: { width: 390, height: 844 } };
    const host = await open(phone);
    const guest = await open(phone);
    const code = await startBill(host);
    await openPeople(host);
    for (const name of ["Jules", "Bea", "Cleo", "Ravi", "Ines"]) {
      await addPerson(host, name);
    }
    await join(guest, code, "Maya");
    await join(await open(), code, "Theo");
    await openPeople(guest);
    await expect(chip(guest, "Theo")).toBeVisible();
    await expect(chip(host, "Theo")).toBeVisible();

    const chips = (page: Page) =>
      page.getByTestId("participants").locator("> *");
    const rowGap = async (page: Page) => {
      const boxes = await Promise.all((await chips(page).all()).map(box));
      const first = boxes[0];
      const next = boxes.find((b) => b.y > first.y + first.height)!;
      const bottom = Math.max(
        ...boxes.filter((b) => b.y < next.y).map((b) => b.y + b.height),
      );
      return next.y - bottom;
    };
    const expectSmall = async () => {
      for (const name of ["Dana", "Maya", "Theo", "Jules"]) {
        const { height } = await box(chip(host, name));
        const guestHeight = (await box(chip(guest, name))).height;
        expect(Math.abs(height - guestHeight)).toBeLessThanOrEqual(2);
        expect(height).toBeLessThanOrEqual(28);
      }
      const add = host.getByRole("button", { name: "+ Add person" });
      expect((await box(add)).height).toBeLessThanOrEqual(28);
      expect(
        Math.abs(
          (await box(add)).height - (await box(chip(guest, "Jules"))).height,
        ),
      ).toBeLessThanOrEqual(2);
      expect(await rowGap(host)).toBeCloseTo(await rowGap(guest), 0);

      // No two things to tap overlap
      const buttons = await part(host, "people").getByRole("button").all();
      const areas = await Promise.all(buttons.map(box));
      areas.forEach((a, i) =>
        areas.slice(i + 1).forEach((b) => {
          const overlaps =
            a.x + a.width > b.x + 0.5 &&
            b.x + b.width > a.x + 0.5 &&
            a.y + a.height > b.y + 0.5 &&
            b.y + b.height > a.y + 0.5;
          expect(overlaps).toBe(false);
        }),
      );
    };
    await expectSmall();

    // Same with items, and choosing someone doesn't change the height
    await peopleButton(guest).click();
    await addItem(host, "Fries");
    await expectFolded(host);
    await openPeople(host);
    await openPeople(guest);
    await expectSmall();
    for (const name of ["Jules", "Maya"]) {
      const { height } = await box(chip(host, name));
      await nameButton(host, name).click();
      await expect(bar(host)).toContainText(`Claiming for ${name}`);
      await openPeople(host);
      await expect(nameButton(host, name)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect((await box(chip(host, name))).height).toBeCloseTo(height, 1);
      await expectSmall();
    }
  });

  test("E2E-53: the host claims and unclaims for someone who joined, changes person, and is done", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await addItem(host, "Fries");
    await addItem(host, "Salad");
    await join(guest, code, "Priya");
    await join(await open(), code, "Theo");
    await addPeople(host, "Jules");

    await claimFor(host, "Priya");
    await expectFolded(host);
    await expect(peopleButton(host)).toContainText("Claim for others");
    await expect(bar(host)).toContainText("Tap to claim or unclaim.");
    const heading = host.getByRole("heading", { name: "Items (2)" });
    const barBox = await box(bar(host));
    expect(barBox.y).toBeGreaterThan((await box(peopleButton(host))).y);
    expect(barBox.y).toBeLessThan((await box(heading)).y);
    for (const name of ["Change", "Done"]) {
      const button = bar(host).getByRole("button", { name });
      expect((await box(button)).height).toBeGreaterThanOrEqual(44);
    }

    // The guest has the fries already
    await item(guest, "Fries").click();
    await expect(claimers(host, "Fries")).toHaveText("Priya");
    await expect(item(host, "Salad")).toContainText("Tap to claim for Priya");
    await item(host, "Salad").click();
    await expect(claimers(host, "Salad")).toHaveText("Priya");
    await expect(item(guest, "Salad")).toHaveClass(/bg-blue-50/);
    await item(host, "Fries").click();
    await expect(item(host, "Fries")).toContainText("Tap to claim for Priya");
    // No x on the names
    await expect(item(host, "Salad").getByRole("button")).toHaveCount(1);

    // Change opens People with the current person marked and focused
    await openReceipt(host);
    await bar(host).getByRole("button", { name: "Change" }).press("Enter");
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "true");
    await expect(receiptButton(host)).toHaveAttribute("aria-expanded", "false");
    await expect(part(host, "people")).toContainText(HINT);
    await expect(nameButton(host, "Priya")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(nameButton(host, "Priya")).toBeFocused();
    await expect(nameButton(host, "Priya").locator("svg")).toHaveCount(1);
    await expect(nameButton(host, "Theo").locator("svg")).toHaveCount(0);

    // Also with People open already
    await bar(host).getByRole("button", { name: "Change" }).click();
    await expect(nameButton(host, "Priya")).toBeFocused();

    await nameButton(host, "Jules").click();
    await expectFolded(host);
    await expect(bar(host)).toContainText("Claiming for Jules");
    await expect(item(host, "Salad")).toContainText("Tap to split with Jules");
    await item(host, "Fries").click();
    await expect(claimers(host, "Fries")).toHaveText("Jules");

    // Done: taps are the host's own again, and focus stays on screen
    await bar(host).getByRole("button", { name: "Done" }).press("Enter");
    await expect(bar(host)).toHaveCount(0);
    await expect(peopleButton(host)).toBeFocused();
    await item(host, "Fries").click();
    await expect(claimers(host, "Fries")).toHaveText("JulesDana");

    // A tap on a name again stops too, and leaves People open
    await claimFor(host, "Theo");
    await openPeople(host);
    await nameButton(host, "Theo").click();
    await expect(bar(host)).toHaveCount(0);
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "true");

    // So does leaving the tab
    await nameButton(host, "Theo").click();
    await expect(bar(host)).toBeVisible();
    await openTab(host, "Totals");
    await openTab(host, "Items");
    await expectFolded(host);
    await expect(bar(host)).toHaveCount(0);
  });

  test("E2E-54: the bar stays pinned, and Change goes back up", async ({
    open,
  }) => {
    const host = await open({ viewport: { width: 390, height: 500 } });
    const code = await startBill(host);
    await join(await open(), code, "Priya");
    for (let i = 1; i <= 8; i++) await addItem(host, `Dish ${i}`);
    await claimFor(host, "Priya");
    await host.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await expect
      .poll(() => host.evaluate(() => window.scrollY))
      .toBeGreaterThan(200);

    const header = await box(host.locator(".sticky.top-0").first());
    const pinned = await box(bar(host));
    expect(pinned.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
    expect(pinned.y).toBeLessThan(header.y + header.height + 8);
    await item(host, "Dish 8").click();
    await expect(claimers(host, "Dish 8")).toHaveText("Priya");

    await bar(host).getByRole("button", { name: "Change" }).click();
    await expect.poll(() => host.evaluate(() => window.scrollY)).toBe(0);
    await expect(nameButton(host, "Priya")).toBeInViewport({ ratio: 1 });
    await expect(nameButton(host, "Priya")).toBeFocused();
  });

  test("E2E-55: claiming needs an item, and ends when the last one goes", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await join(guest, code, "Maya");
    await expect(peopleButton(host)).toHaveText(/2 people\s*Dana, Maya/);
    await openPeople(host);
    await addPerson(host, "Jules");
    await expect(part(host, "people")).not.toContainText(/claim/i);
    await expect(nameButton(host, "")).toHaveCount(0);
    await expect(
      part(host, "people").getByRole("button", { name: /^Remove / }),
    ).toHaveCount(2);
    await peopleButton(host).click();
    await expect(peopleButton(host)).toHaveText(/3 people\s*1 not joined yet/);

    await addItem(guest, "Fries");
    await expect(peopleButton(host)).toHaveText(/3 people\s*Claim for others/);
    await claimFor(host, "Maya");

    await deleteItem(host, "Fries");
    await expectScanCard(host, 3);
    await expect(bar(host)).toHaveCount(0);
    await openPeople(host);
    await expect(nameButton(host, "")).toHaveCount(0);

    // It doesn't start again with the next item
    await addItem(guest, "Salad");
    await expectFolded(host);
    await expect(bar(host)).toHaveCount(0);
    await expect(item(host, "Salad")).not.toContainText("for Maya");
    // Taps wait a moment when it ends by itself
    await expect(async () => {
      await item(host, "Salad").click();
      await expect(claimers(host, "Salad")).toHaveText("Dana", {
        timeout: 500,
      });
    }).toPass();
  });

  test("E2E-56: claiming carries on when the person joins, whatever their name", async ({
    open,
  }) => {
    const host = await open();
    const code = await startBill(host);
    await addItem(host, "Fries");
    await addItem(host, "Salad");
    await addPeople(host, "Jules", "Bea");

    // With the same name
    await claimFor(host, "Jules");
    await join(await open(), code, "Jules");
    await expect(toast(host)).toHaveText("Jules joined");
    await expect(bar(host)).toContainText("Claiming for Jules");
    await item(host, "Fries").click();
    await expect(claimers(host, "Fries")).toHaveText("Jules");

    // Through the spot picker, with another one
    await bar(host).getByRole("button", { name: "Change" }).click();
    await nameButton(host, "Bea").click();
    const guest = await open();
    await guest.goto(`/bill/${code}`);
    await guest.fill("input#join-name", "Beatrice");
    await guest
      .getByTestId("spot-picker")
      .getByRole("button", { name: "Bea" })
      .click();
    await guest.click('button:has-text("Join Bill")');
    await expect(bar(host)).toContainText("Claiming for Beatrice");
    await expect(item(host, "Salad")).toContainText(
      "Tap to claim for Beatrice",
    );
    await item(host, "Salad").click();
    await expect(claimers(host, "Salad")).toHaveText("Beatrice");
  });

  test("E2E-57: claiming switches to a guest who takes the spot, also for a tap already on its way", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const updates = await controlUpdates(host);
    const code = await startBill(host);
    await addItem(host, "Fries");
    await addItem(host, "Salad");
    await addItem(host, "Tea");
    await addPeople(host, "Jules", "Jay");
    await join(guest, code, "Julie");
    await expect(peopleButton(host)).toContainText("4 people");
    await claimFor(host, "Jules");

    // The host's page hasn't heard yet
    updates.hold();
    await takeSpot(guest, "Jules");
    await expect(bar(host)).toContainText("Claiming for Jules");
    await item(host, "Fries").click();
    await expect(claimers(guest, "Fries")).toHaveText("Julie");
    updates.release();
    await expect(bar(host)).toContainText("Claiming for Julie");
    await expect(item(host, "Salad")).toContainText("Tap to claim for Julie");
    await item(host, "Salad").click();
    await expect(claimers(host, "Salad")).toHaveText("Julie");
    await expect(claimers(host, "Fries")).toHaveText("Julie");

    // Their second spot
    await bar(host).getByRole("button", { name: "Change" }).click();
    await expect(nameButton(host, "Julie")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await nameButton(host, "Jay").click();
    await peopleButton(guest).click();
    await takeSpot(guest, "Jay");
    await expect(bar(host)).toContainText("Claiming for Julie");
    await item(host, "Tea").click();
    await expect(claimers(host, "Tea")).toHaveText("Julie");
  });

  test("E2E-58: when the person is removed, a tap meant for them never becomes the host's", async ({
    open,
  }) => {
    const host = await open();
    const code = await startBill(host);
    await addItem(host, "Fries");
    await addItem(host, "Salad");
    await join(await open(), code, "Priya");
    await join(await open(), code, "Theo");
    await join(await open(), code, "Sam");

    // The same host on a second page, whose updates can be held back. In its own
    // window, as a page in the background is slow to react.
    const second = await open({
      storageState: await host.context().storageState(),
    });
    const updates = await controlUpdates(second);
    // Everything that alerts is logged (src/lib/errorReporting.ts)
    const reports: string[] = [];
    second.on("console", (message) => {
      if (message.text().includes("Reporting error:")) {
        reports.push(message.text());
      }
    });
    await second.goto(`/bill/${code}`);

    const remove = async (name: string) => {
      await openPeople(host);
      await host
        .getByRole("button", { name: `Remove ${name} from bill` })
        .click();
      await host.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(chip(host, name)).toHaveCount(0);
      await peopleButton(host).click();
    };

    // Before the page hears of it: refused
    await claimFor(second, "Theo");
    updates.hold();
    await remove("Theo");
    await item(second, "Fries").click();
    // Long enough for the tap to reach the backend and come back
    await second.waitForTimeout(500);
    updates.release();
    await expect(bar(second)).toHaveCount(0);
    await expect(claimers(host, "Fries")).toHaveCount(0);

    // In the same instant the bar goes: nothing happens
    await claimFor(second, "Priya");
    await second.evaluate(() => {
      const card = (name: string) =>
        [...document.querySelectorAll<HTMLElement>(".rounded-lg")].find((el) =>
          el.textContent?.startsWith(name),
        )!;
      const seen = window as unknown as { tapped?: boolean };
      new MutationObserver((_, observer) => {
        if (document.querySelector('[data-testid="claim-for-banner"]')) return;
        observer.disconnect();
        card("Fries").click();
        seen.tapped = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await remove("Priya");
    await expect(bar(second)).toHaveCount(0);
    expect(
      await second.evaluate(
        () => (window as unknown as { tapped?: boolean }).tapped,
      ),
    ).toBe(true);
    // Past the moment that taps are ignored for
    await second.waitForTimeout(1500);

    // A press that began before that does nothing, however late it ends
    await claimFor(second, "Sam");
    const before = await box(item(second, "Salad"));
    await second.mouse.move(before.x + 20, before.y + 20);
    await second.mouse.down();
    await remove("Sam");
    await expect(bar(second)).toHaveCount(0);
    await second.waitForTimeout(1500);
    const after = await box(item(second, "Salad"));
    await second.mouse.move(after.x + 20, after.y + 20);
    await second.mouse.up();
    await second.waitForTimeout(500);
    await expect(claimers(host, "Fries")).toHaveCount(0);
    await expect(claimers(host, "Salad")).toHaveCount(0);

    // Then taps are the host's own
    await expect(item(second, "Fries")).toContainText("Tap to claim");
    await expect(item(second, "Fries")).not.toContainText("for Priya");
    await item(second, "Fries").click();
    await expect(claimers(host, "Fries")).toHaveText("Dana");
    expect(reports).toEqual([]);
  });
});

test.describe("What someone sees of claims made for them", () => {
  const line = (page: Page, name: string) =>
    item(page, name).getByText("Dana claimed this for you.");

  test("E2E-59: a line on the item, a pop-up and a line on Totals, until they undo it", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const other = await open();
    const code = await startBill(host);
    for (const name of ["Fries", "Salad", "Tea"]) await addItem(host, name);
    await join(guest, code, "Maya");
    await join(other, code, "Theo");
    await expect(toast(guest)).toHaveCount(0, { timeout: 10_000 });
    await item(guest, "Tea").click();
    await expect(claimers(host, "Tea")).toHaveText("Maya");
    const otherToasts = await recordToasts(other);

    await claimFor(host, "Maya");
    await item(host, "Salad").click();
    await expect(toast(guest)).toHaveText("Dana claimed Salad for you");
    await expect(item(guest, "Salad")).toContainText(
      "Dana claimed this for you. Tap to undo.",
    );
    expect((await box(line(guest, "Salad"))).y).toBeGreaterThan(
      (await box(claimers(guest, "Salad"))).y,
    );
    for (const page of [host, other]) {
      await expect(claimers(page, "Salad")).toHaveText("Maya");
      await expect(page.getByText("claimed this for you")).toHaveCount(0);
    }
    await expect(line(guest, "Tea")).toHaveCount(0);
    await expect(toast(guest)).toHaveCount(0, { timeout: 10_000 });

    // Only the item's own list on Totals says so
    await item(other, "Salad").click();
    await expect(claimers(guest, "Salad")).toHaveText("MayaTheo");
    for (const page of [guest, other]) await openTab(page, "Totals");
    await guest.getByRole("button", { name: "See your items" }).click();
    const row = guest.getByRole("listitem").filter({ hasText: "Salad" });
    await expect(row).toHaveText(
      /Salad\s*split with Theo\s*Dana claimed this for you/,
    );
    await expect(guest.getByText("Dana claimed this for you")).toHaveCount(1);
    await other.getByRole("button", { name: /^Maya/ }).click();
    await expect(other.getByText("split with Theo")).toBeVisible();
    await expect(other.getByText("claimed this for you")).toHaveCount(0);

    // Pop-ups show on any tab
    await item(host, "Fries").click();
    await expect(toast(guest)).toHaveText("Dana claimed Fries for you");

    // Nothing pops up for what's there when they open the bill
    await guest.reload();
    const guestToasts = await recordToasts(guest);
    await openTab(guest, "Items");
    await expect(line(guest, "Salad")).toBeVisible();
    await expect(line(guest, "Fries")).toBeVisible();

    // Undone, and claimed by themselves
    await item(guest, "Salad").click();
    await expect(claimers(guest, "Salad")).toHaveText("Theo");
    await item(guest, "Salad").click();
    await expect(claimers(guest, "Salad")).toHaveText("TheoMaya");
    await expect(line(guest, "Salad")).toHaveCount(0);
    expect(await guestToasts()).toEqual([]);
    expect(await otherToasts()).toEqual([]);
  });

  test("E2E-60: no pop-up for what comes with a spot, but the line is there", async ({
    open,
  }) => {
    const host = await open();
    const code = await startBill(host);
    await addItem(host, "Fries");
    await addItem(host, "Salad");
    await addPeople(host, "Jules", "Bea");
    await claimFor(host, "Jules");
    await item(host, "Fries").click();
    await expect(claimers(host, "Fries")).toHaveText("Jules");
    await bar(host).getByRole("button", { name: "Change" }).click();
    await nameButton(host, "Bea").click();
    await item(host, "Salad").click();
    await expect(claimers(host, "Salad")).toHaveText("Bea");

    // Joining as the person
    const jules = await open();
    await jules.goto(`/bill/${code}`);
    await expect(jules.getByTestId("spot-picker")).toBeVisible();
    const julesToasts = await recordToasts(jules);
    await jules.fill("input#join-name", "Jules");
    await jules.click('button:has-text("Join Bill")');
    await expect(line(jules, "Fries")).toBeVisible();

    // Taking the spot after joining
    const julie = await open();
    await join(julie, code, "Beatrice");
    const julieToasts = await recordToasts(julie);
    await takeSpot(julie, "Bea");
    await expect(line(julie, "Salad")).toBeVisible();

    // What the host claims from now on does pop up
    await expect(bar(host)).toContainText("Claiming for Beatrice");
    await item(host, "Fries").click();
    await expect(toast(julie).getByText("Fries")).toBeVisible({
      timeout: 10_000,
    });
    for (const toasts of [julesToasts, julieToasts]) {
      const claimed = (await toasts()).filter((t) => t.includes("claimed"));
      expect(claimed).toEqual(
        toasts === julieToasts ? ["Dana claimed Fries for you"] : [],
      );
    }
  });

  test("E2E-61: several in a row share a pop-up, that counts what is left", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    for (const name of ["Fries", "Salad", "Tea"]) await addItem(host, name);
    await join(guest, code, "Maya");
    await expect(toast(guest)).toHaveCount(0, { timeout: 10_000 });
    await claimFor(host, "Maya");

    await item(host, "Fries").click();
    await expect(toast(guest)).toHaveText("Dana claimed Fries for you");
    await item(host, "Salad").click();
    await expect(toast(guest)).toHaveText("Dana claimed 2 items for you");
    await item(host, "Tea").click();
    await expect(toast(guest)).toHaveText("Dana claimed 3 items for you");
    await item(host, "Tea").click();
    await expect(toast(guest)).toHaveText("Dana claimed 2 items for you");
    await item(host, "Fries").click();
    await expect(toast(guest)).toHaveText("Dana claimed Salad for you");
    await item(host, "Salad").click();
    await expect(toast(guest)).toHaveCount(0, { timeout: 1000 });

    // Other activity doesn't keep it up
    await item(host, "Salad").click();
    await expect(toast(guest)).toHaveText("Dana claimed Salad for you");
    const shownAt = Date.now();
    while ((await toast(guest).count()) > 0) {
      expect(Date.now() - shownAt).toBeLessThan(5000);
      await item(guest, "Tea").click();
      await guest.waitForTimeout(400);
    }

    // It waits for "joined" to finish, and starts again at 1
    await openTab(guest, "Tax & Tip");
    await join(await open(), code, "Jules");
    await expect(toast(guest)).toHaveText("Jules joined");
    await item(host, "Fries").click();
    await expect(claimers(host, "Fries")).toHaveText("Maya");
    await expect(toast(guest)).toHaveText("Jules joined");
    await expect(toast(guest)).toHaveText("Dana claimed Fries for you");
  });

  test("E2E-62: long names fit a 320px phone everywhere", async ({ open }) => {
    const small = { viewport: { width: 320, height: 640 } };
    const longHost = "H".repeat(100);
    const longGuest = "G".repeat(100);
    const longSpot = "S".repeat(100);
    const longItem = "I".repeat(200);
    const host = await open(small);
    const guest = await open(small);
    const code = await startBill(host, longHost);
    await addItem(host, "Fries");
    await addItem(host, "Tea");
    // Long items have no line break on a card today, so this one comes last
    await join(guest, code, longGuest);
    await expect(toast(guest)).toHaveCount(0, { timeout: 10_000 });

    await openPeople(host);
    await host.getByRole("button", { name: "+ Add person" }).click();
    await host.getByLabel("Person's name").fill(longSpot);
    await host.keyboard.press("Enter");
    await expect(chip(host, longSpot)).toBeVisible();
    await part(host, "people").getByRole("button", { name: "Done" }).click();
    for (const name of [longGuest, longSpot]) {
      expect(await isWhole(chip(host, name).getByTitle(name))).toBe(false);
      await expect(
        chip(host, name).getByRole("button", { name: /^Remove / }),
      ).toBeInViewport({ ratio: 1 });
    }
    const notJoined = chip(host, longSpot).getByText("not joined yet");
    await expect(notJoined).toBeInViewport({ ratio: 1 });
    await expectNoSidewaysScroll(host);

    await nameButton(host, longGuest).click();
    const text = bar(host).getByTitle(longGuest);
    expect(await isWhole(text)).toBe(false);
    // "Claiming for " and some of the name
    expect((await box(text)).width).toBeGreaterThan(115);
    for (const name of ["Change", "Done"]) {
      await expect(bar(host).getByRole("button", { name })).toBeInViewport({
        ratio: 1,
      });
    }
    await expectNoSidewaysScroll(host);

    const expectToastFits = async (whole: string[]) => {
      const pill = toast(guest).locator("> div");
      const { x, width, height } = await box(pill);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + width).toBeLessThanOrEqual(320);
      expect(height).toBeLessThan(40);
      for (const words of whole) {
        const part = pill.getByText(words, { exact: true });
        await expect(part).toBeInViewport({ ratio: 1 });
        expect(await isWhole(part)).toBe(true);
      }
    };
    await item(host, "Fries").click();
    await expect(toast(guest)).toContainText("claimed Fries for you");
    await expectToastFits(["claimed", "for you"]);
    await item(host, "Tea").click();
    await expect(toast(guest)).toContainText("claimed 2 items for you");
    await expectToastFits(["claimed 2 items for you"]);
    await expect(
      item(guest, "Fries").getByText(`${longHost} claimed this for you.`),
    ).toBeVisible();
    await expectNoSidewaysScroll(guest);

    await openTab(guest, "Totals");
    await guest.getByRole("button", { name: "See your items" }).click();
    await expect(
      guest.getByText(`${longHost} claimed this for you`),
    ).toHaveCount(2);
    await expectNoSidewaysScroll(guest);

    // A long item name in the pop-up, next to a long name
    await expect(toast(guest)).toHaveCount(0, { timeout: 10_000 });
    await done(host);
    await addItem(host, longItem);
    await claimFor(host, longGuest);
    await item(host, longItem).click({ position: { x: 20, y: 20 } });
    await expect(toast(guest)).toContainText("for you");
    await expectToastFits(["claimed", "for you"]);
    for (const name of [longHost, longItem]) {
      expect((await box(toast(guest).getByTitle(name))).width).toBeGreaterThan(
        40,
      );
    }
  });
});

test.describe("A scan that finishes while the host is claiming for someone", () => {
  const heading = (page: Page, count: number) =>
    page.getByRole("heading", { name: `Items (${count})` });
  const allClaimers = (page: Page) => page.getByTestId("claimer-chips");

  test("E2E-72: claiming carries on with the new items, without a tap meant for an old one", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const scans = await controlScans(host);
    const code = await startBill(host);
    await addItem(host, "Fries");
    await join(guest, code, "Maya");
    await claimFor(host, "Maya");
    await item(host, "Fries").click();
    await expect(claimers(guest, "Fries")).toHaveText("Maya");
    await expect(toast(guest)).toHaveCount(0, { timeout: 10_000 });
    const guestToasts = await recordToasts(guest);

    scans.hold();
    await openReceipt(host);
    await rescan(host, scans.photo);
    await expect(
      part(host, "receipt").getByText("Analyzing receipt..."),
    ).toBeVisible();
    // A tap in the same instant the new items appear
    await host.evaluate(() => {
      const seen = window as unknown as { tapped?: boolean };
      new MutationObserver((_, observer) => {
        const card = [
          ...document.querySelectorAll<HTMLElement>(".rounded-lg"),
        ].find((el) => el.textContent?.startsWith("Margherita Pizza"));
        if (!card) return;
        observer.disconnect();
        card.click();
        seen.tapped = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    scans.release();
    await expect(heading(host, 3)).toBeVisible();
    await expectFolded(host);
    expect(
      await host.evaluate(
        () => (window as unknown as { tapped?: boolean }).tapped,
      ),
    ).toBe(true);
    await expect(bar(host)).toContainText("Claiming for Maya");
    // Past the moment that taps are ignored for
    await host.waitForTimeout(1500);
    for (const page of [host, guest]) {
      await expect(allClaimers(page)).toHaveCount(0);
      await expect(page.getByText("claimed this for you")).toHaveCount(0);
    }
    expect(await guestToasts()).toEqual([]);

    // Then taps are for Maya, also right after a single item is added
    await expect(item(host, "Lemonade")).toContainText("Tap to claim for Maya");
    await item(host, "Lemonade").click();
    await expect(claimers(guest, "Lemonade")).toHaveText("Maya");
    await expect(allClaimers(host)).toHaveCount(1);
    await addItem(host, "Tea");
    await item(host, "Tea").click();
    await expect(claimers(guest, "Tea")).toHaveText("Maya");

    // After a reload, they are the host's own
    await host.reload();
    await expect(heading(host, 4)).toBeVisible();
    await expect(bar(host)).toHaveCount(0);
    await item(host, "Caesar Salad").click();
    await expect(claimers(guest, "Caesar Salad")).toHaveText("Dana");
  });

  test("E2E-73: a tap on an old item before the page hears of the scan claims nothing", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const updates = await controlUpdates(host);
    const scans = await controlScans(host);
    const reports: string[] = [];
    host.on("console", (message) => {
      if (message.text().includes("Reporting error:")) {
        reports.push(message.text());
      }
    });
    const code = await startBill(host);
    await addItem(host, "Fries");
    await addPeople(host, "Jules");
    await join(guest, code, "Julie");
    await expect(peopleButton(host)).toContainText("3 people");
    await claimFor(host, "Jules");
    scans.hold();
    await openReceipt(host);
    await rescan(host, scans.photo);
    await expect(
      part(host, "receipt").getByText("Analyzing receipt..."),
    ).toBeVisible();

    // Someone takes the spot meanwhile, too
    updates.hold();
    await takeSpot(guest, "Jules");
    scans.release();
    await expect(heading(guest, 3)).toBeVisible();
    await expect(heading(host, 1)).toBeVisible();
    await expect(bar(host)).toContainText("Claiming for Jules");
    await item(host, "Fries").click();
    // Long enough for the tap to reach the backend and come back
    await host.waitForTimeout(500);
    updates.release();
    await expect(heading(host, 3)).toBeVisible();
    await expect(bar(host)).toContainText("Claiming for Julie");
    await host.waitForTimeout(1500);
    for (const page of [host, guest]) {
      await expect(allClaimers(page)).toHaveCount(0);
    }
    expect(reports).toEqual([]);

    await item(host, "Lemonade").click();
    await expect(claimers(guest, "Lemonade")).toHaveText("Julie");
  });

  test("E2E-74: a scan that fails leaves claiming alone, and a receipt without items ends it", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const scans = await controlScans(host);
    const code = await startBill(host);
    await addItem(host, "Fries");
    await join(guest, code, "Maya");
    await claimFor(host, "Maya");

    scans.setAnswer({ error: "Not a receipt", rejection_reason: "blurry" });
    await openReceipt(host);
    await rescan(host, scans.photo);
    const blurry = part(host, "receipt").getByText("The image is too blurry");
    await expect(blurry).toBeVisible();
    await expect(bar(host)).toContainText("Claiming for Maya");
    await item(host, "Fries").click();
    await expect(claimers(guest, "Fries")).toHaveText("Maya");

    // Neither Change nor choosing someone closes the error
    await bar(host).getByRole("button", { name: "Change" }).click();
    await expect(nameButton(host, "Maya")).toBeFocused();
    await expect(blurry).toBeVisible();
    await nameButton(host, "Maya").click();
    await expect(bar(host)).toHaveCount(0);
    await nameButton(host, "Maya").click();
    await expect(bar(host)).toContainText("Claiming for Maya");
    await expect(blurry).toBeVisible();

    scans.setAnswer({ merchant: null, items: [], fees: [], discounts: [] });
    await rescan(host, scans.photo);
    await expectScanCard(host, 2);
    await expect(bar(host)).toHaveCount(0);
    await addItem(guest, "Salad");
    await expectFolded(host);
    await expect(bar(host)).toHaveCount(0);
    await expect(allClaimers(host)).toHaveCount(0);
  });
});
