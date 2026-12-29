import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  test as base,
  expect,
  type Browser,
  type BrowserContextOptions,
  type Page,
  type Route,
  type WebSocketRoute,
} from "@playwright/test";
import { E2E_RECEIPT_RESULT, E2E_TRAILER_MARK } from "../convex/e2eReceipt";

// The row that people and receipt fold into. Without items, the host has only
// people in it, and scans from the card below.

export function topRow(page: Page) {
  return page.getByTestId("folded-top");
}

export function peopleButton(page: Page) {
  return topRow(page).getByRole("button", { name: /^\d+ (people|person)\b/ });
}

export function receiptButton(page: Page) {
  return topRow(page).getByRole("button", { name: /^Receipt\b/ });
}

/**
 * Checks that a second line in the folded row is whole, also on a phone with a
 * wide font. It can't count on the machine having one, so the letters are spaced
 * out to 104px. The widest line, "Claim for others", is 97px in DejaVu Sans.
 */
export async function expectWholeInWideFont(page: Page, text: string) {
  const line = topRow(page).getByText(text, { exact: true });
  const { width, isWhole } = await line.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const textWidth = () => range.getBoundingClientRect().width;
    const missing = 104 - textWidth();
    if (missing > 0) {
      el.style.letterSpacing = `${missing / el.textContent!.length}px`;
    }
    const result = {
      width: textWidth(),
      isWhole: el.scrollWidth <= el.clientWidth,
    };
    el.style.letterSpacing = "";
    return result;
  });
  expect(width).toBeGreaterThan(103);
  expect(isWhole, `"${text}" is whole`).toBe(true);
}

export function scanCard(page: Page) {
  return page.getByTestId("scan-card");
}

/** Checks how many people the People button says there are. */
export async function expectPeople(page: Page, count: number) {
  await expect(peopleButton(page)).toHaveText(
    new RegExp(`^${count} ${count === 1 ? "person" : "people"}\\b`),
  );
}

/** Opens the folded people part. */
export async function openPeople(page: Page) {
  await expect(peopleButton(page)).toHaveAttribute("aria-expanded", "false");
  await peopleButton(page).click();
  await expect(peopleButton(page)).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("participants")).toBeVisible();
}

/** Opens the host's folded receipt part. */
export async function openReceipt(page: Page) {
  await expect(receiptButton(page)).toHaveAttribute("aria-expanded", "false");
  await receiptButton(page).click();
  await expect(receiptButton(page)).toHaveAttribute("aria-expanded", "true");
}

// The scan of this fixture is mocked, see convex/e2eReceipt.ts
export const RECEIPT_FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "receipt.png",
);
// Rejected before the scan would call the API
export const UNSUPPORTED_PHOTO = {
  name: "receipt.bmp",
  mimeType: "image/bmp",
  buffer: Buffer.from("BM not a receipt"),
};
export type Photo = string | { name: string; mimeType: string; buffer: Buffer };

export const PHONE = { width: 390, height: 844 };

