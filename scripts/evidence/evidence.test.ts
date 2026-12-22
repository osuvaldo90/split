import { describe, it, expect } from "vitest";
import { parseArgs } from "./args.ts";
import { errorMessage } from "./seed.ts";
import {
  canonicalName,
  shotPath,
  shotViewport,
  validateScenario,
  type Scenario,
} from "./scenario.ts";
import defaultScenario from "./scenarios/default.ts";
import interactionsScenario from "./scenarios/interactions.ts";

function scenario(overrides: Record<string, unknown> = {}): unknown {
  return {
    bill: {
      host: "Dana",
      guests: ["Bob", "Priya"],
      items: [
        {
          key: "pizza",
          name: "Pizza",
          price: 1800,
          claimedBy: ["Dana", "bob"],
        },
        { key: "salad", name: "Salad", price: 1200 },
      ],
      fees: [{ label: "Tax", amount: 300 }],
      tip: { type: "percent_subtotal", percent: 20 },
    },
    shots: [{ name: "items", as: "Bob" }],
    ...overrides,
  };
}

function withBill(bill: Record<string, unknown>): unknown {
  const base = scenario() as { bill: Record<string, unknown> };
  return scenario({ bill: { ...base.bill, ...bill } });
}

describe("validateScenario", () => {
  it("accepts a valid scenario and the bundled examples", () => {
    expect(validateScenario(scenario())).toEqual([]);
    expect(validateScenario(defaultScenario)).toEqual([]);
    expect(validateScenario(interactionsScenario)).toEqual([]);
  });

  it("rejects a missing default export", () => {
    expect(validateScenario(undefined)).toEqual([
      "scenario must default-export an object (use defineScenario)",
    ]);
  });

  it("rejects unknown participants in claimedBy and as", () => {
    const errors = validateScenario(
      scenario({
        bill: {
          host: "Dana",
          guests: ["Bob"],
          items: [{ key: "a", name: "A", price: 100, claimedBy: ["Zed"] }],
        },
        shots: [{ name: "x", as: "Priya" }],
      }),
    );
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('unknown participant "Zed"');
    expect(errors[1]).toContain('unknown participant "Priya" in "as"');
  });

  it("requires as, allowing null for a visitor", () => {
    expect(
      validateScenario(scenario({ shots: [{ name: "v", as: null }] })),
    ).toEqual([]);
    expect(validateScenario(scenario({ shots: [{ name: "v" }] }))[0]).toContain(
      '"as" is required',
    );
  });

  it("rejects duplicate and unsafe shot names", () => {
    const errors = validateScenario(
      scenario({
        shots: [
          { name: "items", as: "Bob" },
          { name: "Items", as: "Dana" },
          { name: "../evil", as: "Dana" },
        ],
      }),
    );
    expect(errors).toEqual([
      'shot "Items": duplicate shot name',
      'shot "../evil": name must use only letters, digits, "-" and "_" (it becomes the file name)',
    ]);
  });

  it("requires a non-empty shots array", () => {
    expect(validateScenario(scenario({ shots: [] }))).toEqual([
      "shots must be a non-empty array",
    ]);
  });

  it("requires integer cents for money", () => {
    const errors = validateScenario(
      withBill({
        items: [{ key: "a", name: "A", price: 12.5 }],
        fees: [{ label: "Tax", amount: -1 }],
        tip: { type: "manual", amount: 10.5 },
      }),
    );
    expect(errors).toEqual([
      "bill.items[0].price must be integer cents (e.g. 1250 for $12.50), got 12.5",
      "bill.fees[0].amount must be integer cents",
      "bill.tip.amount must be integer cents",
    ]);
  });

  it("rejects duplicate names, item keys and fee labels", () => {
    const errors = validateScenario(
      withBill({
        guests: ["Bob", "dana"],
        items: [
          { key: "a", name: "A", price: 100 },
          { key: "a", name: "B", price: 100 },
        ],
        fees: [
          { label: "Tax", amount: 1 },
          { label: "Tax", amount: 2 },
        ],
      }),
    );
    expect(errors).toEqual([
      'bill.guests[1]: "dana" is a duplicate name (names are case-insensitive)',
      'bill.items[1].key "a" is used twice',
      'bill.fees[1].label "Tax" is used twice',
    ]);
  });

  it("accepts discounts and rejects unknown fee kinds", () => {
    const withKind = (kind: string) =>
      withBill({ fees: [{ label: "Coupon", amount: 500, kind }] });
    expect(validateScenario(withKind("discount"))).toEqual([]);
    expect(validateScenario(withKind("coupon"))).toEqual([
      'bill.fees[0].kind must be "fee" or "discount"',
    ]);
  });

  it("checks tip modes", () => {
    expect(
      validateScenario(
        withBill({ tip: { type: "percent_total", percent: 120 } }),
      ),
    ).toEqual(["bill.tip.percent must be a number from 0 to 100"]);
    expect(validateScenario(withBill({ tip: { type: "flat" } }))[0]).toContain(
      "bill.tip.type must be",
    );
  });

  it("checks steps, element and viewport", () => {
    const errors = validateScenario(
      scenario({
        viewport: { width: 0 },
        shots: [
          {
            name: "s",
            as: "Bob",
            steps: [
              { click: "text=A" },
              { fill: "#x" },
              { click: "a", wait: 5 },
              { hover: "a" },
            ],
            element: "#card",
            fullPage: true,
            run: "not a function",
          },
        ],
      }),
    );
    expect(errors).toEqual([
      "scenario: viewport.width must be a positive number",
      'shot "s" steps[1]: fill needs a string value',
      'shot "s" steps[2]: step needs exactly one of click, fill, press, scrollTo, waitFor, wait (got {"click":"a","wait":5})',
      'shot "s" steps[3]: step needs exactly one of click, fill, press, scrollTo, waitFor, wait (got {"hover":"a"})',
      'shot "s": run must be an async function (page, ctx) => {}',
      'shot "s": use element or fullPage, not both',
    ]);
  });
});

