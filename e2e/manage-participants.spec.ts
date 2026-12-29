import {
  test,
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import {
  controlUpdates,
  expectPeople,
  openPeople,
  peopleButton,
} from "./items-top";
import { codeBox, goToBillByCode, openCodeStep } from "./home-code";

async function createBill(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/");
  await page.fill("input#name", "Host");
  await page.click('button:has-text("Start Bill")');
  await expect(page).toHaveURL(/\/bill\/([A-Z0-9]{6})/);
  const code = page.url().match(/\/bill\/([A-Z0-9]{6})/)![1];
  await expectPeople(page, 1);
  await openPeople(page);
  return { context, page, code };
}

function chip(page: Page, name: string) {
  return page.getByTestId("participant-chip").filter({ hasText: name });
}

test.describe("Host manages participants", () => {
  test("host adds a person, a guest with that name takes them over", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      // Host adds Alice by name; she shows as not joined yet
      await host.page.click('button:has-text("+ Add person")');
      await host.page.fill('input[aria-label="Person\'s name"]', "Alice");
      await host.page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(chip(host.page, "Alice")).toContainText("not joined yet");
      await expectPeople(host.page, 2);

      // Adding the same name again is rejected
      await host.page.fill('input[aria-label="Person\'s name"]', "alice");
      await host.page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(host.page.locator("text=already taken")).toBeVisible();
      await host.page.click('button:has-text("Done")');

      // A guest joins as "alice" and silently becomes Alice
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      await guestPage.fill("input#join-name", "alice");
      await guestPage.click('button:has-text("Join Bill")');
      await expectPeople(guestPage, 2);

      // Host sees Alice as joined (label gone), still 2 people
      await expect(chip(host.page, "Alice")).not.toContainText(
        "not joined yet",
      );
      await expectPeople(host.page, 2);
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("host removes a guest, who is sent home with a message", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      // Host adds an item
      await host.page.click('button:has-text("+ Add Item")');
      await host.page.fill('input[placeholder="Item name"]', "Pizza");
      await host.page.fill('input[inputmode="decimal"]', "15.00");
      await host.page.click('button:has-text("Save")');
      await expect(host.page.locator("text=Pizza")).toBeVisible();

      // Guest joins and claims it
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      await guestPage.fill("input#join-name", "Bob");
      await guestPage.click('button:has-text("Join Bill")');
      const pizza = guestPage
        .locator(".rounded-lg")
        .filter({ hasText: "Pizza" })
        .filter({ hasText: "Tap to claim" });
      await pizza.click();
      await expect(
        host.page
          .locator(".rounded-lg")
          .filter({ hasText: "Pizza" })
          .getByTestId("claimer-chips"),
      ).toContainText("Bob");

      // The host has no remove button on their own chip
      await openPeople(host.page);
      await expect(
        host.page.getByRole("button", { name: "Remove Host from bill" }),
      ).toHaveCount(0);

      // Host removes Bob, cancelling once first
      await host.page
        .getByRole("button", { name: "Remove Bob from bill" })
        .click();
      await expect(
        host.page.locator("text=Remove Bob from this bill?"),
      ).toBeVisible();
      await host.page.getByRole("button", { name: "Cancel" }).click();
      await expect(chip(host.page, "Bob")).toBeVisible();

      await host.page
        .getByRole("button", { name: "Remove Bob from bill" })
        .click();
      await host.page
        .getByRole("button", { name: "Remove", exact: true })
        .click();

      // Bob is gone and the item is unclaimed again
      await expect(chip(host.page, "Bob")).toHaveCount(0);
      await expect(peopleButton(host.page)).toContainText("1 person");
      await expect(
        host.page.locator(".rounded-lg").filter({ hasText: "Pizza" }),
      ).toContainText("Tap to claim");

      // Bob lands on the home page with a message, and the bill is out of
      // his recent bills
      await expect(guestPage).toHaveURL("/");
      await expect(guestPage.getByRole("status")).toContainText(
        `The host removed you from bill ${host.code}`,
      );
      await expect(guestPage.locator("text=Recent Bills")).toHaveCount(0);

      // Opening the bill again asks him to join
      await guestPage.goto(`/bill/${host.code}`);
      await expect(guestPage.locator("text=Join this bill")).toBeVisible();
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("host claims items for a person who hasn't joined yet", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      // Host adds two items and Alice
      for (const [name, price] of [
        ["Pizza", "15.00"],
        ["Salad", "9.00"],
      ]) {
        await host.page.click('button:has-text("+ Add Item")');
        await host.page.fill('input[placeholder="Item name"]', name);
        await host.page.fill('input[inputmode="decimal"]', price);
        await host.page.click('button:has-text("Save")');
        await expect(host.page.locator(`text=${name}`)).toBeVisible();
      }
      await openPeople(host.page);
      await host.page.click('button:has-text("+ Add person")');
      await host.page.fill('input[aria-label="Person\'s name"]', "Alice");
      await host.page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(chip(host.page, "Alice")).toBeVisible();
      await host.page.getByRole("button", { name: "Done" }).click();

      // Host selects Alice: Claim-for mode starts
      const aliceToggle = chip(host.page, "Alice").locator(
        "button[aria-pressed]",
      );
      await aliceToggle.click();
      const banner = host.page
        .getByRole("status")
        .filter({ hasText: "Claiming for Alice" });
      await expect(banner).toBeVisible();

      // The people part folds by itself; opened again, Alice is selected
      await openPeople(host.page);
      await expect(aliceToggle).toHaveAttribute("aria-pressed", "true");

      // Tapping Pizza claims it for Alice, not the host
      const pizza = host.page
        .locator(".rounded-lg")
        .filter({ hasText: "Pizza" });
      await expect(pizza).toContainText("Tap to claim for Alice");
      await pizza.click();
      await expect(pizza.getByTestId("claimer-chips")).toHaveText("Alice");

      // Tapping Salad twice claims then unclaims it for Alice
      const salad = host.page
        .locator(".rounded-lg")
        .filter({ hasText: "Salad" });
      await salad.click();
      await expect(salad.getByTestId("claimer-chips")).toHaveText("Alice");
      await salad.click();
      await expect(salad.getByTestId("claimer-chips")).toHaveCount(0);

      // Done ends the mode; taps claim for the host again
      await banner.getByRole("button", { name: "Done" }).click();
      await expect(banner).toHaveCount(0);
      await expect(aliceToggle).toHaveAttribute("aria-pressed", "false");
      await expect(salad).toContainText("Tap to claim");
      await expect(salad).not.toContainText("for Alice");

      // Re-entering and tapping the chip again also ends it
      await aliceToggle.click();
      await expect(banner).toBeVisible();
      await openPeople(host.page);
      await aliceToggle.click();
      await expect(banner).toHaveCount(0);

      // Alice joins: the Pizza is already hers
      await aliceToggle.click();
      await expect(banner).toBeVisible();
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      await guestPage.fill("input#join-name", "Alice");
      await guestPage.click('button:has-text("Join Bill")');
      const guestPizza = guestPage
        .locator(".rounded-lg")
        .filter({ hasText: "Pizza" });
      await expect(guestPizza.getByTestId("claimer-chips")).toHaveText("Alice");
      await expect(guestPizza).toHaveClass(/bg-blue-50/);

      // The host's Claim-for mode carries on for her
      await openPeople(host.page);
      await expect(chip(host.page, "Alice")).not.toContainText(
        "not joined yet",
      );
      await expect(banner).toBeVisible();
      await expect(aliceToggle).toHaveAttribute("aria-pressed", "true");
      await expect(salad).toContainText("Tap to claim for Alice");
      await salad.click();
      await expect(salad.getByTestId("claimer-chips")).toHaveText("Alice");
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("Claim-for banner stays pinned below the header on a phone", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 667 },
    });
    const page = await context.newPage();

    try {
      await page.goto("/");
      await page.fill("input#name", "Host");
      await page.click('button:has-text("Start Bill")');
      await expectPeople(page, 1);

      // A list long enough to scroll
      for (let i = 1; i <= 12; i++) {
        await page.click('button:has-text("+ Add Item")');
        await page.fill('input[placeholder="Item name"]', `Dish ${i}`);
        await page.fill('input[inputmode="decimal"]', "5.00");
        await page.click('button:has-text("Save")');
        await expect(
          page.getByText(`Dish ${i}`, { exact: true }),
        ).toBeVisible();
      }

      await openPeople(page);
      await page.click('button:has-text("+ Add person")');
      await page.fill('input[aria-label="Person\'s name"]', "Alice");
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await expect(chip(page, "Alice")).toBeVisible();
      await page.getByRole("button", { name: "Done" }).click();
      await chip(page, "Alice").locator("button[aria-pressed]").click();

      const banner = page.getByTestId("claim-for-banner");
      await expect(banner).toBeVisible();

      // Scroll to the bottom of the list
      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThan(300);

      // The banner is still on screen, right below the sticky header
      await expect(banner).toBeInViewport();
      const header = page.locator(".sticky.top-0").first();
      const headerBox = (await header.boundingBox())!;
      const bannerBox = (await banner.boundingBox())!;
      expect(bannerBox.y).toBeGreaterThanOrEqual(
        headerBox.y + headerBox.height - 1,
      );
      expect(bannerBox.y).toBeLessThan(headerBox.y + headerBox.height + 8);

      // The last item can still be claimed for Alice from down here
      const last = page.locator(".rounded-lg").filter({ hasText: "Dish 12" });
      await last.click();
      await expect(last.getByTestId("claimer-chips")).toHaveText("Alice");

      // And Done is still tappable
      await banner.getByRole("button", { name: "Done" }).click();
      await expect(banner).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

test.describe("Taking a spot the host added under another spelling", () => {
  async function addPerson(page: Page, name: string) {
    await page.click('button:has-text("+ Add person")');
    await page.fill('input[aria-label="Person\'s name"]', name);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(chip(page, name)).toContainText("not joined yet");
    await page.getByRole("button", { name: "Done" }).click();
  }

  function item(page: Page, name: string) {
    return page.locator(".rounded-lg").filter({ hasText: name });
  }

  // Host adds items and claims them for someone they added
  async function addItemsFor(page: Page, person: string, items: string[]) {
    for (const name of items) {
      await page.click('button:has-text("+ Add Item")');
      await page.fill('input[placeholder="Item name"]', name);
      await page.fill('input[inputmode="decimal"]', "15.00");
      await page.click('button:has-text("Save")');
      await expect(item(page, name)).toContainText("Tap to claim");
    }
    await openPeople(page);
    await chip(page, person).locator("button[aria-pressed]").click();
    for (const name of items) {
      await item(page, name).click();
      await expect(item(page, name).getByTestId("claimer-chips")).toHaveText(
        person,
      );
    }
    await page
      .getByTestId("claim-for-banner")
      .getByRole("button", { name: "Done" })
      .click();
  }

  function spot(page: Page, name: string) {
    return page
      .getByTestId("spot-picker")
      .getByRole("button", { name, exact: true });
  }

  function joinToast(page: Page) {
    return page.locator(".fixed").filter({ hasText: "joined" });
  }

  test("guest picks their spot on the bill link and keeps their spelling", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      await addPerson(host.page, "Jon");
      await addItemsFor(host.page, "Jon", ["Pizza"]);

      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      const picker = guestPage.getByTestId("spot-picker");
      await expect(picker).toContainText("Did Host already add you?");
      await guestPage.fill("input#join-name", "John");
      await expect(spot(guestPage, "Jon")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await spot(guestPage, "Jon").click();
      await expect(spot(guestPage, "Jon")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(guestPage.locator("input#join-name")).toHaveValue("John");
      await expect(picker).toContainText(
        "You'll take Jon's spot, with any items claimed for it, and show up as John.",
      );
      await guestPage.click('button:has-text("Join Bill")');

      // The host is told John joined
      await expect(joinToast(host.page)).toContainText("John");

      // The Pizza is theirs, and nobody was added
      await expect(peopleButton(guestPage)).toContainText("2 people");
      const pizza = item(guestPage, "Pizza");
      await expect(pizza.getByTestId("claimer-chips")).toHaveText("John");
      await expect(pizza).toHaveClass(/bg-blue-50/);

      // The host sees John instead of Jon
      await expect(peopleButton(host.page)).toContainText("2 people");
      await openPeople(host.page);
      await expect(chip(host.page, "John")).toBeVisible();
      await expect(chip(host.page, "John")).not.toContainText("not joined yet");
      await expect(chip(host.page, "Jon")).toHaveCount(0);
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("picking fills in an empty name, unpicking clears it", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      await addPerson(host.page, "Jon");
      await addPerson(host.page, "Bea");

      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      const nameField = guestPage.locator("input#join-name");

      // Switching spots replaces the name that came with the first one
      await spot(guestPage, "Jon").click();
      await expect(nameField).toHaveValue("Jon");
      await expect(guestPage.getByTestId("spot-picker")).toContainText(
        "You'll take Jon's spot, with any items claimed for it.",
      );
      await spot(guestPage, "Bea").click();
      await expect(nameField).toHaveValue("Bea");
      await expect(spot(guestPage, "Jon")).toHaveAttribute(
        "aria-pressed",
        "false",
      );

      await spot(guestPage, "Bea").click();
      await expect(nameField).toHaveValue("");
      await expect(spot(guestPage, "Bea")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await expect(
        guestPage.getByRole("button", { name: "Join Bill" }),
      ).toBeDisabled();

      // Pick again and join with the host's spelling
      await spot(guestPage, "Jon").click();
      await guestPage.click('button:has-text("Join Bill")');
      await expectPeople(guestPage, 3);
      await openPeople(guestPage);
      await expect(chip(guestPage, "Jon")).not.toContainText("not joined yet");
      await expect(chip(guestPage, "Bea")).toContainText("not joined yet");
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("a brand new name adds a person and leaves the spot open", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      await addPerson(host.page, "Jon");

      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      await expect(spot(guestPage, "Jon")).toBeVisible();
      await guestPage.fill("input#join-name", "Maria");
      await guestPage.click('button:has-text("Join Bill")');

      await expectPeople(guestPage, 3);
      await expect(chip(host.page, "Maria")).toBeVisible();
      await expect(chip(host.page, "Maria")).not.toContainText(
        "not joined yet",
      );
      await expect(chip(host.page, "Jon")).toContainText("not joined yet");
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("typing the exact name selects the spot and takes it", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      await addPerson(host.page, "Jon");

      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      const nameField = guestPage.locator("input#join-name");
      await expect(spot(guestPage, "Jon")).toBeVisible();
      await nameField.fill("jon");
      await expect(spot(guestPage, "Jon")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(guestPage.getByTestId("spot-picker")).toContainText(
        "You'll take Jon's spot, with any items claimed for it, and show up as jon.",
      );

      // Unselecting clears the name, which would take the spot anyway
      await spot(guestPage, "Jon").click();
      await expect(nameField).toHaveValue("");

      await nameField.fill("jon");
      await guestPage.click('button:has-text("Join Bill")');
      await expectPeople(guestPage, 2);

      // The joiner's own casing is kept
      await expect(chip(host.page, "jon")).toContainText("jon");
      await expect(chip(host.page, "jon")).not.toContainText("not joined yet");
      await expectPeople(host.page, 2);
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("guest picks their spot on the join page after typing the code at home", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      await addPerson(host.page, "Jon");
      await addItemsFor(host.page, "Jon", ["Pizza"]);

      const guestPage = await guestContext.newPage();
      await guestPage.goto("/");
      await guestPage.fill("input#name", "John");
      await goToBillByCode(guestPage, host.code, "Host");
      await expect(guestPage.locator("input#join-name")).toHaveValue("John");
      await spot(guestPage, "Jon").click();
      await expect(spot(guestPage, "Jon")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // Going back home drops the pick
      await guestPage.goBack();
      await expect(guestPage).toHaveURL("/");
      await expect(guestPage.getByTestId("spot-picker")).toHaveCount(0);
      await guestPage.fill("input#name", "John");
      await goToBillByCode(guestPage, host.code, "Host");
      await expect(spot(guestPage, "Jon")).toHaveAttribute(
        "aria-pressed",
        "false",
      );

      await spot(guestPage, "Jon").click();
      await expect(guestPage.locator("input#join-name")).toHaveValue("John");
      await guestPage.click('button:has-text("Join Bill")');
      await expect(guestPage).toHaveURL(`/bill/${host.code}/items`);
      await expect(peopleButton(guestPage)).toContainText("2 people");
      await expect(
        item(guestPage, "Pizza").getByTestId("claimer-chips"),
      ).toHaveText("John");
      await openPeople(host.page);
      await expect(chip(host.page, "John")).toBeVisible();
      await expect(chip(host.page, "Jon")).toHaveCount(0);
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("a picked spot that disappears is reported before joining as new", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      await addPerson(host.page, "Jon");

      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      await guestPage.fill("input#join-name", "John");
      await spot(guestPage, "Jon").click();

      await host.page
        .getByRole("button", { name: "Remove Jon from bill" })
        .click();
      await host.page
        .getByRole("button", { name: "Remove", exact: true })
        .click();
      await expect(guestPage.getByTestId("spot-picker")).toHaveCount(0);

      // The first try says so; the next one joins as a new person
      await guestPage.click('button:has-text("Join Bill")');
      await expect(
        guestPage.locator("text=That spot was just taken or removed"),
      ).toBeVisible();
      await expectPeople(host.page, 1);
      await guestPage.click('button:has-text("Join Bill")');
      await expectPeople(guestPage, 2);
      await openPeople(guestPage);
      await expect(chip(guestPage, "John")).toBeVisible();
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("a typed name whose spot is taken at the same moment is reported too", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      await addPerson(host.page, "Jon");

      const guestPage = await guestContext.newPage();
      const updates = await controlUpdates(guestPage);
      await guestPage.goto(`/bill/${host.code}`);
      await expect(spot(guestPage, "Jon")).toBeVisible();
      await guestPage.fill("input#join-name", "Jon");

      updates.hold();
      await host.page
        .getByRole("button", { name: "Remove Jon from bill" })
        .click();
      await host.page
        .getByRole("button", { name: "Remove", exact: true })
        .click();
      await expectPeople(host.page, 1);

      await expect(spot(guestPage, "Jon")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await guestPage.click('button:has-text("Join Bill")');
      await expect(
        guestPage.locator("text=That spot was just taken or removed"),
      ).toBeVisible();
      await expectPeople(host.page, 1);

      // Once the spot is off their screen, they join as a new person
      updates.release();
      await expect(guestPage.getByTestId("spot-picker")).toHaveCount(0);
      await guestPage.click('button:has-text("Join Bill")');
      await expectPeople(guestPage, 2);
      await expect(chip(host.page, "Jon")).not.toContainText("not joined yet");
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("a guest who already joined takes over the spot meant for them", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      await addPerson(host.page, "Jon");
      await addItemsFor(host.page, "Jon", ["Pizza", "Salad"]);

      // John joins as a new person and claims the Pizza as well
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${host.code}`);
      await guestPage.fill("input#join-name", "John");
      await guestPage.click('button:has-text("Join Bill")');
      await expect(peopleButton(guestPage)).toContainText("3 people");
      const pizza = item(guestPage, "Pizza");
      const salad = item(guestPage, "Salad");
      await pizza.click();
      await expect(pizza.getByTestId("claimer-chips")).toHaveText("JonJohn");

      // The host is claiming for Jon when John takes over
      await openPeople(host.page);
      await chip(host.page, "Jon").locator("button[aria-pressed]").click();
      const banner = host.page.getByTestId("claim-for-banner");
      await expect(banner).toBeVisible();
      await expect(joinToast(host.page)).toHaveCount(0);

      // Cancelling once first
      await openPeople(guestPage);
      await expect(
        guestPage.locator("text=Did the host add you under another name?"),
      ).toBeVisible();
      await chip(guestPage, "Jon").getByRole("button").click();
      const question = guestPage.getByText("Are you Jon?");
      await expect(question).toContainText("You'll stay John.");
      await guestPage.getByRole("button", { name: "Cancel" }).click();
      await expect(question).toHaveCount(0);
      await expect(chip(guestPage, "Jon")).toBeVisible();

      await chip(guestPage, "Jon").getByRole("button").click();
      await guestPage.getByRole("button", { name: "That's me" }).click();

      // Jon is gone, both items are John's, the Pizza only once
      await expect(peopleButton(guestPage)).toContainText("2 people");
      await expect(question).toHaveCount(0);
      await expect(chip(guestPage, "Jon")).toHaveCount(0);
      await expect(pizza.getByTestId("claimer-chips")).toHaveText("John");
      await expect(salad.getByTestId("claimer-chips")).toHaveText("John");
      await expect(guestPage).toHaveURL(`/bill/${host.code}/items`);

      // The host's Claim-for mode carries on for John, with no "joined" toast
      await expect(peopleButton(host.page)).toContainText("2 people");
      await expect(banner).toContainText("Claiming for John");
      await expect(joinToast(host.page)).toHaveCount(0);
      const hostSalad = item(host.page, "Salad");
      await expect(hostSalad.getByTestId("claimer-chips")).toHaveText("John");
      await hostSalad.click();
      await expect(hostSalad).toContainText("Tap to claim for John");
      await hostSalad.click();
      await expect(hostSalad.getByTestId("claimer-chips")).toHaveText("John");

      // One share each on the Totals tab: both items in full
      await guestPage.getByRole("link", { name: "Totals" }).click();
      await expect(
        guestPage
          .getByRole("region", { name: "Your share so far" })
          .getByText("$30.00", { exact: true }),
      ).toHaveCount(2);
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("a guest is told when the spot they confirm is already gone", async ({
    browser,
  }) => {
    const host = await createBill(browser);
    const guestContext = await browser.newContext();

    try {
      await addPerson(host.page, "Jon");
      await addPerson(host.page, "Bea");

      const guestPage = await guestContext.newPage();
      const updates = await controlUpdates(guestPage);
      await guestPage.goto(`/bill/${host.code}`);
      await guestPage.fill("input#join-name", "John");
      await guestPage.click('button:has-text("Join Bill")');
      await expectPeople(guestPage, 4);
      await openPeople(guestPage);

      const error = guestPage.getByText("That spot was just taken or removed");

      // The host removes them while the guest's screen still offers the spot
      const confirmGoneSpot = async (name: string) => {
        updates.hold();
        await host.page
          .getByRole("button", { name: `Remove ${name} from bill` })
          .click();
        await host.page
          .getByRole("button", { name: "Remove", exact: true })
          .click();
        await expect(chip(host.page, name)).toHaveCount(0);

        await chip(guestPage, name).getByRole("button").click();
        await guestPage.getByRole("button", { name: "That's me" }).click();
        await expect(error).toHaveCount(1);

        // The message outlives the confirmation
        updates.release();
        await expect(chip(guestPage, name)).toHaveCount(0);
        await expect(guestPage.getByText(`Are you ${name}?`)).toHaveCount(0);
        await expect(error).toBeVisible();
      };

      // Tapping another spot clears it
      await confirmGoneSpot("Jon");
      await chip(guestPage, "Bea").getByRole("button").click();
      await expect(guestPage.getByText("Are you Bea?")).toBeVisible();
      await expect(error).toHaveCount(0);
      await guestPage.getByRole("button", { name: "Cancel" }).click();

      // With no spots left to tap, OK does
      await confirmGoneSpot("Bea");
      await guestPage.getByRole("button", { name: "OK", exact: true }).click();
      await expect(error).toHaveCount(0);
      await expectPeople(guestPage, 2);
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });

  test("a 100-character name fits the join screens on a 320px phone", async ({
    browser,
  }) => {
    const longName = "X".repeat(100);
    const host = await createBill(browser);
    const guestContext = await browser.newContext({
      viewport: { width: 320, height: 640 },
    });

    try {
      await addPerson(host.page, longName);

      const guestPage = await guestContext.newPage();
      const expectFits = async (part: Locator) => {
        const box = (await part.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(320);
        const overflow = await guestPage.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      };

      await guestPage.goto(`/bill/${host.code}`);
      await spot(guestPage, longName).click();
      await expect(guestPage.getByTestId("spot-picker")).toContainText(
        "You'll take",
      );
      await expectFits(spot(guestPage, longName));

      // The code step names the host, so this needs a bill hosted by them
      await host.page.goto("/");
      await host.page.fill("input#name", longName);
      await host.page.click('button:has-text("Start Bill")');
      await expect(host.page).toHaveURL(/\/bill\/[A-Z0-9]{6}/);
      const longHostCode = host.page.url().match(/\/bill\/([A-Z0-9]{6})/)![1];

      await guestPage.goto("/");
      await openCodeStep(guestPage);
      await codeBox(guestPage).fill(longHostCode);
      const found = guestPage.getByText(`Bill found, hosted by ${longName}.`);
      await expect(found).toBeVisible();
      await expectFits(found);
    } finally {
      await host.context.close();
      await guestContext.close();
    }
  });
});
