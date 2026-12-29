import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { UPLOAD_PASS_LIFETIME_MS } from "./receipts";
import {
  ALLOWED_HOSTNAMES,
  CHECK_FAILED_MESSAGE,
  CHECK_UNAVAILABLE_MESSAGE,
} from "./turnstile";
import { TURNSTILE_ACTION } from "./validation";

// Stands in for the Claude API, so tests can check whether it was called.
const claude = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: claude.create };
  },
}));

type T = ReturnType<typeof convexTest>;
type Host = {
  sessionId: Id<"sessions">;
  participantId: Id<"participants">;
};

const CLOUD_URL = "https://happy-otter-123.convex.cloud";
const LOCAL_URL = "http://127.0.0.1:3210";
const SITE_KEY = "0x-made-up-site-key";
const REAL_SECRET = "0x-made-up-secret-for-tests";
const PASS_SECRET = "1x0000000000000000000000000000000AA";
const FAIL_SECRET = "2x0000000000000000000000000000000AA";
const SPENT_SECRET = "3x0000000000000000000000000000000AA";
const TOKEN = "token-from-the-browser";

const REAL_PASS = {
  success: true,
  "error-codes": [],
  hostname: "splitsnax.com",
  action: TURNSTILE_ACTION,
};
// What Cloudflare answers with the test secrets
const TEST_PASS = {
  success: true,
  "error-codes": [],
  hostname: "example.com",
  metadata: { result_with_testing_key: true },
};

const siteverify = vi.fn<typeof fetch>();

function answer(body: unknown, status = 200) {
  siteverify.mockImplementation(
    async () => new Response(JSON.stringify(body), { status }),
  );
}

function failedWith(...codes: string[]) {
  return { success: false, "error-codes": codes, messages: [] };
}

/** The check is on unless a key is left out. */
function configure(env: { url: string; siteKey?: string; secret?: string }) {
  vi.stubEnv("CONVEX_CLOUD_URL", env.url);
  vi.stubEnv("TURNSTILE_SITE_KEY", env.siteKey);
  vi.stubEnv("TURNSTILE_SECRET_KEY", env.secret);
}

async function newBill(t: T): Promise<Host> {
  const { sessionId, hostParticipantId } = await t.mutation(
    api.sessions.create,
    { hostName: "Host" },
  );
  return { sessionId, participantId: hostParticipantId };
}

function startUpload(t: T, host: Host, token = TOKEN) {
  return t.action(api.receipts.startUpload, { ...host, token });
}

function savePhoto(t: T): Promise<Id<"_storage">> {
  return t.run((ctx) =>
    ctx.storage.store(new Blob([new Uint8Array(4)], { type: "image/png" })),
  );
}

function startScan(
  t: T,
  host: Host,
  storageId: Id<"_storage">,
  passId?: Id<"uploadPasses">,
) {
  return t.mutation(api.receiptScans.start, { ...host, storageId, passId });
}

/** What a scan changes on the bill as soon as it starts. */
async function scanned(t: T, { sessionId }: Host) {
  const session = await t.query(api.sessions.get, { id: sessionId });
  const scans = await t.run((ctx) => ctx.db.query("receiptScans").collect());
  return { photo: session?.receiptImageId, scans: scans.length };
}
const NOTHING = { photo: undefined, scans: 0 };

function passes(t: T) {
  return t.run((ctx) => ctx.db.query("uploadPasses").collect());
}

function recorded(t: T) {
  return t.run((ctx) => ctx.db.query("errorGroups").collect());
}

async function alerts(t: T) {
  const fns = await t.run((ctx) =>
    ctx.db.system.query("_scheduled_functions").collect(),
  );
  return fns.filter((f) => f.name.startsWith("alerts"));
}

async function expectRejected(promise: Promise<unknown>, message: string) {
  const error = await promise.then(
    () => null,
    (e) => e,
  );
  expect(error).toBeInstanceOf(ConvexError);
  // convex-test leaves an action's errors as JSON
  const text = String(error.data);
  expect(text.startsWith('"') ? JSON.parse(text) : text).toContain(message);
}

