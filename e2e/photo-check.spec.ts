import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import {
  addItem,
  chooseImage,
  controlUploads,
  expectFolded,
  item,
  openReceipt,
  part,
  receiptButton,
  RECEIPT_FIXTURE,
  rescan,
  scan,
  scanCard,
  startBill,
  test,
} from "./items-top";

// The quick Cloudflare Turnstile check before a photo is uploaded. It's on when
// the backend has both keys, so this file gives the local backend Cloudflare's
// test keys and takes them away again. That affects every page, so
// playwright.config.ts runs it after all other tests. The backend asks
// Cloudflare about each check, so this needs challenges.cloudflare.com.

// https://developers.cloudflare.com/turnstile/troubleshooting/testing/
const TEST_KEYS = {
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
};
const ALWAYS_FAILS_SECRET = "2x0000000000000000000000000000000AA";
const TEST_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const TURNSTILE = "https://challenges.cloudflare.com/turnstile/**";
// Asking Cloudflare takes a moment
const AFTER_CHECK = { timeout: 15_000 };

/** Runs `convex env` on the local backend, and never on another one. */
function convexEnv(...args: string[]) {
  const deployment = readFileSync(".env.local", "utf8").match(
    /^CONVEX_DEPLOYMENT=(anonymous|local):.*$/m,
  )?.[0];
  if (!deployment) throw new Error(".env.local names no local deployment");
  // The file replaces .env.local and the shell's CONVEX_* variables
  const dir = mkdtempSync(path.join(tmpdir(), "split-e2e-"));
  const file = path.join(dir, "env");
  try {
    writeFileSync(file, `${deployment}\n`);
    execFileSync("npx", ["convex", "env", ...args, "--env-file", file]);
  } finally {
    rmSync(dir, { recursive: true });
  }
}
function turnCheckOn() {
  for (const [name, value] of Object.entries(TEST_KEYS)) {
    convexEnv("set", name, value);
  }
}
function turnCheckOff() {
  for (const name of Object.keys(TEST_KEYS)) convexEnv("remove", name);
}

/** Counts how often the page loads Cloudflare's script. */
function countScripts(page: Page) {
  let count = 0;
  page.on("request", (request) => {
    if (request.url().includes("turnstile/v0/api.js")) count++;
  });
  return () => count;
}

/**
 * Replaces the check with a stand-in whose render() runs `body`, with the app's
 * callbacks in `options`.
 */
