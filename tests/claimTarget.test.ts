import { describe, expect, it } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { areItemsReplaced, findClaimTarget } from "../src/lib/claimTarget";

const id = (name: string) => name as Id<"participants">;
const person = (name: string, tookSpots?: string[]) =>
  ({
    _id: id(name),
    name,
    ...(tookSpots && { tookSpotIds: tookSpots.map(id) }),
  }) as Doc<"participants">;

describe("findClaimTarget", () => {
  const items = ["Fries"];
  const target = (
    people: Doc<"participants">[] | undefined,
    billItems: unknown[] | undefined = items,
    hostId: Id<"participants"> | null = id("host"),
  ) => findClaimTarget(id("jules"), hostId, people, billItems);

  it("is the chosen person while they are on the bill", () => {
    expect(target([person("host"), person("jules")])).toMatchObject({
      name: "jules",
    });
  });

  it("is whoever took their spot, also as one of several", () => {
    const julie = person("julie", ["other", "jules"]);
    expect(target([person("host"), julie])).toBe(julie);
  });

  it("ends when they are gone, the host took the spot, or no items are left", () => {
    expect(target([person("host")])).toBe("ended");
    expect(target([person("host", ["jules"])])).toBe("ended");
    expect(target([person("host"), person("jules")], [])).toBe("ended");
  });

  it("isn't known while loading, which doesn't end it", () => {
    const people = [person("host"), person("jules")];
    expect(target(undefined)).toBeNull();
    expect(findClaimTarget(id("jules"), id("host"), people, undefined)).toBe(
      null,
    );
    expect(target(people, items, null)).toBeNull();
  });
});

describe("areItemsReplaced", () => {
  const items = (...names: string[]) =>
    names.map((name) => ({ _id: name as Id<"items"> }));

  it("is true when none of the items is left and there are others", () => {
    expect(areItemsReplaced(items("a"), items("b"))).toBe(true);
    expect(areItemsReplaced(items("a", "b"), items("c", "d", "e"))).toBe(true);
  });

  it("is false when items are added, edited or deleted", () => {
    expect(areItemsReplaced(items("a"), items("a", "b"))).toBe(false);
    expect(areItemsReplaced(items("a", "b"), items("a", "b"))).toBe(false);
    expect(areItemsReplaced(items("a", "b"), items("b"))).toBe(false);
    expect(areItemsReplaced(items("a"), items())).toBe(false);
  });

  it("is false for the first items, and while loading", () => {
    expect(areItemsReplaced(items(), items("a"))).toBe(false);
    expect(areItemsReplaced(undefined, items("a"))).toBe(false);
    expect(areItemsReplaced(items("a"), undefined)).toBe(false);
  });
});
