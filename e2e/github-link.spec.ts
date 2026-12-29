import { test, expect, type Page } from "@playwright/test";
import { expectPeople } from "./items-top";

const githubLink = (page: Page) =>
  page.getByRole("link", { name: "View on GitHub" });

test.describe("GitHub link", () => {
  test("home page links to the repo in a new tab", async ({ page }) => {
    await page.goto("/");
    const link = githubLink(page);
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute(
      "href",
      "https://github.com/osuvaldo90/split",
    );
    await expect(link).toHaveAttribute("target", "_blank");
  });

  test("is not on the bill or join screens", async ({ page, browser }) => {
    await page.goto("/");
    await page.fill("input#name", "Host");
    await page.click('button:has-text("Start Bill")');
    await expect(page).toHaveURL(/\/bill\/[A-Z0-9]{6}/);

    // Each screen's own content comes first, so a blank page can't pass
    await expectPeople(page, 1);
    await expect(githubLink(page)).toHaveCount(0);

    const guestContext = await browser.newContext();
    try {
      const guestPage = await guestContext.newPage();
      await guestPage.goto(page.url());
      await expect(guestPage.getByText("Join this bill")).toBeVisible();
      await expect(githubLink(guestPage)).toHaveCount(0);
    } finally {
      await guestContext.close();
    }
  });

  test.describe("on a short phone", () => {
    test.use({ viewport: { width: 320, height: 568 } });

    test("sits at the top, above the title, and scrolls with the page", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        const bills = [1, 2, 3, 4].map((n) => ({
          code: `PAST0${n}`,
          createdAt: n,
          participantName: "Alice",
          participantId: `p${n}`,
        }));
        localStorage.setItem("split_bill_history", JSON.stringify(bills));
      });
      await page.goto("/");

      const title = page.getByRole("heading", { name: "Split" });
      // Newest first, so PAST01 is the last one listed
      const lastBill = page.getByRole("link", { name: "Bill PAST01" });
      const link = githubLink(page);
      await expect(lastBill).toBeVisible();
      await expect(link).toBeInViewport({ ratio: 1 });

      const linkBox = (await link.boundingBox())!;
      const titleBox = (await title.boundingBox())!;
      expect(linkBox.y + linkBox.height).toBeLessThanOrEqual(titleBox.y);
      expect(linkBox.height).toBeGreaterThanOrEqual(44);

      await lastBill.scrollIntoViewIfNeeded();
      await expect(link).not.toBeInViewport();
    });
  });
});
