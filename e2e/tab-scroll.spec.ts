import { expect, type Page } from "@playwright/test";
import { addItem, item, join, startBill, test } from "./items-top";

// Short enough that every tab has to scroll
const PHONE = { width: 390, height: 420 };

const openTab = (page: Page, name: "Items" | "Tax & Tip" | "Totals") =>
  page.getByRole("link", { name }).click();
const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

async function scrollToEnd(page: Page) {
  // Retried because the tab can still be loading
  await expect(async () => {
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    expect(await scrollY(page)).toBeGreaterThan(100);
  }).toPass({ timeout: 5000 });
}

test("E2E-109: every tab opens at the top, however far the last one was scrolled", async ({
  open,
}) => {
  const host = await open({ viewport: PHONE });
  const code = await startBill(host);
  for (let i = 10; i < 18; i++) await addItem(host, `Dish ${i}`);

  const guest = await open({ viewport: PHONE });
  await join(guest, code, "Priya");
  await item(guest, "Dish 10").click();
  await expect(item(guest, "Dish 10")).toContainText("Priya");

  const tops = {
    Items: guest.getByRole("heading", { name: "Items (8)" }),
    "Tax & Tip": guest.getByRole("heading", { name: "Taxes & Fees" }),
    Totals: guest.getByRole("heading", { name: "Your share so far" }),
  };
  // Each tab from both others
  for (const tab of [
    "Totals",
    "Tax & Tip",
    "Items",
    "Tax & Tip",
    "Totals",
    "Items",
  ] as const) {
    await scrollToEnd(guest);
    await openTab(guest, tab);
    await expect(tops[tab]).toBeInViewport({ ratio: 1 });
    expect(await scrollY(guest), tab).toBe(0);
  }

  // Also with the button on Totals
  await scrollToEnd(host);
  await openTab(host, "Totals");
  await host.getByRole("button", { name: "Go to Items" }).click();
  await expect(item(host, "Dish 10")).toBeVisible();
  expect(await scrollY(host)).toBe(0);
});

test("E2E-110: Set tip still shows the tip box", async ({ open }) => {
  const host = await open({ viewport: PHONE });
  await startBill(host);
  for (let i = 10; i < 15; i++) await addItem(host, `Dish ${i}`);
  await scrollToEnd(host);

  await openTab(host, "Totals");
  await host.getByRole("button", { name: "Set tip" }).click();
  const tipBox = host.getByRole("textbox", { name: "Tip in percent" });
  await expect(tipBox).toBeFocused();
  // Below the header and above the tab bar
  const box = (await tipBox.boundingBox())!;
  const header = (await host.locator(".sticky.top-0").first().boundingBox())!;
  const nav = (await host.getByRole("navigation").boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
  expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
});