/** The upload is refused: no link, no pass, and a message for the host. */
async function expectNoUpload(t: T, message: string, token?: string) {
  await expectRejected(startUpload(t, await newBill(t), token), message);
  expect(await passes(t)).toEqual([]);
}

async function expectRecorded(t: T, message: string, priority: string) {
  const groups = await recorded(t);
  expect(groups).toHaveLength(1);
  expect(groups[0].message).toContain(message);
  expect(groups[0].priority).toBe(priority);
  const sent = await alerts(t);
  expect(sent).toHaveLength(1);
  expect(sent[0].args[0].priority).toBe(priority);
  // Neither the key nor the token is stored or sent
  const events = await t.run((ctx) => ctx.db.query("errorEvents").collect());
  const stored = JSON.stringify([groups, events, sent.map((f) => f.args)]);
  for (const value of [REAL_SECRET, PASS_SECRET, FAIL_SECRET, TOKEN]) {
    expect(stored).not.toContain(value);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  vi.stubGlobal("fetch", siteverify);
  siteverify.mockReset();
  claude.create.mockReset().mockResolvedValue({
    stop_reason: "refusal",
    content: [],
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  configure({ url: CLOUD_URL, siteKey: SITE_KEY, secret: REAL_SECRET });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a passed check", () => {
  it.each(ALLOWED_HOSTNAMES)("gives an upload link on %s", async (hostname) => {
    const t = convexTest(schema);
    answer({ ...REAL_PASS, hostname });
    const host = await newBill(t);
    const { uploadUrl, passId } = await startUpload(t, host);
    expect(uploadUrl).toMatch(/^https:/);
    expect(await passes(t)).toMatchObject([{ _id: passId, ...host }]);
    expect(await recorded(t)).toEqual([]);

    expect(siteverify).toHaveBeenCalledTimes(1);
    const [url, init] = siteverify.mock.calls[0];
    expect(url).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    );
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      secret: REAL_SECRET,
      response: TOKEN,
    });
  });

  it("is only for the bill's host, asked before Cloudflare is", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const other = await newBill(t);
    const guestId = await t.mutation(api.participants.join, {
      sessionId: host.sessionId,
      name: "Sam",
    });
    await expectRejected(
      startUpload(t, { ...host, participantId: guestId }),
      "Only the host can add a receipt photo",
    );
    await expectRejected(
      startUpload(t, { ...host, participantId: other.participantId }),
      "Participant not in this session",
    );
    expect(siteverify).not.toHaveBeenCalled();
    expect(await passes(t)).toEqual([]);
  });
});

describe("a check that doesn't pass gives no upload link", () => {
  it.each([
    ["failed", failedWith("invalid-input-response")],
    ["expired or already used token", failedWith("timeout-or-duplicate")],
    ["no reason given", { success: false }],
    ["success isn't exactly true", { ...REAL_PASS, success: "true" }],
    ["wrong action", { ...REAL_PASS, action: "something_else" }],
    ["no action", { ...REAL_PASS, action: undefined }],
  ])("%s", async (_name, body) => {
    const t = convexTest(schema);
    answer(body);
    await expectNoUpload(t, CHECK_FAILED_MESSAGE);
    expect(await recorded(t)).toEqual([]);
  });

  it.each([
    ["empty", ""],
    ["too long", "x".repeat(2049)],
  ])("%s token, without asking Cloudflare", async (_name, token) => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    await expectNoUpload(t, CHECK_FAILED_MESSAGE, token);
    expect(siteverify).not.toHaveBeenCalled();
  });

  it.each(["example.com", "splitsnax.com.example.com", "", undefined])(
    "wrong hostname (%s), and records it",
    async (hostname) => {
      const t = convexTest(schema);
      answer({ ...REAL_PASS, hostname });
      await expectNoUpload(t, CHECK_FAILED_MESSAGE);
      await expectRecorded(t, "ALLOWED_HOSTNAMES", "low");
    },
  );
});

