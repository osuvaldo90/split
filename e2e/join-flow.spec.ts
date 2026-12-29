import { test, expect, type Page } from "@playwright/test";
import { chip, expectPeople, join, openPeople, startBill } from "./items-top";
import { goToBillByCode } from "./home-code";

test.describe("Join Flow", () => {
  // Helper to create a bill and extract the code
  async function createBillAsHost(
    hostContext: Awaited<
      ReturnType<typeof test.info>["project"]["use"]["browser"]["newContext"]
    >,
  ): Promise<{
    page: Awaited<ReturnType<typeof hostContext.newPage>>;
    code: string;
  }> {
    const hostPage = await hostContext.newPage();
    await hostPage.goto("/");
    await hostPage.fill("input#name", "Host");
    await hostPage.click('button:has-text("Start Bill")');
    await expect(hostPage).toHaveURL(/\/bill\/([A-Z0-9]{6})/);

    // Extract code from URL
    const url = hostPage.url();
    const match = url.match(/\/bill\/([A-Z0-9]{6})/);
    const code = match ? match[1] : "";
    expect(code).toHaveLength(6);

    return { page: hostPage, code };
  }

  test("E2E-05: guest can join via session code", async ({ browser }) => {
    // Create two isolated browser contexts
    const hostContext = await browser.newContext();
    const guestContext = await browser.newContext();

    try {
      // 1. Host creates a bill
      const { code } = await createBillAsHost(hostContext);

      // 2. Guest navigates to home
      const guestPage = await guestContext.newPage();
      await guestPage.goto("/");

      // 3. Guest enters the session code, sees whose bill it is and opens it
      await goToBillByCode(guestPage, code, "Host");

      // 4. The join page asks for their name
      await expect(guestPage.getByText("Join this bill")).toBeVisible();

      // 5. Guest enters their name
      await guestPage.fill("input#join-name", "Guest");

      // 6. Click "Join Bill"
      await guestPage.click('button:has-text("Join Bill")');

      // 7. Verify they are on the bill
      await expect(guestPage).toHaveURL(`/bill/${code}/items`);
      await expectPeople(guestPage, 2);
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });

  test("E2E-06: guest can enter display name", async ({ browser }) => {
    const hostContext = await browser.newContext();
    const guestContext = await browser.newContext();

    try {
      const { code } = await createBillAsHost(hostContext);

      const guestPage = await guestContext.newPage();
      // Navigate directly to bill URL without joining
      await guestPage.goto(`/bill/${code}`);

      // JoinGate should be shown
      await expect(guestPage.locator("text=Join this bill")).toBeVisible();

      // Enter name in JoinGate
      await guestPage.fill("input#join-name", "Alice");

      // Click Join Bill
      await guestPage.click('button:has-text("Join Bill")');

      // Verify joined - should see the Items tab content
      await expectPeople(guestPage, 2);

      // Verify Alice appears in participants list
      await openPeople(guestPage);
      await expect(
        guestPage.getByTestId("participants").getByText("Alice"),
      ).toBeVisible();
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });

  test("E2E-07: guest can claim items", async ({ browser }) => {
    const hostContext = await browser.newContext();
    const guestContext = await browser.newContext();

    try {
      // 1. Host creates bill and adds an item
      const { page: hostPage, code } = await createBillAsHost(hostContext);

      // Host adds an item
      await hostPage.click('button:has-text("+ Add Item")');
      await hostPage.fill('input[placeholder="Item name"]', "Pizza");
      await hostPage.fill('input[inputmode="decimal"]', "15.00");
      await hostPage.click('button:has-text("Save")');
      await expect(hostPage.locator("text=Pizza")).toBeVisible();

      // 2. Guest joins the bill
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${code}`);
      await guestPage.fill("input#join-name", "Bob");
      await guestPage.click('button:has-text("Join Bill")');

      // 3. Wait for items to load - verify "Tap to claim" hint is visible
      const pizzaItem = guestPage
        .locator(".rounded-lg")
        .filter({ hasText: "Pizza" });
      await expect(pizzaItem).toBeVisible();
      await expect(pizzaItem.locator("text=Tap to claim")).toBeVisible();

      // 4. Claim the item (click on the item container)
      await pizzaItem.click();

      // 5. Verify claim indicator appears - Bob's name should be in a pill
      await expect(pizzaItem.locator("text=Bob")).toBeVisible();
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });

  test("E2E-08: guest can see updated totals after claiming", async ({
    browser,
  }) => {
    const hostContext = await browser.newContext();
    const guestContext = await browser.newContext();

    try {
      // 1. Host creates bill and adds an item
      const { page: hostPage, code } = await createBillAsHost(hostContext);

      await hostPage.click('button:has-text("+ Add Item")');
      await hostPage.fill('input[placeholder="Item name"]', "Pasta");
      await hostPage.fill('input[inputmode="decimal"]', "20.00");
      await hostPage.click('button:has-text("Save")');
      await expect(hostPage.locator("text=Pasta")).toBeVisible();

      // 2. Guest joins and claims
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${code}`);
      await guestPage.fill("input#join-name", "Carol");
      await guestPage.click('button:has-text("Join Bill")');

      // Wait for the item to load - verify "Tap to claim" hint is visible
      const pastaItem = guestPage
        .locator(".rounded-lg")
        .filter({ hasText: "Pasta" })
        .filter({ hasText: "Tap to claim" });
      await expect(pastaItem).toBeVisible();

      // Claim the item
      await pastaItem.click();

      // Wait for claim to be processed (Carol's name appears in pill)
      await expect(
        guestPage
          .locator(".rounded-lg")
          .filter({ hasText: "Pasta" })
          .locator("text=Carol"),
      ).toBeVisible();

      // 3. Navigate to the Totals tab
      await guestPage.getByRole("link", { name: "Totals" }).click();

      // 4. Carol's own share is the claimed item, both as the total and
      // under "Your items"
      const share = guestPage.getByRole("region", {
        name: "Your share so far",
      });
      await expect(share.getByText("$20.00", { exact: true })).toHaveCount(2);

      // 5. The host, who claimed nothing, is listed under everyone else
      await expect(
        guestPage.getByRole("button", { name: "Host host $0.00" }),
      ).toBeVisible();
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });

  test("E2E-09: 'Tap to split' hint is on its own line below claimer chips", async ({
    browser,
  }) => {
    const hostContext = await browser.newContext();
    const guestContext = await browser.newContext();

    try {
      // 1. Host creates bill, adds an item and claims it
      const { page: hostPage, code } = await createBillAsHost(hostContext);

      await hostPage.click('button:has-text("+ Add Item")');
      await hostPage.fill('input[placeholder="Item name"]', "Nachos");
      await hostPage.fill('input[inputmode="decimal"]', "12.00");
      await hostPage.click('button:has-text("Save")');
      await expect(hostPage.locator("text=Nachos")).toBeVisible();
      await hostPage.locator("text=Nachos").click();
      await expect(
        hostPage
          .locator(".rounded-lg")
          .filter({ hasText: "Nachos" })
          .getByTestId("claimer-chips"),
      ).toContainText("Host");

      // 2. Guest joins and sees the item already claimed by Host
      const guestPage = await guestContext.newPage();
      await guestPage.goto(`/bill/${code}`);
      await guestPage.fill("input#join-name", "Dana");
      await guestPage.click('button:has-text("Join Bill")');

      const nachosItem = guestPage
        .locator(".rounded-lg")
        .filter({ hasText: "Nachos" })
        .filter({ hasText: "Tap to split" });
      await expect(nachosItem).toBeVisible();

      const chips = nachosItem.getByTestId("claimer-chips");
      const hint = nachosItem.getByText("Tap to split");
      await expect(chips).toContainText("Host");
      await expect(hint).toBeVisible();

      // 3. The hint is not part of the chips row, and sits entirely below it
      await expect(chips.getByText("Tap to split")).toHaveCount(0);
      const chipsBox = await chips.boundingBox();
      const hintBox = await hint.boundingBox();
      expect(chipsBox).not.toBeNull();
      expect(hintBox).not.toBeNull();
      expect(hintBox!.y).toBeGreaterThanOrEqual(chipsBox!.y + chipsBox!.height);
    } finally {
      await hostContext.close();
      await guestContext.close();
    }
  });
});

test.describe("Joining again after the answer got lost", () => {
  const taken = (page: Page) => page.getByText("That name is already taken");

  /** The page's joins reach the server, but it never hears back about them. */
  async function loseJoinAnswers(page: Page) {
    let losing = true;
    await page.routeWebSocket(/\/sync$/, (ws) => {
      const server = ws.connectToServer();
      let sentJoin = false;
      ws.onMessage((message) => {
        if (losing && String(message).includes("participants:join")) {
          sentJoin = true;
        }
        server.send(message);
      });
      server.onMessage((message) => {
        if (!sentJoin) ws.send(message);
      });
    });
    return () => {
      losing = false;
    };
  }

  test("E2E-107: after a reload, joining with the same name works", async ({
    browser,
  }) => {
    const contexts = await Promise.all(
      [0, 1, 2].map(() => browser.newContext()),
    );
    try {
      const [host, guest, other] = await Promise.all(
        contexts.map((context) => context.newPage()),
      );
      const code = await startBill(host);
      const stopLosing = await loseJoinAnswers(guest);
      await guest.goto(`/bill/${code}`);
      await guest.fill("input#join-name", "Sam");
      await guest.click('button:has-text("Join Bill")');
      await expectPeople(host, 2);
      await expect(
        guest.getByRole("button", { name: "Joining..." }),
      ).toBeVisible();

      stopLosing();
      guest.on("dialog", (dialog) => dialog.accept()); // "Leave page?"
      await guest.reload();

      // Someone else still can't join as Sam
      await other.goto(`/bill/${code}`);
      await other.fill("input#join-name", "Sam");
      await other.click('button:has-text("Join Bill")');
      await expect(taken(other)).toBeVisible();

      await join(guest, code, "Sam");
      await expectPeople(guest, 2);
      await expectPeople(host, 2);
      await openPeople(guest);
      await expect(chip(guest, "Sam")).toHaveCount(1);

      // And they are remembered from now on
      await guest.reload();
      await expectPeople(guest, 2);

      await other.fill("input#join-name", "Samira");
      await other.click('button:has-text("Join Bill")');
      await expectPeople(host, 3);
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  });

  test("E2E-108: it keeps the spot that the host added", async ({
    browser,
  }) => {
    const contexts = await Promise.all([0, 1].map(() => browser.newContext()));
    try {
      const [host, guest] = await Promise.all(
        contexts.map((context) => context.newPage()),
      );
      const code = await startBill(host);
      await openPeople(host);
      await host.getByLabel("Person's name").fill("Sam");
      await host.keyboard.press("Enter");
      await expectPeople(host, 2);
      await expect(host.getByText("Not joined", { exact: true })).toBeVisible();

      const stopLosing = await loseJoinAnswers(guest);
      await guest.goto(`/bill/${code}`);
      await guest.getByRole("button", { name: "Sam" }).click();
      await guest.click('button:has-text("Join Bill")');
      await expect(host.getByText("Not joined", { exact: true })).toHaveCount(
        0,
      );

      stopLosing();
      guest.on("dialog", (dialog) => dialog.accept());
      await guest.reload();
      await join(guest, code, "Sam");
      await expectPeople(guest, 2);
      await expectPeople(host, 2);
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  });
});
