import { test, expect, type Page } from "@playwright/test";

const LIGHT = { background: "rgb(255, 255, 255)", themeColor: "#ffffff" };
const DARK = { background: "rgb(16, 24, 40)", themeColor: "#101828" };

/** Checks the page's surface, native controls and browser UI colour. */
async function expectTheme(page: Page, theme: "light" | "dark") {
  const { background, themeColor } = theme === "dark" ? DARK : LIGHT;
  // Layout's page container. Read through a canvas to get sRGB from oklch.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const container = document.querySelector("main")!.parentElement!;
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.fillStyle = getComputedStyle(container).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        return `rgb(${r}, ${g}, ${b})`;
      }),
    )
    .toBe(background);
  await expect(page.locator("html")).toHaveCSS("color-scheme", theme);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    themeColor,
  );
}

test.describe("Dark mode", () => {
  test("follows the device by default, live", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    await expect(page.getByRole("radio", { name: "System" })).toBeChecked();
    await expectTheme(page, "dark");

    await page.emulateMedia({ colorScheme: "light" });
    await expectTheme(page, "light");
  });

  test("a choice persists, applies to bills and other tabs, and can be undone", async ({
    page,
    context,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    const otherTab = await context.newPage();
    await otherTab.emulateMedia({ colorScheme: "light" });
    await otherTab.goto("/");
    await expectTheme(otherTab, "light");

    const picker = page.getByRole("group", { name: "Theme" });
    await picker.getByText("Dark").click();
    await expectTheme(page, "dark");
    await expectTheme(otherTab, "dark");
    await expect(otherTab.getByRole("radio", { name: "Dark" })).toBeChecked();

    await page.reload();
    await expect(picker.getByRole("radio", { name: "Dark" })).toBeChecked();
    await expectTheme(page, "dark");

    await page.fill("input#name", "Alice");
    await page.click('button:has-text("Start Bill")');
    await expect(page.getByText("Who's Here")).toBeVisible();
    await expectTheme(page, "dark");
    await page.reload();
    await expect(page.getByText("Who's Here")).toBeVisible();
    await expectTheme(page, "dark");

    // Keyboard: arrow keys move through the options, wrapping to System
    await page.getByRole("link", { name: "Back to home" }).click();
    await picker.getByRole("radio", { name: "Dark" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(picker.getByRole("radio", { name: "System" })).toBeChecked();
    await expectTheme(page, "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await expectTheme(page, "dark");
  });

  test("is dark before the app loads, even without localStorage", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new Error("storage blocked");
        },
      });
    });
    // Without the app's scripts only the inline one in index.html runs
    await page.route("**/src/main.tsx*", (route) => route.abort());
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    await expect(page.locator("html")).toHaveClass("dark");
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  });
});