/** Opens pages of different people, closed again after the test. */
export const test = base.extend<{
  open: (options?: BrowserContextOptions) => Promise<Page>;
}>({
  open: async ({ browser }: { browser: Browser }, use) => {
    const contexts: Awaited<ReturnType<Browser["newContext"]>>[] = [];
    await use(async (options) => {
      const context = await browser.newContext({ viewport: PHONE, ...options });
      contexts.push(context);
      return context.newPage();
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
});

export const HOST_CAN_SCAN =
  "The host can scan the receipt. You can also add items below.";

export async function startBill(page: Page, name = "Dana") {
  await page.goto("/");
  await page.fill("input#name", name);
  await page.click('button:has-text("Start Bill")');
  await expectScanCard(page, 1);
  return page.url().match(/\/bill\/([A-Z0-9]{6})/)![1];
}

export async function join(page: Page, code: string, name: string) {
  await page.goto(`/bill/${code}`);
  await page.fill("input#join-name", name);
  await page.click('button:has-text("Join Bill")');
  await expect(peopleButton(page)).toBeVisible();
}

export function item(page: Page, name: string) {
  return page.locator(".rounded-lg").filter({ hasText: name });
}

export async function addItem(page: Page, name: string) {
  await page.click('button:has-text("+ Add Item")');
  await page.fill('input[placeholder="Item name"]', name);
  await page.fill('input[inputmode="decimal"]', "10.00");
  await page.click('button:has-text("Save")');
  await expect(item(page, name)).toBeVisible();
}

export async function deleteItem(page: Page, name: string) {
  await item(page, name).getByRole("button", { name: "Edit item" }).click();
  await page.getByRole("button", { name: "Delete item" }).click();
}

export const nameInput = (page: Page) => page.getByLabel("Person's name");
/** The button that adds the typed name, also while it does so. */
export const addNameButton = (page: Page) =>
  part(page, "people").getByRole("button", { name: /^(Add|Adding\.\.\.)$/ });

/** Adds someone from the open people part. The box keeps the focus. */
export async function addPerson(page: Page, name: string) {
  await nameInput(page).fill(name);
  await nameInput(page).press("Enter");
  await expectNotJoined(page, name);
  await expect(nameInput(page)).toHaveValue("");
}

export function chip(page: Page, name: string) {
  return page.getByTestId("participant-chip").filter({ hasText: name });
}

/** The line above the names of those who haven't joined. */
export function notJoinedHeader(page: Page) {
  return page
    .getByTestId("participants")
    .getByText("Not joined", { exact: true });
}

/** Someone's name, if it is under the "Not joined" header. */
function chipUnderHeader(page: Page, name: string) {
  return page
    .locator(
      '[data-testid="participants"] > p ~ [data-testid="participant-chip"]',
    )
    .filter({ hasText: name });
}

/** Checks that someone is under the header, and announced as not joined. */
export async function expectNotJoined(page: Page, name: string) {
  await expect(notJoinedHeader(page)).toBeVisible();
  await expect(chipUnderHeader(page, name)).toBeVisible();
  await expect(chip(page, name)).toContainText("not joined");
}

/** Checks that someone is with the people who joined, above any header. */
export async function expectJoined(page: Page, name: string) {
  await expect(chip(page, name)).toBeVisible();
  await expect(chip(page, name)).not.toContainText("not joined");
  await expect(chipUnderHeader(page, name)).toHaveCount(0);
}

export function part(page: Page, name: "people" | "receipt") {
  return page.locator(`#${name}-part`);
}

export const chooseImage = (page: Page) =>
  page.getByRole("button", { name: "Choose Image" });
export const question = (page: Page) => page.getByTestId("replace-question");

/** Picks a photo on a bill without items. */
export async function scan(page: Page, photo: Photo) {
  const fileChooser = page.waitForEvent("filechooser");
  await chooseImage(page).click();
  await (await fileChooser).setFiles(photo);
}

/** Picks a photo on a bill with items, answering the question with Replace. */
export async function rescan(page: Page, photo: Photo) {
  await chooseImage(page).click();
  const fileChooser = page.waitForEvent("filechooser");
  await question(page).getByRole("button", { name: "Replace" }).click();
  await (await fileChooser).setFiles(photo);
}

/** Checks the host's view of a bill without items. */
export async function expectScanCard(page: Page, people: number) {
  await expect(scanCard(page)).toBeVisible();
  await expectPeople(page, people);
  await expect(receiptButton(page)).toHaveCount(0);
  await expectNoOldHeadings(page);
  await expect(page.getByText(HOST_CAN_SCAN)).toHaveCount(0);
}

/** Checks a guest's view of a bill without items or a photo. */
export async function expectGuestLine(page: Page, people: number) {
  await expect(page.getByText(HOST_CAN_SCAN)).toBeVisible();
  await expectPeople(page, people);
  await expect(receiptButton(page)).toHaveCount(0);
  await expectNoOldHeadings(page);
  await expect(scanCard(page)).toHaveCount(0);
}

export async function expectNoOldHeadings(page: Page) {
  await expect(page.getByText("Who's Here")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Receipt", exact: true }),
  ).toHaveCount(0);
}

/** Checks a bill with items, with nothing open. */
export async function expectFolded(page: Page) {
  await expect(topRow(page)).toBeVisible();
  await expect(page.getByText("Who's Here")).toHaveCount(0);
  await expect(scanCard(page)).toHaveCount(0);
  await expect(peopleButton(page)).toHaveAttribute("aria-expanded", "false");
  await expect(part(page, "people")).toBeHidden();
  await expect(part(page, "receipt")).toBeHidden();
}

/** Ways for a photo upload to fail: no connection, refused, garbled reply. */
export const UPLOAD_FAILURES: ((route: Route) => Promise<void>)[] = [
  (route) => route.abort(),
  (route) => route.fulfill({ status: 500, body: "No" }),
  (route) => route.fulfill({ status: 200, body: "<html>" }),
];

/** Holds photo uploads back until released, and counts them. */
export async function controlUploads(page: Page) {
  let release = () => {};
  let gate = Promise.resolve();
  let count = 0;
  await page.route("**/api/storage/upload**", async (route) => {
    if (route.request().method() === "POST") {
      count++;
      await gate;
    }
    await route.continue();
  });
  return {
    count: () => count,
    hold() {
      gate = new Promise((resolve) => (release = resolve));
    },
    release: () => release(),
  };
}

/**
 * Decides when scans of its `photo` are done and what they find. The server
 * runs and saves scans, so this has the local backend ask a small server here
 * for the result (see convex/e2eReceipt.ts).
 */
export async function controlScans(page: Page) {
  let holding = false;
  let answer: unknown;
  let requests = 0;
  const held: (() => void)[] = [];
  const reply = (response: ServerResponse) => {
    if (answer === "crash") response.statusCode = 500;
    response.end(JSON.stringify(answer ?? E2E_RECEIPT_RESULT));
  };
  const server = createServer((_, response) => {
    requests++;
    if (holding) held.push(() => reply(response));
    else reply(response);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  page.context().on("close", () => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address() as AddressInfo;
  return {
    photo: {
      name: "receipt.png",
      mimeType: "image/png",
      buffer: Buffer.concat([
        readFileSync(RECEIPT_FIXTURE),
        Buffer.from(`${E2E_TRAILER_MARK}http://127.0.0.1:${port}/`),
      ]),
    },
    /** How many scans have got as far as reading the photo. */
    count: () => requests,
    hold() {
      holding = true;
    },
    release() {
      holding = false;
      held.splice(0).forEach((send) => send());
    },
    /**
     * What scans find from now on (also held ones), or undefined for what the
     * fixture has. "crash" makes them fail unexpectedly.
     */
    setAnswer(result: unknown) {
      answer = result;
    },
  };
}

/**
 * Cuts the page's connection to the backend, and brings it back. Takes over the
 * page's socket, so a page can't use controlUpdates as well.
 */
export async function controlConnection(page: Page) {
  let isCut = false;
  let failedTries = 0;
  const open = new Set<{ page: WebSocketRoute; server: WebSocketRoute }>();
  await page.routeWebSocket(/\/sync$/, (ws) => {
    if (isCut) {
      failedTries++;
      ws.close();
      return;
    }
    open.add({ page: ws, server: ws.connectToServer() });
  });
  const banner = page.getByText(/^(Connecting|Reconnecting)\.\.\.$/);
  return {
    async cut() {
      isCut = true;
      for (const socket of open) {
        await socket.server.close();
        await socket.page.close();
      }
      open.clear();
      await expect(banner).toBeVisible();
    },
    async restore() {
      await expect(banner).toBeVisible(); // Still cut
      isCut = false;
      // The page waits longer after each failed try, up to 24 seconds. Like a
      // browser whose network is back, tell it to try now.
      await expect(async () => {
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await expect(banner).toHaveCount(0, { timeout: 1000 });
      }).toPass({ timeout: 20_000 });
    },
    /** How often the page has tried to connect in vain. */
    failedTries: () => failedTries,
  };
}

/**
 * Lets a page's live updates be held back, so its screen still shows a spot or a
 * person that is already gone. Call before opening the bill. Takes over the page's
 * socket, so a page can't use controlConnection as well.
 */
export async function controlUpdates(page: Page) {
  let holding = false;
  const held: (() => void)[] = [];
  await page.routeWebSocket(/\/sync$/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      if (holding && JSON.parse(String(message)).type === "Transition") {
        held.push(() => ws.send(message));
      } else {
        ws.send(message);
      }
    });
  });
  return {
    hold() {
      holding = true;
    },
    release() {
      holding = false;
      held.splice(0).forEach((send) => send());
    },
    heldCount: () => held.length,
  };
}

/**
 * Holds the replies to mutations back until released, with everything the
 * backend says after them: the page counts on the order.
 */
export async function controlMutations(page: Page) {
  let holding = false;
  let replies = 0;
  const held: (() => void)[] = [];
  await page.routeWebSocket(/\/sync$/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      const isReply = JSON.parse(String(message)).type === "MutationResponse";
      if (holding && isReply) replies++;
      if (replies > 0) held.push(() => ws.send(message));
      else ws.send(message);
    });
  });
  return {
    hold() {
      holding = true;
    },
    release() {
      holding = false;
      replies = 0;
      held.splice(0).forEach((send) => send());
    },
    /** How many replies are held back. */
    heldCount: () => replies,
  };
}
