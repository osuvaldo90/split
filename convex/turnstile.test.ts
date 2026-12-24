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

function configure(env: {
  url: string;
  secret?: string;
  allowTestKeys?: string;
}) {
  vi.stubEnv("CONVEX_CLOUD_URL", env.url);
  vi.stubEnv("TURNSTILE_SECRET_KEY", env.secret);
  vi.stubEnv("TURNSTILE_ALLOW_TEST_KEYS", env.allowTestKeys);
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

function saveToBill(
  t: T,
  host: Host,
  storageId: Id<"_storage">,
  passId: Id<"uploadPasses">,
) {
  return t.mutation(api.receipts.saveReceiptImage, {
    ...host,
    storageId,
    passId,
  });
}

function scan(t: T, host: Host, storageId: Id<"_storage">) {
  return t.action(api.actions.parseReceipt.parseReceipt, {
    ...host,
    storageId,
  });
}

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
  // toContain: convex-test adds quotes to errors from an action's mutation
  expect(error.data).toContain(message);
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
  configure({ url: CLOUD_URL, secret: REAL_SECRET });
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
  it.each([undefined, "", "  "])(
    "a missing secret (%j) refuses the upload and alerts",
    async (secret) => {
      const t = convexTest(schema);
      configure({ url: CLOUD_URL, secret, allowTestKeys: "true" });
      answer(TEST_PASS);
      await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
      expect(siteverify).not.toHaveBeenCalled();
      await expectRecorded(t, "TURNSTILE_SECRET_KEY is not set", "high");
    },
  );

  it.each(["missing-input-secret", "invalid-input-secret"])(
    "a secret Cloudflare rejects (%s) refuses the upload and alerts",
    async (code) => {
      const t = convexTest(schema);
      answer(failedWith(code), 400);
      await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
      await expectRecorded(t, "Cloudflare rejected", "high");
    },
  );

  it.each([
    [PASS_SECRET, undefined],
    [PASS_SECRET, "1"],
    [PASS_SECRET, "TRUE"],
    [FAIL_SECRET, undefined],
    [SPENT_SECRET, undefined],
  ])(
    "a cloud deployment refuses test key %s (opt-in: %s) and alerts",
    async (secret, allowTestKeys) => {
      const t = convexTest(schema);
      configure({ url: CLOUD_URL, secret, allowTestKeys });
      answer(TEST_PASS);
      await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
      expect(siteverify).not.toHaveBeenCalled();
      await expectRecorded(t, "is a test key", "high");
    },
  );

  it.each([undefined, "true"])(
    "a real secret never accepts a test result (opt-in: %s)",
    async (allowTestKeys) => {
      const t = convexTest(schema);
      configure({ url: CLOUD_URL, secret: REAL_SECRET, allowTestKeys });
      answer({ ...REAL_PASS, ...TEST_PASS });
      await expectNoUpload(t, CHECK_UNAVAILABLE_MESSAGE);
      await expectRecorded(t, "answered with a test result", "high");
    },
  );

  it("a real secret gets the hostname check even with the opt-in", async () => {
    const t = convexTest(schema);
    configure({ url: CLOUD_URL, secret: REAL_SECRET, allowTestKeys: "true" });
    answer({ ...REAL_PASS, hostname: "example.com" });
    await expectNoUpload(t, CHECK_FAILED_MESSAGE);
  });

  it("a test secret gets the full checks if the answer isn't marked", async () => {
    const t = convexTest(schema);
    configure({ url: LOCAL_URL, secret: PASS_SECRET });
    answer({ ...TEST_PASS, metadata: undefined });
    await expectNoUpload(t, CHECK_FAILED_MESSAGE);
  });

  it("test keys work on a preview with the opt-in", async () => {
    const t = convexTest(schema);
    configure({ url: CLOUD_URL, secret: PASS_SECRET, allowTestKeys: "true" });
    answer(TEST_PASS);
    expect(await startUpload(t, await newBill(t))).toHaveProperty("uploadUrl");
  });

  it("a local backend uses the always-pass test key by default", async () => {
    const t = convexTest(schema);
    configure({ url: LOCAL_URL });
    answer(TEST_PASS);
    expect(await startUpload(t, await newBill(t))).toHaveProperty("uploadUrl");
    expect(JSON.parse(String(siteverify.mock.calls[0][1]?.body)).secret).toBe(
      PASS_SECRET,
    );
  });

  it("the always-fail test key gives no upload link", async () => {
    const t = convexTest(schema);
    configure({ url: LOCAL_URL, secret: FAIL_SECRET });
    answer({
      ...failedWith("invalid-input-response"),
      metadata: { result_with_testing_key: true },
    });
    await expectNoUpload(t, CHECK_FAILED_MESSAGE);
  });
});

