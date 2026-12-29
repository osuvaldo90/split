import { expect, type Page } from "@playwright/test";
import {
  addItem,
  controlConnection,
  controlMutations,
  item,
  startBill,
  test,
} from "./items-top";

// Saving can take long with a bad connection. The buttons say so, and tapping
// them again doesn't add anything twice.

const nameBox = (page: Page) => page.getByPlaceholder("Item name");
const saving = (page: Page) => page.getByRole("button", { name: "Saving..." });
const fees = (page: Page) => page.getByPlaceholder("Label");

/** Taps like someone who sees nothing happen, also on a disabled button. */
async function tapThreeTimes(page: Page, button: string) {
  await page.getByRole("button", { name: button }).evaluate((el) => {
    for (let i = 0; i < 3; i++) (el as HTMLButtonElement).click();
  });
}

async function fillNewItem(page: Page, name: string) {
  await page.getByRole("button", { name: "+ Add Item" }).click();
  await nameBox(page).fill(name);
  await page.locator('input[inputmode="decimal"]').fill("10.00");
}

test("E2E-97: a new item saved without a connection is added once", async ({
  open,
}) => {
  const host = await open();
  const connection = await controlConnection(host);
  await startBill(host);
  await addItem(host, "Fries");
  await fillNewItem(host, "Nachos");
  await connection.cut();
  await tapThreeTimes(host, "Save");
  await expect(saving(host)).toBeDisabled();
  await expect(nameBox(host)).toBeDisabled();
  await expect(host.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await expect(
    host.getByRole("button", { name: "Delete item" }),
  ).toBeDisabled();
  await saving(host).click({ force: true });

  await connection.restore();
  await expect(host.getByRole("heading", { name: "Items (2)" })).toBeVisible();
  await expect(item(host, "Nachos")).toHaveCount(1);
  await expect(nameBox(host)).toHaveCount(0);
});

test("E2E-98: slow replies: the item form waits, and the bill still works", async ({
  open,
}) => {
  const host = await open();
  const mutations = await controlMutations(host);
  await startBill(host);
  await addItem(host, "Fries");

  // An edit
  await item(host, "Fries").getByRole("button", { name: "Edit item" }).click();
  await nameBox(host).fill("Chips");
  mutations.hold();
  await tapThreeTimes(host, "Save");
  await expect(saving(host)).toBeDisabled();
  await expect.poll(() => mutations.heldCount()).toBe(1);
  mutations.release();
  await expect(item(host, "Chips")).toBeVisible();
  await expect(nameBox(host)).toHaveCount(0);

  // A new item, with a claim on another one meanwhile
  await fillNewItem(host, "Tea");
  mutations.hold();
  await tapThreeTimes(host, "Save");
  await expect(saving(host)).toBeDisabled();
  await item(host, "Chips").click();
  await expect.poll(() => mutations.heldCount()).toBe(2);
  mutations.release();
  await expect(host.getByRole("heading", { name: "Items (2)" })).toBeVisible();
  await expect(host.getByTestId("claimer-chips")).toHaveText("Dana");
});

test("E2E-99: an item the server refuses can be corrected and saved", async ({
  open,
}) => {
  const host = await open();
  await startBill(host);
  await fillNewItem(host, "");
  await host.getByRole("button", { name: "Save" }).click();
  await expect(host.getByRole("button", { name: "Save" })).toBeEnabled();
  await expect(host.locator('input[inputmode="decimal"]')).toHaveValue("10.00");
  await nameBox(host).fill("Soup");
  await host.getByRole("button", { name: "Save" }).click();
  await expect(item(host, "Soup")).toBeVisible();
  await expect(nameBox(host)).toHaveCount(0);
});

test("E2E-100: a fee and a discount are added once each", async ({ open }) => {
  const host = await open();
  const mutations = await controlMutations(host);
  await startBill(host);
  await host.getByRole("link", { name: "Tax & Tip" }).click();
  let rows = 0;
  for (const kind of ["fee", "discount"]) {
    mutations.hold();
    await tapThreeTimes(host, `+ Add ${kind}`);
    await expect(
      host.getByRole("button", { name: "Adding..." }),
    ).toBeDisabled();
    await expect(
      host.getByRole("button", {
        name: kind === "fee" ? "+ Add discount" : "+ Add fee",
      }),
    ).toBeDisabled();
    expect(mutations.heldCount()).toBeLessThanOrEqual(1);
    mutations.release();
    await expect(fees(host)).toHaveCount(++rows);
    await expect(
      host.getByRole("button", { name: `+ Add ${kind}` }),
    ).toBeEnabled();
    await expect(fees(host).nth(rows - 1)).toBeFocused();
  }
  await host.waitForTimeout(500); // Long enough for another row to come through
  await expect(fees(host)).toHaveCount(2);
});
