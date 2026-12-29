// convex/e2eReceipt.ts
// Mock receipt scan for the Playwright E2E tests, so they never call the
// Anthropic API or need ANTHROPIC_API_KEY.
//
// actions/parseReceipt.ts uses a mock result instead of calling Claude only
// when BOTH hold:
//  - the deployment is a local backend (its URL is on localhost), which a
//    cloud deployment can never be, so this can't turn on in production;
//  - the uploaded image is byte-for-byte the E2E fixture
//    (e2e/fixtures/receipt.png), so every other photo, even on a local
//    backend, is still scanned for real.
// The result is E2E_RECEIPT_RESULT, unless the fixture is followed by a trailer
// (E2E_TRAILER_MARK and a URL on localhost). Then it's whatever that URL
// answers, so a test can hold a scan or decide what it finds (see controlScans
// in e2e/items-top.ts).
// No setting or environment variable enables it.

/** SHA-256 of e2e/fixtures/receipt.png. Update it if the fixture changes. */
export const E2E_RECEIPT_FIXTURE_SHA256 =
  "9bffacc1d11a2fdadad9921bc75b0bf7eb887d61375290d5e932880f23d2b972";

/** What the scan returns for the fixture: what's printed on it, in dollars. */
export const E2E_RECEIPT_RESULT = {
  merchant: "E2E Test Bistro",
  items: [
    { name: "Margherita Pizza", price: 18.5, quantity: 1 },
    { name: "Caesar Salad", price: 12, quantity: 1 },
    { name: "Lemonade", price: 4.25, quantity: 1 },
  ],
  subtotal: 34.75,
  fees: [{ label: "Sales Tax", amount: 2.75 }],
  discounts: [],
  total: 37.5,
  handwritten_tip: null,
};

/** Comes between the fixture's bytes and the URL that has the scan's result. */
export const E2E_TRAILER_MARK = "\nsplit-e2e-scan-result:";

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

/** Whether a deployment URL (CONVEX_CLOUD_URL) points at a local backend. */
export function isLocalDeploymentUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return LOCAL_HOSTNAMES.includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Whether to return the mock scan instead of calling the API. */
export function shouldMockReceiptScan(
  deploymentUrl: string | undefined,
  imageSha256: string,
): boolean {
  return (
    isLocalDeploymentUrl(deploymentUrl) &&
    imageSha256 === E2E_RECEIPT_FIXTURE_SHA256
  );
}

/**
 * Splits a photo into the image and the URL in its trailer. Without a trailer
 * naming a localhost URL, it's all image, so it won't match the fixture.
 */
export function splitE2EPhoto(photo: Uint8Array): {
  image: Uint8Array;
  resultUrl: string | null;
} {
  // One character per byte, so positions are the same in both
  const tail = new TextDecoder("latin1").decode(photo.slice(-300));
  const at = tail.lastIndexOf(E2E_TRAILER_MARK);
  const url = at < 0 ? "" : tail.slice(at + E2E_TRAILER_MARK.length);
  if (!isLocalDeploymentUrl(url)) return { image: photo, resultUrl: null };
  return {
    image: photo.slice(0, photo.length - (tail.length - at)),
    resultUrl: url,
  };
}