describe("saving the photo", () => {
  const EXPIRED = "This upload has expired";
  const NOT_FOUND = "We couldn't find the uploaded photo";

  async function receiptOf(t: T, { sessionId }: Host) {
    const session = await t.query(api.sessions.get, { id: sessionId });
    return session?.receiptImageId;
  }

  it("needs this bill's own pass", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const other = await newBill(t);
    const { passId } = await startUpload(t, other);
    await expectRejected(
      saveToBill(t, host, await savePhoto(t), passId),
      EXPIRED,
    );
    expect(await receiptOf(t, host)).toBeUndefined();
  });

  it("uses each pass for one photo", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const { passId } = await startUpload(t, host);
    const first = await savePhoto(t);
    await saveToBill(t, host, first, passId);
    await expectRejected(
      saveToBill(t, host, await savePhoto(t), passId),
      EXPIRED,
    );
    expect(await receiptOf(t, host)).toBe(first);
  });

  it("needs a photo uploaded after the check", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const before = await savePhoto(t);
    const { passId } = await startUpload(t, host);
    await expectRejected(saveToBill(t, host, before, passId), NOT_FOUND);

    const deleted = await savePhoto(t);
    await t.run((ctx) => ctx.storage.delete(deleted));
    await expectRejected(saveToBill(t, host, deleted, passId), NOT_FOUND);
    expect(await receiptOf(t, host)).toBeUndefined();
  });

  it("passes last an hour, and old ones are cleaned up", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const { passId } = await startUpload(t, host);
    vi.setSystemTime(Date.now() + UPLOAD_PASS_LIFETIME_MS + 1000);
    await expectRejected(
      saveToBill(t, host, await savePhoto(t), passId),
      EXPIRED,
    );

    const next = await startUpload(t, host);
    expect((await passes(t)).map((p) => p._id)).toEqual([next.passId]);
  });
});

describe("a scan runs only for a photo that came through the check", () => {
  const NEEDS_CHECK = "This photo needs a new check";

  async function checkedPhoto(t: T, host: Host) {
    const { passId } = await startUpload(t, host);
    const storageId = await savePhoto(t);
    await saveToBill(t, host, storageId, passId);
    return storageId;
  }

  it("scans a checked photo once", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const storageId = await checkedPhoto(t, host);
    await scan(t, host, storageId);
    expect(claude.create).toHaveBeenCalledTimes(1);
    expect(await passes(t)).toEqual([]);

    await expectRejected(scan(t, host, storageId), NEEDS_CHECK);
    expect(claude.create).toHaveBeenCalledTimes(1);

    // A retake gets its own check, and can then be scanned
    await scan(t, host, await checkedPhoto(t, host));
    expect(claude.create).toHaveBeenCalledTimes(2);
    expect(siteverify).toHaveBeenCalledTimes(2);
  });

  it("scans once when two scans of a photo start together", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const storageId = await checkedPhoto(t, host);
    const results = await Promise.allSettled([
      scan(t, host, storageId),
      scan(t, host, storageId),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(claude.create).toHaveBeenCalledTimes(1);
  });

  it("doesn't scan or count a photo without a pass", async () => {
    const t = convexTest(schema);
    const host = await newBill(t);
    const storageId = await savePhoto(t);
    await t.run((ctx) =>
      ctx.db.patch(host.sessionId, { receiptImageId: storageId }),
    );
    await expectRejected(scan(t, host, storageId), NEEDS_CHECK);

    // Another bill's pass for the photo, or an unused pass, doesn't count
    answer(REAL_PASS);
    const other = await newBill(t);
    const { passId } = await startUpload(t, other);
    await t.run((ctx) => ctx.db.patch(passId, { storageId }));
    await startUpload(t, host);
    await expectRejected(scan(t, host, storageId), NEEDS_CHECK);

    expect(claude.create).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.query("scanCounts").collect())).toEqual(
      [],
    );
  });

  it("doesn't scan a photo checked over an hour ago", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const storageId = await checkedPhoto(t, host);
    vi.setSystemTime(Date.now() + UPLOAD_PASS_LIFETIME_MS + 1000);
    await expectRejected(scan(t, host, storageId), NEEDS_CHECK);
    expect(claude.create).not.toHaveBeenCalled();
  });

  it("keeps the pass when a scan is refused at the daily limit", async () => {
    const t = convexTest(schema);
    answer(REAL_PASS);
    const host = await newBill(t);
    const storageId = await checkedPhoto(t, host);
    vi.stubEnv("SCAN_DAILY_LIMIT", "0");
    expect(await scan(t, host, storageId)).toMatchObject({
      rejection_reason: "daily_limit",
    });
    expect(await passes(t)).toHaveLength(1);
    expect(claude.create).not.toHaveBeenCalled();

    vi.stubEnv("SCAN_DAILY_LIMIT", "5");
    await scan(t, host, storageId);
    expect(claude.create).toHaveBeenCalledTimes(1);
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