describe("when Cloudflare can't answer, there is no upload link", () => {
  it("unreachable", async () => {
    const t = convexTest(schema);
    siteverify.mockRejectedValue(new TypeError("fetch failed"));
    await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
    await expectRecorded(t, "couldn't be reached", "default");
  });

  it("no answer within 10 seconds", async () => {
    const t = convexTest(schema);
    siteverify.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
          vi.advanceTimersByTime(10_000);
        }),
    );
    await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
    await expectRecorded(t, "couldn't be reached", "default");
  });

  it("not JSON", async () => {
    const t = convexTest(schema);
    siteverify.mockImplementation(async () => new Response("<html>"));
    await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
    await expectRecorded(t, "no valid answer", "default");
  });

  it("an error status, whatever the body says", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS, 503);
    await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
    await expectRecorded(t, "answered with an error", "default");
  });

  it("an internal error", async () => {
    const t = convexTest(schema);
    answer(failedWith("internal-error"));
    await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
    await expectRecorded(t, "answered with an error", "default");
  });
});

describe("keys", () => {
  it.each(["missing-input-secret", "invalid-input-secret"])(
    "a secret Cloudflare rejects (%s) refuses the upload and alerts",
    async (code) => {
      const t = convexTest(schema);
      answer(failedWith(code), 400);
      await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
      await expectRecorded(t, "Cloudflare rejected", "high");
    },
  );

  it.each([PASS_SECRET, FAIL_SECRET, SPENT_SECRET])(
    "a cloud deployment refuses test key %s and alerts",
    async (secret) => {
      const t = convexTest(schema);
      configure({ url: CLOUD_URL, siteKey: SITE_KEY, secret });
      answer(TEST_PASS);
      await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
      expect(siteverify).not.toHaveBeenCalled();
      await expectRecorded(t, "is a test key", "high");
    },
  );

  it("a real secret never accepts a test result", async () => {
    const t = convexTest(schema);
    answer({ ...REAL_PASS, ...TEST_PASS });
    await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
    await expectRecorded(t, "answered with a test result", "high");
  });

  it("a test secret gets the full checks if the answer isn't marked", async () => {
    const t = convexTest(schema);
    configure({ url: LOCAL_URL, siteKey: SITE_KEY, secret: PASS_SECRET });
    answer({ ...TEST_PASS, metadata: undefined });
    await expectNoUpload(t, CHECK_FAILED_MESSAGE);
  });

  it("test keys work on a local backend", async () => {
    const t = convexTest(schema);
    configure({ url: LOCAL_URL, siteKey: SITE_KEY, secret: PASS_SECRET });
    answer(TEST_PASS);
    expect(await startUpload(t, await newBill(t))).toHaveProperty("uploadUrl");
  });

  it("gives no upload link without a secret", async () => {
    const t = convexTest(schema);
    configure({ url: CLOUD_URL, siteKey: SITE_KEY });
    answer(REAL_PASS);
    await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
    expect(siteverify).not.toHaveBeenCalled();
  });
});

describe("the check is on only with both keys", () => {
  it("tells the page the site key, never the secret", async () => {
    const t = convexTest(schema);
    expect(await t.query(api.receipts.photoCheck)).toBe(SITE_KEY);
  });

  it.each([
    ["no keys", undefined, undefined, null],
    ["blank keys", " ", "", null],
    ["only the site key", SITE_KEY, undefined, "TURNSTILE_SECRET_KEY"],
    ["only the secret", undefined, REAL_SECRET, "TURNSTILE_SITE_KEY"],
    ["a blank secret", SITE_KEY, "  ", "TURNSTILE_SECRET_KEY"],
  ])(
    "%s: uploads and scans need no check",
    async (_, siteKey, secret, missing) => {
      const t = convexTest(schema);
      configure({ url: CLOUD_URL, siteKey, secret });
      expect(await t.query(api.receipts.photoCheck)).toBeNull();
      const host = await newBill(t);
      expect(await t.mutation(api.receipts.generateUploadUrl)).toMatch(
        /^https:/,
      );
      const photo = await savePhoto(t);
      await startScan(t, host, photo);
      expect(await scanned(t, host)).toEqual({ photo, scans: 1 });
      expect(siteverify).not.toHaveBeenCalled();
      if (missing) {
        await expectRecorded(t, `${missing} is not set`, "default");
      } else {
        expect(await recorded(t)).toEqual([]);
      }
    },
  );

  it("a scan can start with a pass from before it was turned off", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const { passId } = await startUpload(t, host);
    const photo = await savePhoto(t);
    configure({ url: CLOUD_URL });
    await startScan(t, host, photo, passId);
    expect(await scanned(t, host)).toEqual({ photo, scans: 1 });
  });
});

