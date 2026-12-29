import { test, expect, type Browser, type Page } from "@playwright/test";
import { expectPeople } from "./items-top";
import {
  codeBox,
  controlUpdates,
  goToBillButton,
  goToBillByCode,
  openCodeStep,
} from "./home-code";

const NAME_MESSAGE = "Enter your name to start a bill.";
const HINT = "It's at the top of the host's screen.";
const CHECKING = "Checking...";
const TOO_SHORT = "Enter all 6 characters of the code.";
const NOT_FOUND = "No bill with this code. Check it with the host.";
// Bill codes never contain 0
const UNKNOWN_CODE = "000000";

const RED = "oklch(0.577 0.245 27.325)"; // red-600
const BLUE = "oklch(0.546 0.245 262.881)"; // blue-600

const nameBox = (page: Page) => page.locator("input#name");
const startButton = (page: Page) =>
  page.getByRole("button", { name: "Start Bill" });
const codeLink = (page: Page) =>
  page.getByRole("button", { name: "Have a bill code?" });
const backLink = (page: Page) =>
  page.getByRole("button", { name: "Start a new bill instead" });

/** Starts a bill in its own browser and returns its code. */
async function createBill(browser: Browser, hostName = "Dana") {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/");
  await nameBox(page).fill(hostName);
  await startButton(page).click();
  await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);
  const code = page.url().match(/\/bill\/([A-Z0-9]{6})/)![1];
  await context.close();
  return code;
}

/** The mutations a page sends from now on, by name. Call before opening it. */
function watchMutations(page: Page): string[] {
  const sent: string[] = [];
  page.on("websocket", (ws) =>
    ws.on("framesent", ({ payload }) => {
      const message = JSON.parse(String(payload));
      if (message.type === "Mutation") sent.push(message.udfPath);
    }),
  );
  return sent;
}

async function expectNothingSaved(page: Page) {
  await expect(page).toHaveURL("/");
  const keys = await page.evaluate(() => Object.keys(localStorage));
  expect(keys.filter((key) => key.startsWith("split_"))).toEqual([]);
}

/** The code step's line under the box: only this text, tied to the box. */
async function expectLine(
  page: Page,
  text: string,
  { invalid = false, announced = true } = {},
) {
  await expect(page.locator("#code-message")).toHaveText(text);
  await expect(codeBox(page)).toHaveAccessibleDescription(text);
  await expect(codeBox(page)).toHaveAttribute("aria-invalid", String(invalid));
  if (invalid) await expect(codeBox(page)).toHaveCSS("border-color", RED);
  await expect(page.locator("#code-message").getByRole("status")).toHaveText(
    announced ? text : "",
  );
}

test.describe("Starting a bill", () => {
  test("without a name, by tap or Enter, only asks for the name", async ({
    page,
  }) => {
    const mutations = watchMutations(page);
    await page.goto("/");
    await expect(
      page.getByText("Scan the receipt, tap what you had."),
    ).toBeVisible();
    await expect(codeBox(page)).toHaveCount(0);
    await expect(startButton(page)).toBeEnabled();
    await expect(startButton(page)).toHaveCSS("background-color", BLUE);
    const message = page.getByText(NAME_MESSAGE);

    const expectMessage = async () => {
      await expect(message).toBeVisible();
      await expect(nameBox(page)).toBeFocused();
      await expect(nameBox(page)).toHaveAttribute("aria-invalid", "true");
      await expect(nameBox(page)).toHaveCSS("border-color", RED);
      await expect(nameBox(page)).toHaveAccessibleDescription(NAME_MESSAGE);
      await expect(page.locator("#name-message[aria-live=polite]")).toHaveText(
        NAME_MESSAGE,
      );
    };
    const expectNoMessage = async () => {
      await expect(message).toHaveCount(0);
      await expect(nameBox(page)).toHaveAttribute("aria-invalid", "false");
    };

    await startButton(page).click();
    await expectMessage();

    // Any typing clears it, a space too, but a space isn't a name
    await nameBox(page).press("Space");
    await expectNoMessage();
    await nameBox(page).press("Enter");
    await expectMessage();
    await nameBox(page).press("Space");
    await startButton(page).click();
    await expectMessage();

    await nameBox(page).fill("");
    await nameBox(page).press("Enter");
    await expectMessage();

    await expectNothingSaved(page);
    expect(mutations).toEqual([]);

    // With a name, a double tap starts exactly one bill
    await nameBox(page).fill("Dana");
    await expectNoMessage();
    await startButton(page).dblclick();
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);
    await expectPeople(page, 1);
    expect(mutations).toEqual(["sessions:create"]);
  });

  test("shows why it failed and can be tried again", async ({ page }) => {
    await page.goto("/");
    await nameBox(page).fill("X".repeat(101));
    await startButton(page).click();
    const error = page.getByRole("alert");
    await expect(error).toContainText("100 characters");
    await expect(startButton(page)).toBeEnabled();
    await expect(startButton(page)).toBeFocused();

    // Never next to the message about the name
    await nameBox(page).fill("");
    await startButton(page).click();
    await expect(page.getByText(NAME_MESSAGE)).toBeVisible();
    await expect(error).toHaveText("");

    await nameBox(page).fill("Dana");
    await nameBox(page).press("Enter");
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);
  });

  test("nothing else works while a bill is being created", async ({ page }) => {
    const mutations = watchMutations(page);
    const updates = await controlUpdates(page);
    await page.goto("/");
    await nameBox(page).fill("Dana");
    updates.hold();
    await startButton(page).click();

    const creating = page.getByRole("button", { name: "Creating..." });
    await expect(creating).toBeDisabled();
    await creating.click({ force: true });
    await nameBox(page).press("Enter");
    await expect(codeLink(page)).toBeDisabled();
    await codeLink(page).click({ force: true });
    await expect(codeBox(page)).toHaveCount(0);

    updates.release();
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}\/items/);
    await expectPeople(page, 1);
    expect(mutations).toEqual(["sessions:create"]);
  });
});