async function stubCheck(page: Page, body: string) {
  await page.route(TURNSTILE, (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.checks = 0;
        window.turnstile = {
          render(container, options) { window.checks++; ${body}; return "id"; },
          remove() { document.getElementById("stub")?.remove(); },
        };`,
    }),
  );
}

const box = (page: Page) => page.getByTestId("photo-check");

// One at a time: they share the backend's keys
test.describe.configure({ mode: "default" });
test.beforeAll(turnCheckOn);
test.afterAll(turnCheckOff);

test("E2E-101: a bill that is open when the check is turned on uses it, without a reload", async ({
  open,
}) => {
  test.setTimeout(90_000); // Changing the keys takes a while
  turnCheckOff();
  const host = await open();
  const scripts = countScripts(host);
  await startBill(host);
  await scan(host, RECEIPT_FIXTURE);
  await expect(item(host, "Lemonade")).toBeVisible();
  expect(scripts()).toBe(0);

  turnCheckOn();
  await openReceipt(host);
  await rescan(host, RECEIPT_FIXTURE);
  await expect(receiptButton(host)).toContainText("Reading...");
  await expectFolded(host);
  await expect(item(host, "Lemonade")).toBeVisible();
  expect(scripts()).toBe(1);
});

test("E2E-102: a photo is checked, uploaded and scanned with nothing extra to see", async ({
  open,
}) => {
  const host = await open();
  const uploads = await controlUploads(host);
  await startBill(host);
  uploads.hold();
  await scan(host, RECEIPT_FIXTURE);
  await expect.poll(uploads.count, AFTER_CHECK).toBe(1);
  await expect(box(host)).toHaveText("");
  expect((await box(host).boundingBox())?.height ?? 0).toBe(0);
  uploads.release();
  await expect(item(host, "Margherita Pizza")).toBeVisible(AFTER_CHECK);
});

test("E2E-103: when the check can't load, the host is told, can add items by hand, and can try again", async ({
  open,
}) => {
  const host = await open();
  const uploads = await controlUploads(host);
  await host.route(TURNSTILE, (route) => route.abort());
  await startBill(host);
  await scan(host, RECEIPT_FIXTURE);
  await expect(scanCard(host)).toContainText("The quick check couldn't load");
  await expect(scanCard(host)).toContainText("add your items by hand below");

  // With items, the same message is in the Receipt part
  await addItem(host, "Fries");
  await expect(part(host, "receipt")).toContainText("couldn't load");
  await expect(receiptButton(host)).toContainText("Didn't upload");
  expect(uploads.count()).toBe(0);

  await host.unroute(TURNSTILE);
  await rescan(host, RECEIPT_FIXTURE);
  await expect(item(host, "Lemonade")).toBeVisible(AFTER_CHECK);
  await expectFolded(host);
  expect(uploads.count()).toBe(1);
});

test("E2E-104: a photo isn't uploaded when its check fails, and every try is a new check", async ({
  open,
}) => {
  const host = await open();
  const uploads = await controlUploads(host);
  await stubCheck(
    host,
    `setTimeout(() => window.checks === 3
       ? options.callback("${TEST_TOKEN}")
       : options["error-callback"]("300030"))`,
  );
  await startBill(host);
  for (const checks of [1, 2, 3]) {
    // The third passes in the browser, but Cloudflare tells the backend no
    if (checks === 3) {
      convexEnv("set", "TURNSTILE_SECRET_KEY", ALWAYS_FAILS_SECRET);
    }
    await scan(host, RECEIPT_FIXTURE);
    await expect
      .poll(() => host.evaluate("window.checks"), AFTER_CHECK)
      .toBe(checks);
    await expect(scanCard(host)).toContainText(
      "The quick check didn't go through",
      AFTER_CHECK,
    );
    await expect(chooseImage(host)).toBeEnabled();
  }
  expect(uploads.count()).toBe(0);
  turnCheckOn(); // With the key that passes again
});

test("E2E-105: a check that needs the host shows on any tab", async ({
  open,
}) => {
  const host = await open();
  await stubCheck(
    host,
    `const button = document.createElement("button");
     button.id = "stub";
     button.textContent = "Tick here";
     button.style.width = "300px"; // The least that Cloudflare's box takes
     button.onclick = () => {
       options["after-interactive-callback"]();
       options.callback("${TEST_TOKEN}");
     };
     container.append(button);
     options["before-interactive-callback"]()`,
  );
  await startBill(host);
  await scan(host, RECEIPT_FIXTURE);
  const text = "Quick check before uploading";
  await expect(box(host)).toContainText(text);
  for (const width of [320, 360, 390]) {
    await host.setViewportSize({ width, height: 700 });
    const fits = await box(host).evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth &&
        document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(fits, `fits at ${width}px`).toBe(true);
  }
  await host.getByRole("link", { name: "Totals" }).click();
  await expect(host).toHaveURL(/summary$/);
  await expect(box(host)).toContainText(text);
  await box(host).getByRole("button", { name: "Tick here" }).click();
  await expect(box(host)).toHaveText("");
  await host.getByRole("link", { name: "Items" }).click();
  await expect(item(host, "Lemonade")).toBeVisible(AFTER_CHECK);
});

test("E2E-106: leaving the bill during a check ends it", async ({ open }) => {
  const host = await open();
  const uploads = await controlUploads(host);
  await stubCheck(
    host,
    `window.pass = () => options.callback("${TEST_TOKEN}");
     options["before-interactive-callback"]()`,
  );
  const code = await startBill(host);
  await scan(host, RECEIPT_FIXTURE);
  await expect(box(host)).toContainText("Quick check");
  await host.getByRole("link", { name: "Back to home" }).click();
  await expect(host.locator("input#name")).toBeVisible();
  await host.evaluate("window.pass()"); // Too late
  await host.getByText(code).first().click();
  await expect(chooseImage(host)).toBeEnabled();
  await expect(box(host)).toHaveText("");
  expect(uploads.count()).toBe(0);
});
