import {
  test,
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { openPeople, peopleButton } from "./items-top";

const PHONE = { width: 320, height: 568 };

/** Opens a phone-size page that fails the test on any browser error. */
async function openPhone(browser: Browser) {
  const context = await browser.newContext({ viewport: PHONE });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return { context, page, errors };
}

async function startBill(page: Page, name = "Dana") {
  await page.goto("/");
  await page.fill("input#name", name);
  await page.click('button:has-text("Start Bill")');
  await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);
  return page.url().match(/\/bill\/([A-Z0-9]{6})/)![1];
}

/** Joins a bill that has items; `people` counts everyone on it afterwards. */
async function joinBill(
  page: Page,
  code: string,
  name: string,
  people: number,
) {
  await page.goto(`/bill/${code}`);
  await page.fill("input#join-name", name);
  await page.click('button:has-text("Join Bill")');
  await expect(peopleButton(page)).toContainText(`${people} people`);
}

function item(page: Page, name: string) {
  return page.locator(".rounded-lg").filter({ hasText: name });
}

async function addItem(page: Page, name: string, price: string) {
  await page.click('button:has-text("+ Add Item")');
  await page.fill('input[placeholder="Item name"]', name);
  await page.fill('input[inputmode="decimal"]', price);
  await page.click('button:has-text("Save")');
  await expect(item(page, name)).toBeVisible();
}

async function claim(page: Page, itemName: string, as: string) {
  await item(page, itemName).getByText(itemName).click();
  await expect(item(page, itemName).getByTestId("claimer-chips")).toContainText(
    as,
  );
}

async function addFee(page: Page, amount: string) {
  await page.getByRole("button", { name: "+ Add fee" }).click();
  await expect(page.getByPlaceholder("Label")).toBeFocused();
  const input = page.getByRole("textbox", { name: "New fee amount" });
  await input.fill(amount);
  await input.blur();
}

async function openTab(page: Page, name: "Items" | "Tax & Tip" | "Totals") {
  await page.getByRole("link", { name }).click();
}

const tipBox = (page: Page) =>
  page.getByRole("textbox", { name: /^Tip in (percent|dollars)$/ });
const percent = (page: Page) =>
  page.getByRole("button", { name: "Percent (%)" });
const dollars = (page: Page) =>
  page.getByRole("button", { name: "Dollars ($)" });
const totalSwitch = (page: Page) =>
  page.getByRole("switch", { name: "Tip on total" });
/** The Tip card on Tax & Tip. */
const tipCard = (page: Page) =>
  page.locator(".rounded-lg").filter({
    has: page.getByRole("heading", { name: "Tip", exact: true }),
  });
/** The whole bill on either screen. */
const wholeBill = (page: Page) =>
  page.locator(".rounded-lg").filter({ hasText: /^Whole bill/ });

async function setTip(page: Page, value: string) {
  await tipBox(page).fill(value);
  await tipBox(page).blur();
}

/**
 * Counts the tips a page saves, and can hold back live data from the backend,
 * like a slow connection. Call it before the page opens.
 */
async function watchConnection(page: Page) {
  let holding = false;
  let tipSaves = 0;
  const held: (() => void)[] = [];
  await page.routeWebSocket(/\/sync$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      if (String(message).includes("sessions:updateTip")) tipSaves++;
      server.send(message);
    });
    server.onMessage((message) => {
      if (holding && JSON.parse(String(message)).type === "Transition") {
        held.push(() => ws.send(message));
      } else {
        ws.send(message);
      }
    });
  });
  return {
    tipSaves: () => tipSaves,
    hold() {
      holding = true;
    },
    /** Delivers what was held back, one message at a time. */
    async release() {
      while (held.length > 0) {
        held.shift()!();
        await page.waitForTimeout(100);
      }
      holding = false;
    },
  };
}

