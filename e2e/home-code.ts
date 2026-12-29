import { expect, type Page } from "@playwright/test";

// The home page's code step, behind "Have a bill code?"

export function codeBox(page: Page) {
  return page.locator("input#code");
}

export function goToBillButton(page: Page) {
  return page.getByRole("button", { name: "Go to Bill" });
}

export async function openCodeStep(page: Page) {
  await page.getByRole("button", { name: "Have a bill code?" }).click();
  await expect(codeBox(page)).toBeFocused();
}

/** From the home page's name step to the bill's own page, through its code. */
export async function goToBillByCode(page: Page, code: string, host: string) {
  await openCodeStep(page);
  await codeBox(page).fill(code);
  await expect(page.getByText(`Bill found, hosted by ${host}.`)).toBeVisible();
  await goToBillButton(page).click();
  await expect(page).toHaveURL(`/bill/${code}/items`);
}