describe("scenario helpers", () => {
  const s = scenario() as Scenario;

  it("resolves names case-insensitively", () => {
    expect(canonicalName(s.bill, "bob")).toBe("Bob");
    expect(() => canonicalName(s.bill, "Zed")).toThrow("Unknown participant");
  });

  it("builds shot paths", () => {
    expect(shotPath({ name: "a", as: null }, "ABC123")).toBe(
      "/bill/ABC123/items",
    );
    expect(shotPath({ name: "a", as: null, path: "summary" }, "ABC123")).toBe(
      "/bill/ABC123/summary",
    );
    expect(shotPath({ name: "a", as: null, path: "/" }, "ABC123")).toBe("/");
    expect(
      shotPath({ name: "a", as: null, path: "/bill/{code}" }, "ABC123"),
    ).toBe("/bill/ABC123");
  });

  it("merges viewports: default, then scenario, then shot", () => {
    expect(shotViewport(s, s.shots[0])).toEqual({
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
    });
    expect(
      shotViewport(
        { ...s, viewport: { width: 400, deviceScaleFactor: 1 } },
        { name: "a", as: null, viewport: { height: 600 } },
      ),
    ).toEqual({ width: 400, height: 600, deviceScaleFactor: 1 });
  });
});

describe("parseArgs", () => {
  it("defaults", () => {
    expect(parseArgs([])).toEqual({
      scenario: null,
      out: null,
      compare: null,
      keepRunning: false,
      help: false,
    });
  });

  it("parses every option, in both --flag value and --flag=value forms", () => {
    expect(
      parseArgs([
        "my.ts",
        "--out",
        "/tmp/x",
        "--compare=main",
        "--keep-running",
      ]),
    ).toEqual({
      scenario: "my.ts",
      out: "/tmp/x",
      compare: "main",
      keepRunning: true,
      help: false,
    });
    expect(parseArgs(["-h"]).help).toBe(true);
  });

  it("rejects bad input", () => {
    expect(() => parseArgs(["--out"])).toThrow("--out needs a value");
    expect(() => parseArgs(["--compare", "--keep-running"])).toThrow(
      "--compare needs a value",
    );
    expect(() => parseArgs(["--verbose"])).toThrow("Unknown option --verbose");
    expect(() => parseArgs(["a.ts", "b.ts"])).toThrow("Only one scenario file");
  });
});

describe("errorMessage", () => {
  it("strips ANSI color codes and joins lines", () => {
    const err = new Error(
      "locator.waitFor: Timeout 10000ms exceeded.\nCall log:\n\u001b[2m  - waiting for locator('text=X')\u001b[22m\n",
    );
    expect(errorMessage(err)).toBe(
      "locator.waitFor: Timeout 10000ms exceeded. Call log: - waiting for locator('text=X')",
    );
  });
});