async function expectTall(...buttons: Locator[]) {
  for (const button of buttons) {
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("Totals and tip", () => {
  test("E2E-19: a guest sees the host set, change, clear and zero the tip live", async ({
    browser,
  }) => {
    const host = await openPhone(browser);
    const guest = await openPhone(browser);
    try {
      const code = await startBill(host.page);
      await addItem(host.page, "Pizza", "152.50");
      await openTab(host.page, "Tax & Tip");
      await addFee(host.page, "12.20");
      await joinBill(guest.page, code, "Maya", 2);
      await openTab(guest.page, "Tax & Tip");

      // Nobody has set it
      await expect(tipCard(host.page)).toContainText("Not set yet");
      await expect(tipCard(host.page)).toContainText("Enter 0 for no tip.");
      await expect(tipBox(host.page)).toHaveValue("");
      await expect(totalSwitch(host.page)).toHaveCount(0);
      await expect(tipCard(guest.page)).toHaveText(
        "Tip(set by host)Not set yet",
      );
      for (const page of [host.page, guest.page]) {
        await expect(wholeBill(page)).toContainText(
          "Whole bill before tip$164.70",
        );
        await expect(wholeBill(page)).toContainText("Tip:Not set yet");
      }

      // 20%, on the total (items, taxes & fees) by default
      await tipBox(host.page).fill("20");
      await expect(totalSwitch(host.page)).toBeChecked(); // While typing
      await expect(totalSwitch(host.page)).toHaveText("Tip on total");
      await tipBox(host.page).blur();
      await expect(tipCard(host.page)).toContainText("Tip total:$32.94");
      await expect(tipCard(guest.page)).toHaveText(
        "Tip(set by host)20% of totalTip total:$32.94",
      );
      await expect(wholeBill(guest.page)).toContainText("Whole bill$197.64");
      await expect(tipCard(guest.page).getByRole("button")).toHaveCount(0);
      await expect(tipCard(guest.page).getByRole("textbox")).toHaveCount(0);

      // The controls are big enough, equally wide, and fit the screen
      await expectTall(
        percent(host.page),
        dollars(host.page),
        totalSwitch(host.page),
      );
      const [percentBox, dollarsBox, inputBox] = await Promise.all(
        [percent(host.page), dollars(host.page), tipBox(host.page)].map(
          async (el) => (await el.boundingBox())!,
        ),
      );
      expect(percentBox.width).toBeCloseTo(dollarsBox.width, 1);
      expect(percentBox.y).toBe(dollarsBox.y);
      expect(inputBox.x + inputBox.width).toBeLessThan(percentBox.x);
      expect(Math.abs(inputBox.height - percentBox.height)).toBeLessThan(8);
      await expectNoHorizontalScroll(host.page);

      // Off: on the items subtotal, with the percentage kept
      await totalSwitch(host.page).click();
      await expect(totalSwitch(host.page)).not.toBeChecked();
      await expect(totalSwitch(host.page)).toHaveText("Tip on items subtotal");
      await expect(tipBox(host.page)).toHaveValue("20");
      await expect(tipCard(guest.page)).toHaveText(
        "Tip(set by host)20% of items subtotalTip total:$30.50",
      );
      await expect(wholeBill(guest.page)).toContainText("$195.20");

      // To dollars: cleared, which is not set
      await expect(percent(host.page)).toHaveAttribute("aria-pressed", "true");
      await dollars(host.page).click();
      await expect(dollars(host.page)).toHaveAttribute("aria-pressed", "true");
      await expect(percent(host.page)).toHaveAttribute("aria-pressed", "false");
      await expect(tipBox(host.page)).toHaveValue("");
      await expect(tipBox(host.page)).toHaveAccessibleName("Tip in dollars");
      await expect(tipCard(guest.page)).toContainText("Not set yet");
      await setTip(host.page, "25");
      await expect(tipBox(host.page)).toHaveValue("25.00");
      await expect(totalSwitch(host.page)).toHaveCount(0);
      await expect(tipCard(guest.page)).toHaveText(
        "Tip(set by host)Set amountTip total:$25.00",
      );
      await expect(wholeBill(guest.page)).toContainText("$189.70");

      // Tapping the side that is already on changes nothing
      await dollars(host.page).click();
      await expect(tipBox(host.page)).toHaveValue("25.00");

      // Back to %: cleared, and the switch is on again
      await percent(host.page).click();
      await expect(tipCard(guest.page)).toContainText("Not set yet");
      await setTip(host.page, "20");
      await expect(totalSwitch(host.page)).toBeChecked();
      await expect(tipCard(guest.page)).toContainText("$32.94");

      // Emptied, and text without a number in it: not set
      for (const text of ["", "."]) {
        await setTip(host.page, text);
        await expect(tipCard(guest.page)).toContainText("Not set yet");
        await expect(tipBox(host.page)).toHaveValue("");
        await expect(tipCard(host.page)).toContainText("Not set yet");
      }

      // 0: no tip
      await setTip(host.page, "0.0");
      await expect(tipBox(host.page)).toHaveValue("0");
      await expect(tipCard(host.page)).toHaveText("TipNo tip%$");
      await expect(tipCard(guest.page)).toHaveText("Tip(set by host)No tip");
      for (const page of [host.page, guest.page]) {
        await expect(wholeBill(page)).toContainText("Whole bill$164.70");
        await expect(wholeBill(page)).toContainText("Tip:No tip");
      }

      // Still there after a reload
      await host.page.reload();
      await expect(tipBox(host.page)).toHaveValue("0");
      await expect(tipBox(host.page)).not.toBeFocused();

      expect(host.errors).toEqual([]);
      expect(guest.errors).toEqual([]);
    } finally {
      await host.context.close();
      await guest.context.close();
    }
  });

  test("E2E-20: the tip box saves what the host left in it, and nothing else", async ({
    browser,
  }) => {
    const host = await openPhone(browser);
    const connection = await watchConnection(host.page);
    const guest = await openPhone(browser);
    try {
      const code = await startBill(host.page);
      await addItem(host.page, "Pizza", "100.00");
      await joinBill(guest.page, code, "Maya", 2);
      await openTab(guest.page, "Tax & Tip");
      await openTab(host.page, "Tax & Tip");

      // Leaving the box without editing saves nothing
      await tipBox(host.page).focus();
      await tipBox(host.page).blur();
      await setTip(host.page, "12");
      await expect(tipCard(guest.page)).toContainText("12% of total");
      await tipBox(host.page).focus();
      await tipBox(host.page).blur();
      await dollars(host.page).click();
      await expect(tipCard(guest.page)).toContainText("Not set yet");
      await percent(host.page).click();
      await percent(host.page).click(); // Already selected
      expect(connection.tipSaves()).toBe(3);

      // The host has the bill open twice. A box without edits follows the
      // other one; an edit that isn't saved yet is left alone.
      const second = await host.context.newPage();
      await second.goto(`/bill/${code}/taxtip`);
      await tipBox(host.page).focus();
      await setTip(second, "18");
      await expect(tipBox(host.page)).toHaveValue("18");
      await tipBox(host.page).fill("2");
      await dollars(second).click();
      await expect(tipCard(guest.page)).toContainText("Not set yet");
      await expect(tipBox(host.page)).toHaveValue("2");
      await tipBox(host.page).blur();
      await expect(tipCard(guest.page)).toContainText("2% of total");
      await expect(tipBox(second)).toHaveValue("2");
      await second.close();

      // On a slow connection: typed, straight on to $, then typed again. The
      // earlier saves arriving one by one never return to the box.
      connection.hold();
      await tipBox(host.page).fill("20");
      await dollars(host.page).click();
      await tipBox(host.page).pressSequentially("7");
      await expect(tipCard(guest.page)).toContainText("Not set yet");
      const seen: string[] = [];
      await host.page.exposeFunction("onTipBox", (v: string) => seen.push(v));
      await host.page.evaluate(() => {
        const { onTipBox } = window as unknown as {
          onTipBox: (value: string) => void;
        };
        const report = () => {
          const box = document.querySelector<HTMLInputElement>(
            'input[aria-label^="Tip in"]',
          );
          if (box) onTipBox(`${box.ariaLabel}: ${box.value}`);
          requestAnimationFrame(report);
        };
        report();
      });
      await connection.release();
      expect(new Set(seen)).toEqual(new Set(["Tip in dollars: 7"]));
      await expect(tipCard(guest.page)).toContainText("Not set yet");

      // Straight on to another tab, without a blur first (as on iPhones): saved
      await tipBox(host.page).focus();
      await host.page
        .getByRole("link", { name: "Totals" })
        .dispatchEvent("click");
      await expect(host.page).toHaveURL(`/bill/${code}/summary`);
      await expect(tipCard(guest.page)).toContainText(
        "Set amountTip total:$7.00",
      );

      // Rejected: the message, and the tip that is really saved
      await openTab(host.page, "Tax & Tip");
      await percent(host.page).click();
      await setTip(host.page, "15");
      await expect(tipCard(guest.page)).toContainText("15% of total");
      await setTip(host.page, "150");
      await expect(host.page.getByRole("alert")).toHaveText(
        "Tip percent cannot exceed 100%",
      );
      await expect(tipBox(host.page)).toHaveValue("15");
      await expect(tipCard(host.page)).toContainText("Tip total:$15.00");
      await tipBox(host.page).fill("16");
      await expect(host.page.getByRole("alert")).toHaveCount(0);
    } finally {
      await host.context.close();
      await guest.context.close();
    }
  });

  test("E2E-21: Totals says what is missing until the bill is final", async ({
    browser,
  }) => {
    const host = await openPhone(browser);
    const guest = await openPhone(browser);
    try {
      const code = await startBill(host.page);
      for (let i = 1; i <= 6; i++) {
        await addItem(host.page, `Dish ${i}`, "10.00");
      }
      await claim(host.page, "Dish 1", "Dana");
      await joinBill(guest.page, code, "Maya", 2);
      await openTab(host.page, "Tax & Tip");
      for (let i = 0; i < 4; i++) {
        await host.page.getByRole("button", { name: "+ Add fee" }).click();
        await expect(host.page.getByPlaceholder("Label")).toHaveCount(i + 1);
      }

      const hostNote = host.page
        .locator(".bg-yellow-50")
        .filter({ hasText: "Not final yet" });
      const guestNote = guest.page
        .locator(".bg-yellow-50")
        .filter({ hasText: "Not final yet" });
      await openTab(host.page, "Totals");
      await openTab(guest.page, "Totals");

      // Maya has claimed nothing
      const guestShare = guest.page.getByRole("region", {
        name: "Your share so far",
      });
      await expect(guestShare).toHaveText(
        "Your share so far$0.00You haven't claimed anything yet.Go to Items",
      );
      await expect(guestNote).toHaveText(
        "Not final yetTip not set yet, and 5 items are unclaimed.",
      );
      await expect(hostNote).toContainText("Tip not set, 5 items unclaimed.");
      await guest.page.getByRole("button", { name: "Go to Items" }).click();
      await expect(guest.page).toHaveURL(`/bill/${code}/items`);
      for (let i = 1; i <= 5; i++) {
        await claim(guest.page, `Dish ${i}`, "Maya");
      }
      await openTab(guest.page, "Totals");
      await expect(guestNote).toHaveText(
        "Not final yetTip not set yet, and 1 item is unclaimed.",
      );
      await expect(hostNote).toContainText("Tip not set, 1 item unclaimed.");
      await expect(wholeBill(guest.page)).toHaveText(
        "Whole bill$50.00 claimed so far, before tip$60.00",
      );

      // "Set tip" lands in the box, clear of the header and the tab bar
      await host.page.getByRole("button", { name: "Set tip" }).click();
      await expect(host.page).toHaveURL(`/bill/${code}/taxtip`);
      await expect(tipBox(host.page)).toBeFocused();
      await expect(tipBox(host.page)).toBeInViewport({ ratio: 1 });
      const box = (await tipBox(host.page).boundingBox())!;
      const nav = (await host.page.getByRole("navigation").boundingBox())!;
      const header = (await host.page.locator(".sticky").boundingBox())!;
      expect(box.y).toBeGreaterThan(header.y + header.height);
      expect(box.y + box.height).toBeLessThan(nav.y);

      // Only that once
      await host.page.reload();
      await expect(tipBox(host.page)).toBeVisible();
      await expect(tipBox(host.page)).not.toBeFocused();
      await openTab(host.page, "Totals");
      await openTab(host.page, "Tax & Tip");
      await expect(tipBox(host.page)).toBeVisible();
      await expect(tipBox(host.page)).not.toBeFocused();

      // Only the item is missing: anyone gets "See items"
      await setTip(host.page, "10");
      await expect(guestNote).toHaveText(
        "Not final yet1 item is unclaimed.See items",
      );
      await openTab(host.page, "Totals");
      await expect(hostNote).toHaveText(
        "Not final yet1 item is unclaimed.See items",
      );
      await hostNote.getByRole("button", { name: "See items" }).click();
      await expect(host.page).toHaveURL(`/bill/${code}/items`);

      // The last item makes it final, live on the guest's screen. The four
      // fees are $0.00 each, so they count as added.
      await claim(host.page, "Dish 6", "Dana");
      await expect(guestNote).toHaveCount(0);
      const share = guest.page.getByRole("region", {
        name: "Your share",
        exact: true,
      });
      await expect(share).toHaveText(
        "Your share$49.50Your items$45.00Taxes & Fees$0.00Tip$4.50See your items",
      );
      await expect(wholeBill(guest.page)).toHaveText(
        "Whole billAll claimed$66.00",
      );
      await openTab(host.page, "Tax & Tip");
      await expect(wholeBill(host.page)).toContainText("Whole bill$66.00");

      // Cleared again: only the tip is missing. 0 counts as set.
      await setTip(host.page, "");
      await expect(guestNote).toHaveText(
        "Not final yetThe host hasn't set the tip.",
      );
      await expect(wholeBill(guest.page)).toContainText(
        "All claimed, before tip",
      );
      await openTab(host.page, "Totals");
      await expect(hostNote).toHaveText(
        "Not final yetThe tip isn't set yet.Set tip",
      );
      await expectTall(hostNote.getByRole("button", { name: "Set tip" }));
      await openTab(host.page, "Tax & Tip");
      await setTip(host.page, "0");
      await expect(guestNote).toHaveCount(0);
      await expect(share.getByText("Tip").locator("..")).toHaveText(
        "TipNo tip",
      );

      expect(host.errors).toEqual([]);
      expect(guest.errors).toEqual([]);
    } finally {
      await host.context.close();
      await guest.context.close();
    }
  });

  test("E2E-22: opened rows show who shares an item, one person at a time", async ({
    browser,
  }) => {
    const host = await openPhone(browser);
    const guest = await openPhone(browser);
    try {
      const code = await startBill(host.page);
      await openPeople(host.page);
      await host.page.fill('input[aria-label="Person\'s name"]', "Jules");
      await host.page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(
        host.page.getByTestId("participant-chip").filter({ hasText: "Jules" }),
      ).toBeVisible();
      await expect(host.page.getByLabel("Person's name")).toHaveValue("");
      await addItem(host.page, "Nachos", "12.00");
      await addItem(host.page, "Soup", "7.00");
      await claim(host.page, "Nachos", "Dana");
      await joinBill(guest.page, code, "Maya", 3);
      await claim(guest.page, "Nachos", "Maya");
      await claim(guest.page, "Soup", "Maya");
      await openTab(guest.page, "Totals");

      const dana = guest.page.getByRole("button", { name: "Dana host $6.00" });
      const jules = guest.page.getByRole("button", {
        name: "Jules not joined $0.00",
      });
      const rows = guest.page
        .getByRole("region", { name: "Everyone else" })
        .getByRole("listitem");
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText("Dana");
      await expectTall(
        dana,
        jules,
        guest.page.getByRole("button", { name: "See your items" }),
      );

      // By keyboard, with a visible focus outline
      await guest.page.getByRole("button", { name: "See your items" }).focus();
      await guest.page.keyboard.press("Tab");
      await expect(dana).toBeFocused();
      await expect(dana).toHaveCSS("outline-style", "solid");
      await expect(dana).toHaveAttribute("aria-expanded", "false");
      await guest.page.keyboard.press("Enter");
      await expect(dana).toHaveAttribute("aria-expanded", "true");
      await expect(rows.first()).toContainText(
        "Nachossplit with Maya$6.00Taxes & FeesNone addedTipNot set yet",
      );

      // Opening Jules closes Dana; your own items are separate
      await guest.page.getByRole("button", { name: "See your items" }).click();
      await jules.click();
      await expect(dana).toHaveAttribute("aria-expanded", "false");
      await expect(rows.last()).toContainText("No items claimed yet");
      const hide = guest.page.getByRole("button", { name: "Hide your items" });
      await expect(hide).toHaveAttribute("aria-expanded", "true");
      const share = guest.page.getByRole("region", { name: "Your share" });
      await expect(share).toContainText("Nachossplit with Dana$6.00Soup$7.00");

      // The open person is removed: the row just goes away
      await openPeople(host.page);
      await host.page
        .getByRole("button", { name: "Remove Jules from bill" })
        .click();
      await host.page
        .getByRole("button", { name: "Remove", exact: true })
        .click();
      await expect(rows).toHaveCount(1);
      await hide.click();
      await expect(share).not.toContainText("Nachos");
      expect(guest.errors).toEqual([]);
    } finally {
      await host.context.close();
      await guest.context.close();
    }
  });

  test("E2E-23: a bill without items has nothing to split yet", async ({
    browser,
  }) => {
    const host = await openPhone(browser);
    try {
      const code = await startBill(host.page);
      // Not even with a fee and a tip saved
      await openTab(host.page, "Tax & Tip");
      await addFee(host.page, "5.00");
      await setTip(host.page, "20");
      await expect(tipCard(host.page)).toContainText("Tip on total");
      await expect(host.page.getByText("Tip total:")).toHaveCount(0);
      await expect(wholeBill(host.page)).toHaveCount(0);

      await openTab(host.page, "Totals");
      await expect(
        host.page.getByRole("heading", { name: "Nothing to split yet" }),
      ).toBeVisible();
      await expect(
        host.page.getByText(
          "Totals show up here once there are items on the bill.",
        ),
      ).toBeVisible();
      for (const text of ["Not final yet", "Your share", "Whole bill"]) {
        await expect(host.page.getByText(text)).toHaveCount(0);
      }
      const goToItems = host.page.getByRole("button", { name: "Go to Items" });
      await expectTall(goToItems);
      await goToItems.click();
      await expect(host.page).toHaveURL(`/bill/${code}/items`);
      expect(host.errors).toEqual([]);
    } finally {
      await host.context.close();
    }
  });
});