test.describe("The code step", () => {
  test("opens in place, and going back keeps the typed name and forgets the code", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "split_user_prefs",
        JSON.stringify({ lastUsedName: "Saved" }),
      );
    });
    await page.goto("/");
    await expect(nameBox(page)).toHaveValue("Saved");
    await nameBox(page).fill("");
    await startButton(page).click();
    await expect(page.getByText(NAME_MESSAGE)).toBeVisible();
    const historyLength = await page.evaluate(() => history.length);

    await openCodeStep(page);
    await expect(nameBox(page)).toHaveCount(0);
    await expect(startButton(page)).toHaveCount(0);
    await expect(page.getByLabel("Bill code", { exact: true })).toHaveValue("");
    await expectLine(page, HINT, { announced: false });

    // An emptied name stays empty, and its message is gone
    await backLink(page).click();
    await expect(codeLink(page)).toBeFocused();
    await expect(nameBox(page)).toHaveValue("");
    await expect(page.getByText(NAME_MESSAGE)).toHaveCount(0);
    await nameBox(page).fill("Typed");

    // By keyboard as well
    await codeLink(page).press("Enter");
    await expect(codeBox(page)).toBeFocused();
    await codeBox(page).pressSequentially("abc");
    await expect(codeBox(page)).toHaveValue("ABC");
    await backLink(page).press("Enter");
    await expect(codeLink(page)).toBeFocused();
    await expect(nameBox(page)).toHaveValue("Typed");

    await openCodeStep(page);
    await expect(codeBox(page)).toHaveValue("");
    await expectLine(page, HINT, { announced: false });

    // No address or history entry of its own: a reload shows the name box
    await expect(page).toHaveURL("/");
    expect(await page.evaluate(() => history.length)).toBe(historyLength);
    await page.reload();
    await expect(nameBox(page)).toBeVisible();
    await expect(codeBox(page)).toHaveCount(0);
  });

  test("says what is known about the code in one line under the box", async ({
    page,
    browser,
  }) => {
    const code = await createBill(browser);
    const updates = await controlUpdates(page);
    await page.goto("/");
    await openCodeStep(page);

    // Lowercase becomes capitals, and a seventh character doesn't fit
    await codeBox(page).pressSequentially(code.slice(0, 5).toLowerCase());
    await expectLine(page, HINT, { announced: false });
    updates.hold();
    await codeBox(page).pressSequentially(`${code[5].toLowerCase()}x`);
    await expect(codeBox(page)).toHaveValue(code);
    await expectLine(page, CHECKING);
    updates.release();
    await expectLine(page, "Bill found, hosted by Dana.");
    await expect(page).toHaveURL("/");

    // Another code never shows the last one's answer
    await codeBox(page).press("Backspace");
    await expectLine(page, HINT, { announced: false });
    updates.hold();
    await codeBox(page).fill(UNKNOWN_CODE);
    await expectLine(page, CHECKING);
    updates.release();
    await expectLine(page, NOT_FOUND, { invalid: true });

    // Changing the code clears a red message
    await codeBox(page).press("Backspace");
    await expectLine(page, HINT, { announced: false });
    await goToBillButton(page).click();
    await expectLine(page, TOO_SHORT, { invalid: true });
    await codeBox(page).press("Backspace");
    await expectLine(page, HINT, { announced: false });
  });

  test("Go to Bill with a short or unknown code stays home and creates nothing", async ({
    page,
  }) => {
    const mutations = watchMutations(page);
    await page.goto("/");
    await nameBox(page).fill("Guest");
    await openCodeStep(page);
    await expect(goToBillButton(page)).toHaveCSS("background-color", BLUE);

    // Nothing typed, then too short, by tap and by Enter
    await goToBillButton(page).click();
    await expectLine(page, TOO_SHORT, { invalid: true });
    await expect(codeBox(page)).toBeFocused();
    await codeBox(page).fill("ABC");
    await expectLine(page, HINT, { announced: false });
    await codeBox(page).press("Enter");
    await expectLine(page, TOO_SHORT, { invalid: true });
    await expect(codeBox(page)).toBeFocused();

    await codeBox(page).fill(UNKNOWN_CODE);
    await expectLine(page, NOT_FOUND, { invalid: true });
    await goToBillButton(page).click();
    await expect(codeBox(page)).toBeFocused();
    await codeBox(page).press("Enter");
    await expect(goToBillButton(page)).toBeEnabled();
    await expectLine(page, NOT_FOUND, { invalid: true });

    await expectNothingSaved(page);
    expect(mutations).toEqual([]);
  });

  test("Go to Bill during the check opens the bill once it's found", async ({
    page,
    browser,
  }) => {
    const code = await createBill(browser);
    const updates = await controlUpdates(page);
    await page.goto("/");
    await openCodeStep(page);
    updates.hold();
    await codeBox(page).fill(code);
    await goToBillButton(page).click();
    await expect.poll(updates.heldCount).toBeGreaterThan(0);
    await expectLine(page, CHECKING);
    await expect(page).toHaveURL("/");
    await expect(goToBillButton(page)).toBeEnabled();

    updates.release();
    await expect(page).toHaveURL(`/bill/${code}/items`);
    await expect(page.getByText("Join this bill")).toBeVisible();
  });

  test("Go to Bill during the check of an unknown code goes back to the box", async ({
    page,
  }) => {
    const updates = await controlUpdates(page);
    await page.goto("/");
    await openCodeStep(page);
    updates.hold();
    await codeBox(page).fill(UNKNOWN_CODE);
    await goToBillButton(page).click();
    await expect(goToBillButton(page)).toBeFocused();
    await expectLine(page, CHECKING);
    updates.release();
    await expectLine(page, NOT_FOUND, { invalid: true });
    await expect(codeBox(page)).toBeFocused();
    await expectNothingSaved(page);
  });

  test("changing the code or going back cancels a Go to Bill still waiting", async ({
    page,
    browser,
  }) => {
    const code = await createBill(browser);
    const found = page.getByText("Bill found, hosted by Dana.");
    const updates = await controlUpdates(page);

    await page.goto("/");
    await openCodeStep(page);
    updates.hold();
    await codeBox(page).fill(code);
    await codeBox(page).press("Enter");
    await codeBox(page).press("Backspace");
    await codeBox(page).pressSequentially(code[5]);
    await expectLine(page, CHECKING);
    updates.release();
    await expect(found).toBeVisible();
    // Found, but opening it takes a new press
    await page.waitForTimeout(500);
    await expect(page).toHaveURL("/");

    await page.reload();
    await openCodeStep(page);
    updates.hold();
    await codeBox(page).fill(code);
    await codeBox(page).press("Enter");
    await backLink(page).click();
    await openCodeStep(page);
    await codeBox(page).fill(code);
    updates.release();
    await expect(found).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page).toHaveURL("/");
  });
});