describe("while the check is on, only a checked photo is scanned", () => {
  const EXPIRED = "This upload has expired";
  const REFRESH = "Refresh this page to scan";

  it("scans one photo per pass", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const { passId } = await startUpload(t, host);
    const photo = await savePhoto(t);
    await startScan(t, host, photo, passId);
    expect(await passes(t)).toEqual([]);
    expect(await scanned(t, host)).toEqual({ photo, scans: 1 });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));
    expect(claude.create).toHaveBeenCalledTimes(1);

    for (const again of [photo, await savePhoto(t)]) {
      await expectRejected(startScan(t, host, again, passId), EXPIRED);
    }
    expect(await scanned(t, host)).toEqual({ photo, scans: 1 });

    // A retake gets its own check
    const next = await startUpload(t, host);
    const retake = await savePhoto(t);
    await startScan(t, host, retake, next.passId);
    expect(await scanned(t, host)).toEqual({ photo: retake, scans: 1 });
    expect(siteverify).toHaveBeenCalledTimes(2);
  });

  it("refuses pages that don't know about the check", async () => {
    const t = convexTest(schema);
    const host = await newBill(t);
    const storageId = await savePhoto(t);
    await expectRejected(t.mutation(api.receipts.generateUploadUrl), REFRESH);
    await expectRejected(startScan(t, host, storageId), REFRESH);
    await expectRejected(
      t.mutation(api.receipts.saveReceiptImage, { ...host, storageId }),
      REFRESH,
    );
    expect(await scanned(t, host)).toEqual(NOTHING);

    // Also with a photo that was saved before the check was turned on
    await t.run((ctx) =>
      ctx.db.patch(host.sessionId, { receiptImageId: storageId }),
    );
    await expectRejected(
      t.action(api.actions.parseReceipt.parseReceipt, { ...host, storageId }),
      REFRESH,
    );
    expect((await scanned(t, host)).scans).toBe(0);
    expect(claude.create).not.toHaveBeenCalled();
    expect(await recorded(t)).toEqual([]);
  });

  it("needs the host's own pass", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const { passId } = await startUpload(t, await newBill(t));
    await expectRejected(
      startScan(t, host, await savePhoto(t), passId),
      EXPIRED,
    );
    expect(await scanned(t, host)).toEqual(NOTHING);
    expect(await passes(t)).toHaveLength(1);
  });

  it("needs a photo uploaded after the check", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const before = await savePhoto(t);
    vi.setSystemTime(Date.now() + 1000);
    const { passId } = await startUpload(t, host);
    await expectRejected(startScan(t, host, before, passId), EXPIRED);

    const deleted = await savePhoto(t);
    await t.run((ctx) => ctx.storage.delete(deleted));
    await expectRejected(startScan(t, host, deleted, passId), EXPIRED);
    expect(await scanned(t, host)).toEqual(NOTHING);
  });

  it("needs a pass that is less than an hour old", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const { passId } = await startUpload(t, host);
    // Only the clock, so the pass hasn't been cleared yet
    vi.setSystemTime(Date.now() + UPLOAD_PASS_LIFETIME_MS + 1000);
    await expectRejected(
      startScan(t, host, await savePhoto(t), passId),
      EXPIRED,
    );
    expect(await scanned(t, host)).toEqual(NOTHING);
  });

  it("clears a pass that wasn't used after an hour", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    await startUpload(t, await newBill(t));
    expect(await passes(t)).toHaveLength(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await passes(t)).toEqual([]);
    expect(await recorded(t)).toEqual([]);
  });
});

it("checks the host again when issuing the pass", async () => {
  const t = convexTest(schema);
  const host = await newBill(t);
  await expectRejected(
    t.mutation(internal.receipts.issuePass, {
      ...host,
      participantId: (await newBill(t)).participantId,
    }),
    "Participant not in this session",
  );
  expect(await passes(t)).toEqual([]);
});
