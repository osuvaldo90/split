import { expect, type Locator, type Page } from "@playwright/test";
import {
  addItem,
  addPerson,
  chip,
  expectFolded,
  expectJoined,
  expectNotJoined,
  item,
  join,
  nameInput,
  notJoinedHeader,
  openPeople,
  part,
  peopleButton,
  startBill,
  test,
} from "./items-top";

// People who haven't joined, under their own header

const HEADER = "Not joined";
/** All text of a name whose person hasn't joined, with what is only read out. */
const spot = (name: string) => `${name}not joined`;

/** What is in the people part from top to bottom: names and the header. */
const rows = (page: Page) => page.getByTestId("participants").locator("> *");
const nameButton = (page: Page, name: string) =>
  chip(page, name).locator("button[aria-pressed]");
const bar = (page: Page) => page.getByTestId("claim-for-banner");
const box = async (locator: Locator) => (await locator.boundingBox())!;

/** Checks the header's look and its distance to the names around it. */
async function expectHeaderLook(page: Page, above: string, below: string) {
  const header = notJoinedHeader(page);
  await expect(header).toHaveCSS("font-size", "12px");
  // Same gray as in the Totals tab, Tailwind's gray-600
  const isGray600 = await header.evaluate((el) => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = "var(--color-gray-600)";
    const isSame = getComputedStyle(probe).color === getComputedStyle(el).color;
    probe.remove();
    return isSame;
  });
  expect(isGray600).toBe(true);
  const [line, last, first] = await Promise.all([
    box(header),
    box(chip(page, above)),
    box(chip(page, below)),
  ]);
  expect(line.y - (last.y + last.height)).toBeCloseTo(10, 0);
  expect(first.y - (line.y + line.height)).toBeCloseTo(4, 0);
}