test.describe("After Go to Bill", () => {
  const savedName = (page: Page) =>
    page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("split_user_prefs") ?? "{}")
          .lastUsedName,
    );

  test("someone new finds the name they typed on that bill's join page only", async ({
    page,
    browser,
  }) => {
    const code = await createBill(browser);
    const otherCode = await createBill(browser, "Omar");
    const joinName = page.locator("input#join-name");
    await page.goto("/");
    await page.evaluate(() =>
      localStorage.setItem(
        "split_user_prefs",
        JSON.stringify({ lastUsedName: "Saved" }),
      ),
    );
    await page.reload();

    await nameBox(page).fill("Typed");
    await goToBillByCode(page, code, "Dana");
    await expect(joinName).toHaveValue("Typed");
    expect(page.url()).not.toContain("Typed");
    await page.reload();
    await expect(joinName).toHaveValue("Typed");
    expect(await savedName(page)).toBe("Saved");

    // Back shows the name box, not the code step
    await page.goBack();
    await expect(nameBox(page)).toHaveValue("Saved");
    await expect(codeBox(page)).toHaveCount(0);

    // Another bill, the same bill by its link, and a blank name: the saved one
    await page.goto(`/bill/${otherCode}`);
    await expect(joinName).toHaveValue("Saved");
    await page.goto(`/bill/${code}/items`);
    await expect(joinName).toHaveValue("Saved");
    await page.goto("/");
    await nameBox(page).fill("  ");
    await goToBillByCode(page, code, "Dana");
    await expect(joinName).toHaveValue("Saved");

    // Joining saves the name
    await page.goBack();
    await nameBox(page).fill("Typed");
    await goToBillByCode(page, code, "Dana");
    await expect(joinName).toHaveValue("Typed");
    await page.getByRole("button", { name: "Join Bill" }).click();
    await expectPeople(page, 2);
    expect(await savedName(page)).toBe("Typed");
  });

  test("someone who already joined goes straight in, but only after the tap", async ({
    page,
    browser,
  }) => {
    const code = await createBill(browser);
    await page.goto(`/bill/${code}`);
    await page.fill("input#join-name", "Bob");
    await page.getByRole("button", { name: "Join Bill" }).click();
    await expectPeople(page, 2);

    await page.getByRole("link", { name: "Back to home" }).click();
    await openCodeStep(page);
    await codeBox(page).fill(code);
    await expectLine(page, "Bill found, hosted by Dana.");
    await page.waitForTimeout(500);
    await expect(page).toHaveURL("/");

    // Catch the join page even if it shows only for a moment
    await page.evaluate(() => {
      const seen = window as unknown as { sawJoinPage: boolean };
      seen.sawJoinPage = false;
      new MutationObserver(() => {
        if (document.querySelector("#join-name")) seen.sawJoinPage = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await codeBox(page).press("Enter");
    await expect(page).toHaveURL(`/bill/${code}/items`);
    await expectPeople(page, 2);
    expect(
      await page.evaluate(
        () => (window as unknown as { sawJoinPage: boolean }).sawJoinPage,
      ),
    ).toBe(false);

    await page.goBack();
    await expect(nameBox(page)).toHaveValue("Bob");
    await expect(codeBox(page)).toHaveCount(0);
  });

  test("a double tap leaves one step back to the home page", async ({
    page,
    browser,
  }) => {
    const code = await createBill(browser);
    await page.goto("/");
    await openCodeStep(page);
    await codeBox(page).fill(code);
    await expectLine(page, "Bill found, hosted by Dana.");
    await goToBillButton(page).dblclick();
    await expect(page.getByText("Join this bill")).toBeVisible();
    await page.goBack();
    await expect(nameBox(page)).toBeVisible();
  });
});

test.describe("On a 320px phone", () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test("both steps fit, with buttons big enough to tap", async ({ page }) => {
    await page.addInitScript(() => {
      const bills = [
        { code: "PAST01", merchant: "M".repeat(100), createdAt: 2 },
        {
          code: "PAST02",
          merchant: "The Original Bartholomew's Oyster House and Grill",
          createdAt: 1,
          total: 123456,
        },
      ].map((b) => ({ ...b, participantName: "A", participantId: "p" }));
      localStorage.setItem("split_bill_history", JSON.stringify(bills));
    });
    const expectFits = async () => {
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    };
    const expectTappable = async (button: ReturnType<typeof codeLink>) => {
      const box = (await button.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
    };

    await page.goto("/");
    const wrapped = page.getByText("The Original Bartholomew's");
    await expect(wrapped).toHaveCSS("text-align", "left");
    await expect(page.getByText("M".repeat(100))).toBeVisible();
    await expectTappable(startButton(page));
    await expectTappable(codeLink(page));
    await expectFits();

    await openCodeStep(page);
    await expectTappable(goToBillButton(page));
    await expectTappable(backLink(page));
    await expectFits();
    await expect(wrapped).toBeVisible();
  });
});
