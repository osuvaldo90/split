import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import { moduleFromStack, toUnexpectedConvexError } from "./functions";
import {
  EVENT_RETENTION_MS,
  HOUR_MS,
  MAX_BROWSER_ALERTS_PER_HOUR,
  MAX_BROWSER_EVENTS_PER_HOUR,
  normalizeMessage,
  redactSessionCodes,
} from "./errors";

type T = ReturnType<typeof convexTest>;

async function scheduledAlerts(t: T) {
  const fns = await t.run((ctx) =>
    ctx.db.system.query("_scheduled_functions").collect(),
  );
  return fns.filter((f) => f.name.startsWith("alerts"));
}

async function groups(t: T) {
  return t.run((ctx) => ctx.db.query("errorGroups").collect());
}

function report(t: T, message: string, extra: Record<string, string> = {}) {
  return t.mutation(api.errors.report, {
    source: "frontend",
    functionName: "items:add",
    message,
    ...extra,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("function wrappers", () => {
  it("turns unexpected errors into readable ConvexErrors", () => {
    const converted = toUnexpectedConvexError(new TypeError("x is undefined"));
    expect(converted).toBeInstanceOf(ConvexError);
    expect(converted.data.kind).toBe("unexpected");
    expect(converted.data.message).toBe("TypeError: x is undefined");
    // The server stack stays in the logs; browsers don't get it.
    expect(converted.data).not.toHaveProperty("stack");
  });

  it("scrubs IDs and quoted values from messages browsers see", () => {
    const converted = toUnexpectedConvexError(
      new Error(`Item jh783wxjydf5p1pdmrxj28dye18m4trw has name "Secret"`),
    );
    expect(converted.data.message).toBe("Error: Item <id> has name <value>");
  });

  it("finds the failing module in an action's stack", () => {
    const stack = `Error: 404 not found
    at wrapped (../convex/functions.ts:88:20)
    at handler (../convex/actions/parseReceipt.ts:220:30)`;
    expect(moduleFromStack(stack)).toBe("actions/parseReceipt");
  });

  it("passes expected rejections through as ConvexError with a string", async () => {
    const t = convexTest(schema);
    const { sessionId } = await t.mutation(api.sessions.create, {
      hostName: "Host",
    });
    await t.mutation(api.participants.join, { sessionId, name: "Sam" });

    const error = await t
      .mutation(api.participants.join, { sessionId, name: "sam" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ConvexError);
    expect(error.data).toMatch(/That name is already taken/);
  });
});

describe("errors:report", () => {
  it("records the error and sends one alert", async () => {
    const t = convexTest(schema);
    await report(t, "Cannot read properties of undefined", {
      url: "https://split.example/bill/ABC123/items?x=1",
      stack: "at render (https://split.example/bill/ABC123/items)",
    });

    const [group] = await groups(t);
    expect(group.count).toBe(1);
    expect(group.functionName).toBe("items:add");

    const events = await t.run((ctx) => ctx.db.query("errorEvents").collect());
    expect(events).toHaveLength(1);
    // Session codes are the only access control; they must not be stored.
    expect(events[0].url).toBe("/bill/:code/items");
    expect(events[0].stack).not.toContain("ABC123");

    const alerts = await scheduledAlerts(t);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].args[0].title).toBe("Browser error in items:add");
    expect(alerts[0].args[0].body).toContain("unverified");
    expect(alerts[0].args[0].body).toContain("Cannot read properties");
  });

  it("groups repeats and throttles their alerts for an hour", async () => {
    const t = convexTest(schema);
    await report(t, "Server Error [Request ID: aaa111]");
    await report(t, "Server Error [Request ID: bbb222]");
    await report(t, "Server Error [Request ID: ccc333]");

    const all = await groups(t);
    expect(all).toHaveLength(1);
    expect(all[0].count).toBe(3);
    expect(all[0].unalertedCount).toBe(2);
    expect(await scheduledAlerts(t)).toHaveLength(1);

    // After the cooldown the next occurrence alerts again.
    vi.setSystemTime(Date.now() + HOUR_MS);
    await report(t, "Server Error [Request ID: ddd444]");
    expect(await scheduledAlerts(t)).toHaveLength(2);
  });

  it("stores the Convex request ID for log lookup", async () => {
    const t = convexTest(schema);
    await report(
      t,
      "[CONVEX M(items:add)] [Request ID: 9a90ceedf7942691] Server Error",
    );
    const [event] = await t.run((ctx) => ctx.db.query("errorEvents").collect());
    expect(event.requestId).toBe("9a90ceedf7942691");
  });

  it("drops function names that aren't real function names", async () => {
    const t = convexTest(schema);
    await t.mutation(api.errors.report, {
      source: "frontend",
      functionName: "Login: visit evil.example",
      message: "boom",
    });
    const [alert] = await scheduledAlerts(t);
    expect(alert.args[0].title).toBe("Browser error in the app");
  });

  it("caps immediate alerts per hour", async () => {
    const t = convexTest(schema);
    for (let i = 0; i <= MAX_BROWSER_ALERTS_PER_HOUR; i++) {
      await t.mutation(api.errors.report, {
        source: "frontend",
        functionName: `items:fn${String.fromCharCode(97 + i)}`,
        message: "boom",
      });
    }
    expect(await scheduledAlerts(t)).toHaveLength(MAX_BROWSER_ALERTS_PER_HOUR);
    const unalerted = (await groups(t)).filter((g) => g.unalertedCount > 0);
    expect(unalerted).toHaveLength(1);
  });
});

describe("flood protection", () => {
  it("a flood of browser reports can't hide a backend failure", async () => {
    const t = convexTest(schema);
    for (let i = 0; i < MAX_BROWSER_EVENTS_PER_HOUR + 5; i++) {
      await t.mutation(api.errors.report, {
        source: "frontend",
        message: `spam ${String.fromCharCode(97 + (i % 26))}${"z".repeat(Math.floor(i / 26))}`,
      });
    }
    const before = (await scheduledAlerts(t)).length;
    expect(before).toBe(MAX_BROWSER_ALERTS_PER_HOUR);

    await t.mutation(internal.errors.record, {
      source: "healthcheck",
      functionName: "receipt model check",
      message: "Model claude-x not found; update RECEIPT_MODEL",
    });
    const alerts = await scheduledAlerts(t);
    expect(alerts).toHaveLength(before + 1);
    expect(alerts[alerts.length - 1].args[0].body).toContain(
      "update RECEIPT_MODEL",
    );

    // A receipt-scan failure during the flood still alerts with its details.
    await t.mutation(internal.errors.record, {
      source: "backend",
      functionName: "actions/parseReceipt",
      message: "credit balance is too low",
      clientTriggered: true,
    });
    const afterScan = await scheduledAlerts(t);
    expect(afterScan).toHaveLength(before + 2);
    expect(afterScan[afterScan.length - 1].args[0].body).toContain(
      "credit balance",
    );

    // New browser error kinds past the cap share one overflow group.
    const all = await groups(t);
    expect(all.filter((g) => g.signature === "overflow")).toHaveLength(1);
    expect(all.find((g) => g.source === "healthcheck")?.message).toContain(
      "RECEIPT_MODEL",
    );
  });
});

describe("budgets", () => {
  it("public-action failures have their own budget", async () => {
    const t = convexTest(schema);
    await t.mutation(internal.errors.record, {
      source: "backend",
      functionName: "actions/parseReceipt",
      message: "boom",
      clientTriggered: true,
    });
    await t.mutation(internal.errors.record, {
      source: "healthcheck",
      message: "model missing",
    });
    const budgets = await t.run((ctx) =>
      ctx.db.query("errorBudgets").collect(),
    );
    const byName = Object.fromEntries(budgets.map((b) => [b.budget, b]));
    expect(byName.publicAction.eventsThisHour).toBe(1);
    expect(byName.server.eventsThisHour).toBe(1);
    expect(byName.browser).toBeUndefined();
  });
});

describe("retention", () => {
  it("deletes old events and stale groups", async () => {
    const t = convexTest(schema);
    await report(t, "old");
    vi.setSystemTime(Date.now() + EVENT_RETENTION_MS + HOUR_MS);
    await report(t, "new");
    await t.mutation(internal.errors.hourly, {});
    const events = await t.run((ctx) => ctx.db.query("errorEvents").collect());
    expect(events.map((e) => e.message)).toEqual(["new"]);
    // Groups are kept longer (90 days), so both still exist.
    expect(await groups(t)).toHaveLength(2);

    vi.setSystemTime(Date.now() + 61 * 24 * HOUR_MS);
    await report(t, "new");
    await t.mutation(internal.errors.hourly, {});
    expect((await groups(t)).map((g) => g.message)).toEqual(["new"]);
  });
});

describe("hourly digest", () => {
  it("sends one digest of throttled repeats and resets them", async () => {
    const t = convexTest(schema);
    await report(t, "boom");
    await report(t, "boom");
    await report(t, "boom");

    await t.mutation(internal.errors.hourly, {});
    const alerts = await scheduledAlerts(t);
    expect(alerts).toHaveLength(2);
    expect(alerts[1].args[0].title).toBe("2 more errors in the last hour");
    expect(alerts[1].args[0].body).toContain("2x items:add: boom");
    expect((await groups(t))[0].unalertedCount).toBe(0);

    // The cron entry point runs the same job.
    await report(t, "boom");
    await t.action(internal.errors.runHourly, {});
    expect(await scheduledAlerts(t)).toHaveLength(3);

    // Nothing new: no digest.
    await t.mutation(internal.errors.hourly, {});
    expect(await scheduledAlerts(t)).toHaveLength(3);
  });
});

describe("health check and test alerts", () => {
  it("health check failures alert at high priority", async () => {
    const t = convexTest(schema);
    await t.mutation(internal.errors.record, {
      source: "healthcheck",
      functionName: "receipt model check",
      message: "Model claude-x not found",
    });
    const [alert] = await scheduledAlerts(t);
    expect(alert.args[0].priority).toBe("high");
    expect(alert.args[0].title).toBe(
      "Health check failed: receipt model check",
    );
  });

  it("every sendTest run alerts, even within the cooldown", async () => {
    const t = convexTest(schema);
    await t.mutation(internal.errors.sendTest, {});
    vi.setSystemTime(Date.now() + 1000);
    await t.mutation(internal.errors.sendTest, {});
    expect(await scheduledAlerts(t)).toHaveLength(2);
  });
});

describe("message helpers", () => {
  it("normalizes IDs and numbers so repeats group together", () => {
    expect(
      normalizeMessage("Item jh783wxjydf5p1pdmrxj28dye18m4trw missing"),
    ).toBe(normalizeMessage("Item kg274y9fxeqbm4q08chdw061ns8m4h6t missing"));
    expect(normalizeMessage("404 req_011Ci2c4pD5mVp2 not found")).toBe(
      normalizeMessage("404 req_011Ci2c6mo2h2RVz not found"),
    );
  });

  it("redacts session codes", () => {
    expect(redactSessionCodes("GET /bill/F2W5LE/summary")).toBe(
      "GET /bill/:code/summary",
    );
  });
});
