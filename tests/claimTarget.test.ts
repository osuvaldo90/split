import { describe, expect, it } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { findClaimTarget } from "../src/lib/claimTarget";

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
