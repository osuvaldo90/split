import { expect, type Locator, type Page } from "@playwright/test";
import {
  addItem,
  controlConnection,
  item,
  peopleButton,
  startBill,
  test,
} from "./items-top";

// What a page says while its connection is down, and that it's in nobody's way

const reconnecting = (page: Page) =>
  page.getByText("Reconnecting...", { exact: true });
const connecting = (page: Page) =>
  page.getByText("Connecting...", { exact: true });

/** Checks that nothing lies over an element, not even over its edges. */
async function expectUncovered(locator: Locator) {
  await expect(locator).toBeVisible();
  const covered = await locator.evaluate((el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    const middle = (left + right) / 2;
    return [
      [middle, top + 2],
      [middle, bottom - 2],
      [left + 2, (top + bottom) / 2],
      [right - 2, (top + bottom) / 2],
    ].some(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return !hit || !(el.contains(hit) || hit.contains(el));
    });
  });
  expect(covered).toBe(false);
}

const boxes = (locators: Locator[]) =>
  Promise.all(locators.map((locator) => locator.boundingBox()));

test.describe("While the connection is down", () => {
  test("E2E-101: a bill says it is reconnecting, with nothing covered or moved", async ({
    open,
  }) => {
    const host = await open({
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const connection = await controlConnection(host);
    const code = await startBill(host);
    await addItem(host, "Fries");
    const hint = host.getByText("tap to copy URL");
    const billCode = host.getByText(code, { exact: true });
    const parts = [
      billCode,
      host.getByRole("link", { name: "Back to home" }),
      host.getByRole("button", { name: "QR code" }),
      peopleButton(host),
      item(host, "Fries"),
    ];
    await expect(hint).toBeVisible();
    const before = await boxes(parts);

    await connection.cut();
    // Also after a few failed tries
    await expect
      .poll(() => connection.failedTries(), { timeout: 20_000 })
      .toBeGreaterThan(2);
    await expect(reconnecting(host)).toBeVisible();
    await expect(host.getByText("Connection lost")).toHaveCount(0);
    await expect(hint).toBeHidden();
    for (const part of parts) await expectUncovered(part);
    expect(await boxes(parts)).toEqual(before);

    // The link can still be copied
    await billCode.click();
    await expect(host.getByText("Copied!")).toBeVisible();
    expect(await host.evaluate(() => navigator.clipboard.readText())).toContain(
      `/bill/${code}`,
    );
    await expect(reconnecting(host)).toBeVisible();

    // On the other tabs too
    await host.getByRole("link", { name: "Totals" }).click();
    await expect(reconnecting(host)).toBeVisible();
    await expectUncovered(billCode);

    await connection.restore();
    await expect(hint).toBeVisible();
  });

  test("E2E-102: the join page says it is reconnecting, with nothing covered or moved", async ({
    open,
  }) => {
    const host = await open();
    const guest = await open();
    const connection = await controlConnection(guest);
    // So long that it takes two lines
    const name = "Alexandria Montgomery-Featherstonehaugh the Third";
    const code = await startBill(host, name);
    await guest.goto(`/bill/${code}`);
    const hostedBy = guest.getByText(`Hosted by ${name}`);
    await expect(hostedBy).toBeVisible();
    const parts = [
      guest.getByText(code, { exact: true }),
      guest.getByRole("heading", { name: "Join this bill" }),
      guest.getByLabel("Your name"),
      guest.getByRole("button", { name: "Join Bill" }),
    ];
    const before = await boxes(parts);

    await connection.cut();
    await expect(reconnecting(guest)).toBeVisible();
    await expect(hostedBy).toBeHidden();
    for (const part of parts) await expectUncovered(part);
    expect(await boxes(parts)).toEqual(before);

    await connection.restore();
    await expect(hostedBy).toBeVisible();
  });

  test("E2E-103: pages without a bill header show a strip that covers no text", async ({
    open,
  }) => {
    const host = await open();
    const connection = await controlConnection(host);
    const code = await startBill(host);

    await host.goto("/");
    // Its text: the link around it reaches higher
    const github = host.getByRole("link", { name: "View on GitHub" });
    const icon = github.locator("svg");
    await expect(github).toBeVisible();
    await expect(connecting(host)).toHaveCount(0);
    const before = await boxes([github]);
    await connection.cut();
    await expect(reconnecting(host)).toBeVisible();
    expect(await boxes([github])).toEqual(before);
    const strip = (await reconnecting(host).boundingBox())!;
    const iconTop = (await icon.boundingBox())!.y;
    expect(strip.y).toBe(0);
    expect(strip.y + strip.height).toBeLessThanOrEqual(iconTop);
    // It scrolls away with that space
    await host.setViewportSize({ width: 390, height: 400 });
    await host.evaluate(() => window.scrollTo(0, 100));
    await expect(reconnecting(host)).not.toBeInViewport();

    // A bill opened without a connection
    await host.goto(`/bill/${code}`);
    await expect(connecting(host)).toBeVisible();
    await expectUncovered(host.getByText("Loading bill..."));
    await connection.restore();
    await expect(host.getByText("tap to copy URL")).toBeVisible();
  });
});
