import { expect, type Page } from "@playwright/test";

// The row that people and receipt fold into on a bill with items

export function topRow(page: Page) {
  return page.getByTestId("folded-top");
}

export function peopleButton(page: Page) {
  return topRow(page).getByRole("button", { name: /^\d+ (people|person)\b/ });
}

export function receiptButton(page: Page) {
  return topRow(page).getByRole("button", { name: /^Receipt\b/ });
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
