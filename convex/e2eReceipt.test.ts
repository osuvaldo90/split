import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  E2E_RECEIPT_FIXTURE_SHA256,
  E2E_RECEIPT_RESULT,
  E2E_TRAILER_MARK,
  isLocalDeploymentUrl,
  shouldMockReceiptScan,
  splitE2EPhoto,
} from "./e2eReceipt";

const OTHER_SHA256 = "0".repeat(64);

describe("isLocalDeploymentUrl", () => {
  it("accepts local backend URLs", () => {
    expect(isLocalDeploymentUrl("http://127.0.0.1:3210")).toBe(true);
    expect(isLocalDeploymentUrl("http://localhost:3210")).toBe(true);
    expect(isLocalDeploymentUrl("http://[::1]:3210")).toBe(true);
  });

  it("rejects cloud deployments", () => {
    expect(isLocalDeploymentUrl("https://happy-otter-123.convex.cloud")).toBe(
      false,
    );
    // Hostname must match exactly, not just contain "localhost"
    expect(isLocalDeploymentUrl("https://localhost.example.com")).toBe(false);
    expect(isLocalDeploymentUrl("https://127.0.0.1.example.com")).toBe(false);
  });

  it("rejects a missing or malformed URL", () => {
    expect(isLocalDeploymentUrl(undefined)).toBe(false);
    expect(isLocalDeploymentUrl("")).toBe(false);
    expect(isLocalDeploymentUrl("not a url")).toBe(false);
  });
});

describe("shouldMockReceiptScan", () => {
  it("mocks the fixture image on a local backend", () => {
    expect(
      shouldMockReceiptScan(
        "http://127.0.0.1:3210",
        E2E_RECEIPT_FIXTURE_SHA256,
      ),
    ).toBe(true);
  });

  it("never mocks on a cloud deployment, even for the fixture image", () => {
    expect(
      shouldMockReceiptScan(
        "https://happy-otter-123.convex.cloud",
        E2E_RECEIPT_FIXTURE_SHA256,
      ),
    ).toBe(false);
    expect(shouldMockReceiptScan(undefined, E2E_RECEIPT_FIXTURE_SHA256)).toBe(
      false,
    );
  });

  it("scans any other image for real on a local backend", () => {
    expect(shouldMockReceiptScan("http://127.0.0.1:3210", OTHER_SHA256)).toBe(
      false,
    );
  });
});

describe("E2E receipt fixture", () => {
  it("matches the hash the mock checks for", () => {
    const fixture = readFileSync("e2e/fixtures/receipt.png");
    expect(createHash("sha256").update(fixture).digest("hex")).toBe(
      E2E_RECEIPT_FIXTURE_SHA256,
    );
  });

  it("has a subtotal equal to its items and a total including fees", () => {
    const cents = (dollars: number) => Math.round(dollars * 100);
    const itemsCents = E2E_RECEIPT_RESULT.items.reduce(
      (sum, item) => sum + cents(item.price),
      0,
    );
    const feesCents = E2E_RECEIPT_RESULT.fees.reduce(
      (sum, fee) => sum + cents(fee.amount),
      0,
    );
    expect(itemsCents).toBe(cents(E2E_RECEIPT_RESULT.subtotal));
    expect(itemsCents + feesCents).toBe(cents(E2E_RECEIPT_RESULT.total));
  });
});

describe("splitE2EPhoto", () => {
  const fixture = new Uint8Array(readFileSync("e2e/fixtures/receipt.png"));
  const withTrailer = (url: string) =>
    new Uint8Array(
      Buffer.concat([fixture, Buffer.from(E2E_TRAILER_MARK + url)]),
    );

  it("takes a localhost URL off the end of the fixture", () => {
    const url = "http://127.0.0.1:40123/scan";
    const { image, resultUrl } = splitE2EPhoto(withTrailer(url));
    expect(resultUrl).toBe(url);
    expect(createHash("sha256").update(image).digest("hex")).toBe(
      E2E_RECEIPT_FIXTURE_SHA256,
    );
  });

  it("leaves a photo without a trailer alone", () => {
    for (const photo of [fixture, new Uint8Array([1, 2, 3])]) {
      expect(splitE2EPhoto(photo)).toEqual({ image: photo, resultUrl: null });
    }
  });

  it("doesn't accept any other URL, so the photo is scanned for real", () => {
    for (const url of [
      "https://example.com/scan",
      "http://localhost.evil",
      "",
    ]) {
      const photo = withTrailer(url);
      const { image, resultUrl } = splitE2EPhoto(photo);
      expect(resultUrl).toBeNull();
      expect(image).toEqual(photo);
    }
  });
});