/** Checks that nothing on someone's name shows that they haven't joined. */
async function expectWordsOnlyReadOut(page: Page, name: string) {
  const words = chip(page, name).getByText("not joined", { exact: true });
  await expect(words).toHaveCount(1);
  const { width, height } = await box(words);
  expect(Math.max(width, height)).toBeLessThanOrEqual(1);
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

test.describe("People who haven't joined", () => {
  test("E2E-92: they come last, under a header, for host and guest", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await openPeople(host);
    await expect(rows(host)).toHaveText(["Dana(host)"]);

    // Joined in between, so today's order alone would mix them
    await addPerson(host, "Priya");
    await join(guest, code, "Maya");
    await expectJoined(host, "Maya");
    await addPerson(host, "Jules");
    await join(await open(), code, "Theo");
    await expectJoined(host, "Theo");
    await addPerson(host, "Bea");
    await openPeople(guest);

    const expected = [
      "Dana(host)",
      "Maya",
      "Theo",
      HEADER,
      spot("Priya"),
      spot("Jules"),
      spot("Bea"),
    ];
    const expectGrouped = async () => {
      for (const page of [host, guest]) {
        await expect(rows(page)).toHaveText(expected);
        await expect(peopleButton(page)).toHaveText(/6 people\s*3 not joined$/);
        await expectHeaderLook(page, "Theo", "Priya");
        for (const name of ["Priya", "Jules", "Bea"]) {
          await expectWordsOnlyReadOut(page, name);
          await expect(chip(page, name)).toHaveCSS("border-style", "dashed");
        }
      }
      // A guest can tap those names, and hears which they are
      await expect(part(guest, "people").getByRole("button")).toHaveText([
        spot("Priya"),
        spot("Jules"),
        spot("Bea"),
      ]);
      await expect(
        part(guest, "people").getByRole("button", {
          name: /Jules.*not joined/,
        }),
      ).toBeVisible();
    };
    await expectGrouped();

    // The same with items, when the host can claim for them
    await nameInput(host).blur();
    await addItem(guest, "Fries");
    for (const page of [host, guest]) {
      await expectFolded(page);
      await openPeople(page);
    }
    await expectGrouped();
    for (const label of [
      "Claim items for Theo",
      "Claim items for Jules, not joined",
    ]) {
      await expect(
        host.getByRole("button", { name: label, exact: true }),
      ).toBeVisible();
    }

    // Totals keeps the order they were added or joined in
    for (const [page, other] of [
      [host, "Maya"],
      [guest, "Danahost"],
    ] as const) {
      await page.getByRole("link", { name: "Totals" }).click();
      const names = ["Priyanot joined", other, "Julesnot joined", "Theo"];
      if (page === guest) names.splice(0, 2, other, "Priyanot joined");
      await expect(
        page
          .getByRole("region", { name: "Everyone else" })
          .getByRole("listitem"),
      ).toHaveText([...names, "Beanot joined"].map((name) => `${name}$0.00`));
    }
  });

  test("E2E-93: no header once everyone joined", async ({ open }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await openPeople(host);
    await expect(notJoinedHeader(host)).toHaveCount(0);
    await addPerson(host, "Maya");
    await expect(rows(host)).toHaveText(["Dana(host)", HEADER, spot("Maya")]);

    await join(guest, code, "Maya");
    await openPeople(guest);
    for (const page of [host, guest]) {
      await expect(rows(page)).toHaveText(["Dana(host)", "Maya"]);
      await expect(peopleButton(page)).toHaveText(/2 people\s*Dana, Maya$/);
      await expect(page.getByText(/not joined/i)).toHaveCount(0);
    }
  });

  test("E2E-94: someone who joins moves up while People is open, and focus stays where it was", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const code = await startBill(host);
    await addItem(host, "Fries");
    await openPeople(host);
    for (const name of ["Priya", "Jules", "Bea"]) await addPerson(host, name);
    await join(guest, code, "Maya");
    await openPeople(guest);
    for (const page of [host, guest]) {
      await expect(rows(page)).toHaveText([
        "Dana(host)",
        "Maya",
        HEADER,
        spot("Priya"),
        spot("Jules"),
        spot("Bea"),
      ]);
    }

    // On the name of the person who joins. The guest is on another one.
    const jules = nameButton(host, "Jules");
    const guestBea = chip(guest, "Bea").getByRole("button");
    await jules.focus();
    await guestBea.focus();
    await join(await open(), code, "Jules");
    for (const page of [host, guest]) {
      await expect(rows(page)).toHaveText([
        "Dana(host)",
        "Jules",
        "Maya",
        HEADER,
        spot("Priya"),
        spot("Bea"),
      ]);
      await expect(peopleButton(page)).toHaveAttribute("aria-expanded", "true");
      await expect(peopleButton(page)).toContainText(/\b2 not joined$/);
    }
    await expect(jules).toBeFocused();
    await expect(jules).toHaveAccessibleName("Claim items for Jules");
    await expect(guestBea).toBeFocused();

    // On the names that make room, with another spelling
    const bea = nameButton(host, "Bea");
    await bea.focus();
    const late = await open();
    await late.goto(`/bill/${code}`);
    await late.fill("input#join-name", "Pri");
    await late
      .getByTestId("spot-picker")
      .getByRole("button", { name: "Priya", exact: true })
      .click();
    await late.click('button:has-text("Join Bill")');
    for (const page of [host, guest]) {
      await expect(rows(page)).toHaveText([
        "Dana(host)",
        "Pri",
        "Jules",
        "Maya",
        HEADER,
        spot("Bea"),
      ]);
    }
    await expect(bea).toBeFocused();
    await expect(guestBea).toBeFocused();
    // The keyboard carries on from there
    await host.keyboard.press("Tab");
    await expect(
      host.getByRole("button", { name: "Remove Bea from bill" }),
    ).toBeFocused();
  });

  test("E2E-95: the host is claiming for someone who joins while People is open", async ({
    open,
  }) => {
    const host = await open();
    const code = await startBill(host);
    await addItem(host, "Fries");
    await addItem(host, "Salad");
    await openPeople(host);
    for (const name of ["Priya", "Jules"]) await addPerson(host, name);
    const jules = nameButton(host, "Jules");
    await jules.click();
    await item(host, "Fries").click();
    await expect(item(host, "Fries").getByTestId("claimer-chips")).toHaveText(
      "Jules",
    );

    // Picked, they stay in their group, with the check mark
    await bar(host).getByRole("button", { name: "Change" }).press("Enter");
    const expectPicked = async () => {
      await expect(jules).toHaveAttribute("aria-pressed", "true");
      await expect(jules.locator("svg")).toHaveCount(1);
      await expect(jules).toBeFocused();
      await expect(bar(host)).toContainText("Claiming for Jules");
    };
    await expect(rows(host)).toHaveText([
      "Dana(host)",
      HEADER,
      spot("Priya"),
      spot("Jules"),
    ]);
    await expectNotJoined(host, "Jules");
    await expectPicked();
    await expect(jules).toHaveAccessibleName(
      "Claim items for Jules, not joined",
    );

    const guest = await open();
    await join(guest, code, "Jules");
    await expect(rows(host)).toHaveText([
      "Dana(host)",
      "Jules",
      HEADER,
      spot("Priya"),
    ]);
    await expectPicked();
    await expect(jules).toHaveAccessibleName("Claim items for Jules");
    await expect(peopleButton(host)).toHaveAttribute("aria-expanded", "true");

    // Taps on items are still for them
    await item(host, "Salad").click();
    for (const page of [host, guest]) {
      for (const name of ["Fries", "Salad"]) {
        await expect(item(page, name).getByTestId("claimer-chips")).toHaveText(
          "Jules",
        );
      }
    }
  });

  test("E2E-96: long names in both groups are cut and fit a 320px phone", async ({
    open,
  }) => {
    const small = { viewport: { width: 320, height: 640 } };
    const host = await open(small);
    const guest = await open(small);
    const longGuest = "G".repeat(100);
    const longSpot = "S".repeat(100);
    const code = await startBill(host);
    await join(guest, code, longGuest);
    await openPeople(host);
    await addPerson(host, longSpot);
    await addPerson(host, "Kim");
    await openPeople(guest);

    const expectFits = async () => {
      for (const page of [host, guest]) {
        for (const name of [longGuest, longSpot]) {
          const text = chip(page, name).getByText(name, { exact: true });
          await expect(text).toHaveCSS("text-overflow", "ellipsis");
          expect(
            await text.evaluate((el) => el.scrollWidth > el.clientWidth),
          ).toBe(true);
          await expect(chip(page, name)).toBeInViewport({ ratio: 1 });
        }
        await expect(notJoinedHeader(page)).toBeInViewport({ ratio: 1 });
        await expectNotJoined(page, "Kim");
        await expectNoSidewaysScroll(page);
      }
    };
    await expectFits();
    await nameInput(host).blur();
    await addItem(guest, "Fries");
    for (const page of [host, guest]) {
      await expectFolded(page);
      await openPeople(page);
    }
    await expectFits();
  });
});
