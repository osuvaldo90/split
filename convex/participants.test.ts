import { convexTest } from "convex-test";
import { describe, it, expect } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { SPOT_GONE_MESSAGE } from "./validation";

async function setup() {
  const t = convexTest(schema);
  const { sessionId, hostParticipantId } = await t.mutation(
    api.sessions.create,
    { hostName: "Host" },
  );
  return { t, sessionId, hostParticipantId };
}

describe("participants.addByHost", () => {
  it("host can add a participant, marked as added by host", async () => {
    const { t, sessionId, hostParticipantId } = await setup();

    const id = await t.mutation(api.participants.addByHost, {
      sessionId,
      name: "  Alice  ",
      hostParticipantId,
    });

    const p = await t.run((ctx) => ctx.db.get(id));
    expect(p?.name).toBe("Alice");
    expect(p?.isHost).toBe(false);
    expect(p?.addedByHost).toBe(true);
    expect(p?.sessionId).toEqual(sessionId);
  });

  it("rejects a non-host caller", async () => {
    const { t, sessionId } = await setup();
    const guestId = await t.mutation(api.participants.join, {
      sessionId,
      name: "Guest",
    });

    await expect(
      t.mutation(api.participants.addByHost, {
        sessionId,
        name: "Alice",
        hostParticipantId: guestId,
      }),
    ).rejects.toThrow("Only the host can add people");
  });

  it("rejects a duplicate name (case-insensitive)", async () => {
    const { t, sessionId, hostParticipantId } = await setup();
    await t.mutation(api.participants.join, { sessionId, name: "Bob" });

    await expect(
      t.mutation(api.participants.addByHost, {
        sessionId,
        name: "BOB",
        hostParticipantId,
      }),
    ).rejects.toThrow("already taken");
  });

  it("rejects an invalid name", async () => {
    const { t, sessionId, hostParticipantId } = await setup();

    await expect(
      t.mutation(api.participants.addByHost, {
        sessionId,
        name: "   ",
        hostParticipantId,
      }),
    ).rejects.toThrow();
  });

  it("rejects a host of another session", async () => {
    const { t, sessionId } = await setup();
    const other = await t.mutation(api.sessions.create, { hostName: "Other" });

    await expect(
      t.mutation(api.participants.addByHost, {
        sessionId,
        name: "Alice",
        hostParticipantId: other.hostParticipantId,
      }),
    ).rejects.toThrow("Only the host can add people");
  });
});

describe("participants.join take-over of host-added participants", () => {
  it("joining with a placeholder's name takes it over and keeps its claims", async () => {
    const { t, sessionId, hostParticipantId } = await setup();
    const placeholderId = await t.mutation(api.participants.addByHost, {
      sessionId,
      name: "Alice",
      hostParticipantId,
    });
    const itemId = await t.mutation(api.items.add, {
      sessionId,
      participantId: hostParticipantId,
      name: "Pizza",
      price: 1500,
    });
    await t.mutation(api.claims.claim, {
      sessionId,
      itemId,
      participantId: placeholderId,
      callerParticipantId: hostParticipantId,
    });

    const joinedId = await t.mutation(api.participants.join, {
      sessionId,
      name: "alice",
    });

    expect(joinedId).toEqual(placeholderId);
    const p = await t.run((ctx) => ctx.db.get(placeholderId));
    expect(p?.addedByHost).toBe(false);
    // Their own spelling is kept, not the host's
    expect(p?.name).toBe("alice");
    const participants = await t.query(api.participants.listBySession, {
      sessionId,
    });
    expect(participants).toHaveLength(2);
    const claims = await t.query(api.claims.getByParticipant, {
      participantId: joinedId,
    });
    expect(claims).toHaveLength(1);
  });

  it("a second join with the same name is rejected", async () => {
    const { t, sessionId, hostParticipantId } = await setup();
    await t.mutation(api.participants.addByHost, {
      sessionId,
      name: "Alice",
      hostParticipantId,
    });
    await t.mutation(api.participants.join, { sessionId, name: "Alice" });

    await expect(
      t.mutation(api.participants.join, { sessionId, name: "ALICE" }),
    ).rejects.toThrow("already taken");
  });

  it("a self-joined participant's name is still rejected", async () => {
    const { t, sessionId } = await setup();
    await t.mutation(api.participants.join, { sessionId, name: "Bob" });

    await expect(
      t.mutation(api.participants.join, { sessionId, name: "bob" }),
    ).rejects.toThrow("already taken");
  });

  it("the host's name is still rejected", async () => {
    const { t, sessionId } = await setup();

    await expect(
      t.mutation(api.participants.join, { sessionId, name: "host" }),
    ).rejects.toThrow("already taken");
  });

  it("a placeholder in another session is not taken over", async () => {
    const { t, sessionId, hostParticipantId } = await setup();
    const placeholderId = await t.mutation(api.participants.addByHost, {
      sessionId,
      name: "Alice",
      hostParticipantId,
    });
    const other = await t.mutation(api.sessions.create, { hostName: "Other" });

    const joinedId = await t.mutation(api.participants.join, {
      sessionId: other.sessionId,
      name: "Alice",
    });

    expect(joinedId).not.toEqual(placeholderId);
    const p = await t.run((ctx) => ctx.db.get(placeholderId));
    expect(p?.addedByHost).toBe(true);
  });
});

type Bill = Awaited<ReturnType<typeof setup>>;

// A bill where the host added "Jon" and claimed a Pizza for them
async function setupWithJon() {
  const bill = await setup();
  const { t, sessionId, hostParticipantId } = bill;
  const jonId = await t.mutation(api.participants.addByHost, {
    sessionId,
    name: "Jon",
    hostParticipantId,
  });
  const pizzaId = await addItem(bill, "Pizza", 1500);
  await t.mutation(api.claims.claim, {
    sessionId,
    itemId: pizzaId,
    participantId: jonId,
    callerParticipantId: hostParticipantId,
  });
  return { ...bill, jonId, pizzaId };
}

async function addItem(bill: Bill, name: string, price: number) {
  return await bill.t.mutation(api.items.add, {
    sessionId: bill.sessionId,
    participantId: bill.hostParticipantId,
    name,
    price,
  });
}

// Everything that must not change when a join or take-over is rejected
async function snapshot({ t, sessionId }: Bill) {
  return {
    participants: await t.query(api.participants.listBySession, { sessionId }),
    claims: await t.query(api.claims.listBySession, { sessionId }),
  };
}

describe("participants.join with a picked placeholder", () => {
  it("takes the spot under the joiner's own spelling, claims included", async () => {
    const { t, sessionId, jonId, pizzaId } = await setupWithJon();

    const joinedId = await t.mutation(api.participants.join, {
      sessionId,
      name: "  John ",
      placeholderId: jonId,
    });

    expect(joinedId).toEqual(jonId);
    const p = await t.run((ctx) => ctx.db.get(jonId));
    expect(p?.name).toBe("John");
    expect(p?.addedByHost).toBe(false);
    expect(p?.isHost).toBe(false);
    const participants = await t.query(api.participants.listBySession, {
      sessionId,
    });
    expect(participants.map((p) => p.name)).toEqual(["Host", "John"]);
    const claims = await t.query(api.claims.getByParticipant, {
      participantId: jonId,
    });
    expect(claims.map((c) => c.itemId)).toEqual([pizzaId]);
  });

  it("works with the host's exact spelling", async () => {
    const { t, sessionId, jonId } = await setupWithJon();

    const joinedId = await t.mutation(api.participants.join, {
      sessionId,
      name: "Jon",
      placeholderId: jonId,
    });

    expect(joinedId).toEqual(jonId);
    const p = await t.run((ctx) => ctx.db.get(jonId));
    expect(p?.name).toBe("Jon");
    expect(p?.addedByHost).toBe(false);
  });

  it("a new name without a pick adds a person and leaves the placeholder", async () => {
    const { t, sessionId, jonId } = await setupWithJon();

    const joinedId = await t.mutation(api.participants.join, {
      sessionId,
      name: "John",
    });

    expect(joinedId).not.toEqual(jonId);
    const participants = await t.query(api.participants.listBySession, {
      sessionId,
    });
    expect(participants).toHaveLength(3);
    const p = await t.run((ctx) => ctx.db.get(jonId));
    expect(p?.name).toBe("Jon");
    expect(p?.addedByHost).toBe(true);
    const claims = await t.query(api.claims.listBySession, { sessionId });
    expect(claims.map((c) => c.participantId)).toEqual([jonId]);
  });

  it("rejects a spot someone else already took", async () => {
    const bill = await setupWithJon();
    const { t, sessionId, jonId } = bill;
    await t.mutation(api.participants.join, {
      sessionId,
      name: "John",
      placeholderId: jonId,
    });
    const before = await snapshot(bill);

    // Under the host's spelling and another one
    for (const name of ["Jon", "Johnny"]) {
      await expect(
        t.mutation(api.participants.join, {
          sessionId,
          name,
          placeholderId: jonId,
        }),
      ).rejects.toThrow("just taken or removed");
    }
    expect(await snapshot(bill)).toEqual(before);
  });

  it("rejects a spot the host removed", async () => {
    const bill = await setupWithJon();
    const { t, sessionId, hostParticipantId, jonId } = bill;
    await t.mutation(api.participants.remove, {
      participantId: jonId,
      hostParticipantId,
    });
    const before = await snapshot(bill);

    await expect(
      t.mutation(api.participants.join, {
        sessionId,
        name: "Jon",
        placeholderId: jonId,
      }),
    ).rejects.toThrow("just taken or removed");
    expect(await snapshot(bill)).toEqual(before);
  });

  it("rejects a spot on another bill", async () => {
    const bill = await setupWithJon();
    const { t, jonId } = bill;
    const before = await snapshot(bill);
    const other = await t.mutation(api.sessions.create, { hostName: "Other" });

    await expect(
      t.mutation(api.participants.join, {
        sessionId: other.sessionId,
        name: "John",
        placeholderId: jonId,
      }),
    ).rejects.toThrow("just taken or removed");
    expect(await snapshot(bill)).toEqual(before);
    const others = await t.query(api.participants.listBySession, {
      sessionId: other.sessionId,
    });
    expect(others).toHaveLength(1);
  });

  it("rejects the spot of the host or someone who joined themselves", async () => {
    const bill = await setupWithJon();
    const { t, sessionId, hostParticipantId } = bill;
    const bobId = await t.mutation(api.participants.join, {
      sessionId,
      name: "Bob",
    });
    const before = await snapshot(bill);

    for (const placeholderId of [hostParticipantId, bobId]) {
      await expect(
        t.mutation(api.participants.join, {
          sessionId,
          name: "Mallory",
          placeholderId,
        }),
      ).rejects.toThrow("just taken or removed");
    }
    expect(await snapshot(bill)).toEqual(before);
  });

  it("rejects a typed name that belongs to anyone else on the bill", async () => {
    const bill = await setupWithJon();
    const { t, sessionId, hostParticipantId, jonId } = bill;
    await t.mutation(api.participants.join, { sessionId, name: "Bob" });
    await t.mutation(api.participants.addByHost, {
      sessionId,
      name: "Alice",
      hostParticipantId,
    });
    const before = await snapshot(bill);

    // A guest, the host, and another placeholder
    for (const name of ["BOB", "host", "alice"]) {
      await expect(
        t.mutation(api.participants.join, {
          sessionId,
          name,
          placeholderId: jonId,
        }),
      ).rejects.toThrow("already taken");
    }
    expect(await snapshot(bill)).toEqual(before);
  });
});

describe("participants.takeOverPlaceholder", () => {
  // Same, with John already joined under his own name
  async function setupWithJohn() {
    const bill = await setupWithJon();
    const johnId = await bill.t.mutation(api.participants.join, {
      sessionId: bill.sessionId,
      name: "John",
    });
    return { ...bill, johnId };
  }

  it("moves the claims to the caller and removes the placeholder", async () => {
    const { t, sessionId, jonId, johnId, pizzaId } = await setupWithJohn();
    const before = await t.run((ctx) => ctx.db.get(johnId));

    await t.mutation(api.participants.takeOverPlaceholder, {
      placeholderId: jonId,
      callerParticipantId: johnId,
    });

    expect(await t.run((ctx) => ctx.db.get(jonId))).toBeNull();
    // Name, isHost and joinedAt unchanged; the spot is linked to them
    expect(await t.run((ctx) => ctx.db.get(johnId))).toEqual({
      ...before,
      tookSpotIds: [jonId],
    });
    const claims = await t.query(api.claims.listBySession, { sessionId });
    expect(claims).toHaveLength(1);
    expect(claims[0].itemId).toEqual(pizzaId);
    expect(claims[0].participantId).toEqual(johnId);

    const totals = await t.query(api.participants.getTotals, { sessionId });
    expect(totals.participants.map((p) => [p.name, p.subtotal])).toEqual([
      ["Host", 0],
      ["John", 1500],
    ]);
  });

  it("links every spot someone takes to them", async () => {
    const bill = await setupWithJohn();
    const { t, sessionId, hostParticipantId, jonId, johnId } = bill;
    const jackId = await t.mutation(api.participants.addByHost, {
      sessionId,
      name: "Jack",
      hostParticipantId,
    });
    for (const placeholderId of [jonId, jackId]) {
      await t.mutation(api.participants.takeOverPlaceholder, {
        placeholderId,
        callerParticipantId: johnId,
      });
    }
    const people = await t.query(api.participants.listBySession, { sessionId });
    expect(people.map((p) => [p._id, p.tookSpotIds])).toEqual([
      [hostParticipantId, undefined],
      [johnId, [jonId, jackId]],
    ]);
  });

  it("an item both had claimed is counted once", async () => {
    const bill = await setupWithJohn();
    const { t, sessionId, hostParticipantId, jonId, johnId } = bill;
    const nachosId = await addItem(bill, "Nachos", 1001);
    for (const participantId of [hostParticipantId, johnId]) {
      await t.mutation(api.claims.claim, {
        sessionId,
        itemId: nachosId,
        participantId,
        callerParticipantId: participantId,
      });
    }
    await t.mutation(api.claims.claim, {
      sessionId,
      itemId: nachosId,
      participantId: jonId,
      callerParticipantId: hostParticipantId,
    });

    const nachosShares = async () => {
      const totals = await t.query(api.participants.getTotals, { sessionId });
      return totals.participants.flatMap((p) =>
        p.claimedItems
          .filter((i) => i.itemId === nachosId)
          .map((i) => ({
            name: p.name,
            share: i.sharePrice,
            claimCount: i.claimCount,
          })),
      );
    };
    const sum = (shares: { share: number }[]) =>
      shares.reduce((total, s) => total + s.share, 0);

    const before = await nachosShares();
    expect(before.map((s) => s.claimCount)).toEqual([3, 3, 3]);
    expect(sum(before)).toBe(1001);

    await t.mutation(api.participants.takeOverPlaceholder, {
      placeholderId: jonId,
      callerParticipantId: johnId,
    });

    const after = await nachosShares();
    expect(after.map((s) => s.name)).toEqual(["Host", "John"]);
    expect(after.map((s) => s.claimCount)).toEqual([2, 2]);
    expect(sum(after)).toBe(1001);

    // Everything claimed adds up to the whole bill
    const totals = await t.query(api.participants.getTotals, { sessionId });
    expect(totals.unclaimedTotal).toBe(0);
    expect(totals.participants.reduce((n, p) => n + p.total, 0)).toBe(2501);
  });

  it("rejects a caller who isn't on this bill", async () => {
    const bill = await setupWithJohn();
    const { t, sessionId, hostParticipantId, jonId } = bill;
    const other = await t.mutation(api.sessions.create, { hostName: "Other" });
    const removedId = await t.mutation(api.participants.join, {
      sessionId,
      name: "Bob",
    });
    await t.mutation(api.participants.remove, {
      participantId: removedId,
      hostParticipantId,
    });
    const before = await snapshot(bill);

    await expect(
      t.mutation(api.participants.takeOverPlaceholder, {
        placeholderId: jonId,
        callerParticipantId: other.hostParticipantId,
      }),
    ).rejects.toThrow("just taken or removed");
    await expect(
      t.mutation(api.participants.takeOverPlaceholder, {
        placeholderId: jonId,
        callerParticipantId: removedId,
      }),
    ).rejects.toThrow("Join the bill");
    expect(await snapshot(bill)).toEqual(before);
  });

  it("rejects a caller that is itself a placeholder", async () => {
    const bill = await setupWithJohn();
    const { t, sessionId, hostParticipantId, jonId } = bill;
    const aliceId = await t.mutation(api.participants.addByHost, {
      sessionId,
      name: "Alice",
      hostParticipantId,
    });
    const before = await snapshot(bill);

    for (const callerParticipantId of [aliceId, jonId]) {
      await expect(
        t.mutation(api.participants.takeOverPlaceholder, {
          placeholderId: jonId,
          callerParticipantId,
        }),
      ).rejects.toThrow("Join the bill");
    }
    expect(await snapshot(bill)).toEqual(before);
  });

  it("rejects a target that has joined, is the host, or is gone", async () => {
    const bill = await setupWithJohn();
    const { t, sessionId, hostParticipantId, jonId, johnId } = bill;
    const bobId = await t.mutation(api.participants.join, {
      sessionId,
      name: "Bob",
    });
    await t.mutation(api.participants.remove, {
      participantId: jonId,
      hostParticipantId,
    });
    const before = await snapshot(bill);

    for (const placeholderId of [bobId, hostParticipantId, johnId, jonId]) {
      await expect(
        t.mutation(api.participants.takeOverPlaceholder, {
          placeholderId,
          callerParticipantId: johnId,
        }),
      ).rejects.toThrow("just taken or removed");
    }
    expect(await snapshot(bill)).toEqual(before);
  });
});

describe("participants.remove", () => {
  it("host removes a participant and their claims; other claims stay", async () => {
    const { t, sessionId, hostParticipantId } = await setup();
    const guestId = await t.mutation(api.participants.join, {
      sessionId,
      name: "Guest",
    });
    const itemId = await t.mutation(api.items.add, {
      sessionId,
      participantId: hostParticipantId,
      name: "Pizza",
      price: 1500,
    });
    await t.mutation(api.claims.claim, {
      sessionId,
      itemId,
      participantId: guestId,
      callerParticipantId: guestId,
    });
    await t.mutation(api.claims.claim, {
      sessionId,
      itemId,
      participantId: hostParticipantId,
      callerParticipantId: hostParticipantId,
    });

    await t.mutation(api.participants.remove, {
      participantId: guestId,
      hostParticipantId,
    });

    expect(await t.run((ctx) => ctx.db.get(guestId))).toBeNull();
    const claims = await t.query(api.claims.listBySession, { sessionId });
    expect(claims).toHaveLength(1);
    expect(claims[0].participantId).toEqual(hostParticipantId);

    // The host now pays for the whole item
    const totals = await t.query(api.participants.getTotals, { sessionId });
    expect(totals.participants).toHaveLength(1);
    expect(totals.participants[0].subtotal).toBe(1500);
  });

  it("host can remove a host-added placeholder", async () => {
    const { t, sessionId, hostParticipantId } = await setup();
    const placeholderId = await t.mutation(api.participants.addByHost, {
      sessionId,
      name: "Alice",
      hostParticipantId,
    });

    await t.mutation(api.participants.remove, {
      participantId: placeholderId,
      hostParticipantId,
    });

    expect(await t.run((ctx) => ctx.db.get(placeholderId))).toBeNull();
  });

  it("rejects a non-host caller", async () => {
    const { t, sessionId } = await setup();
    const guestA = await t.mutation(api.participants.join, {
      sessionId,
      name: "A",
    });
    const guestB = await t.mutation(api.participants.join, {
      sessionId,
      name: "B",
    });

    await expect(
      t.mutation(api.participants.remove, {
        participantId: guestB,
        hostParticipantId: guestA,
      }),
    ).rejects.toThrow("Only the host can remove people");
    expect(await t.run((ctx) => ctx.db.get(guestB))).not.toBeNull();
  });

  it("host cannot remove themselves", async () => {
    const { t, hostParticipantId } = await setup();

    await expect(
      t.mutation(api.participants.remove, {
        participantId: hostParticipantId,
        hostParticipantId,
      }),
    ).rejects.toThrow("host can't be removed");
    expect(await t.run((ctx) => ctx.db.get(hostParticipantId))).not.toBeNull();
  });

  it("rejects removing a participant of another session", async () => {
    const { t, hostParticipantId } = await setup();
    const other = await t.mutation(api.sessions.create, { hostName: "Other" });
    const otherGuest = await t.mutation(api.participants.join, {
      sessionId: other.sessionId,
      name: "Guest",
    });

    await expect(
      t.mutation(api.participants.remove, {
        participantId: otherGuest,
        hostParticipantId,
      }),
    ).rejects.toThrow("Only the host can remove people");
    expect(await t.run((ctx) => ctx.db.get(otherGuest))).not.toBeNull();
  });

  it("removing an already-removed participant fails cleanly", async () => {
    const { t, sessionId, hostParticipantId } = await setup();
    const guestId = await t.mutation(api.participants.join, {
      sessionId,
      name: "Guest",
    });
    await t.mutation(api.participants.remove, {
      participantId: guestId,
      hostParticipantId,
    });

    await expect(
      t.mutation(api.participants.remove, {
        participantId: guestId,
        hostParticipantId,
      }),
    ).rejects.toThrow("no longer on the bill");
  });

  it("a removed participant's ID is rejected by other mutations", async () => {
    const { t, sessionId, hostParticipantId } = await setup();
    const guestId = await t.mutation(api.participants.join, {
      sessionId,
      name: "Guest",
    });
    const itemId = await t.mutation(api.items.add, {
      sessionId,
      participantId: hostParticipantId,
      name: "Pizza",
      price: 1500,
    });
    await t.mutation(api.participants.remove, {
      participantId: guestId,
      hostParticipantId,
    });

    await expect(
      t.mutation(api.claims.claim, {
        sessionId,
        itemId,
        participantId: guestId,
        callerParticipantId: guestId,
      }),
    ).rejects.toThrow("Not authorized");
    await expect(
      t.mutation(api.items.add, {
        sessionId,
        participantId: guestId,
        name: "Soda",
        price: 300,
      }),
    ).rejects.toThrow("Not authorized");
    await expect(
      t.mutation(api.items.update, {
        itemId,
        participantId: guestId,
        name: "Big Pizza",
      }),
    ).rejects.toThrow("Not authorized");
    await expect(
      t.mutation(api.participants.updateName, {
        participantId: guestId,
        name: "New",
        callerParticipantId: guestId,
      }),
    ).rejects.toThrow("Participant not found");
  });
});

describe("participants.join again after a lost answer", () => {
  const KEY = "0123456789abcdef".repeat(2);
  const OTHER_KEY = "fedcba9876543210".repeat(2);
  type Person = Id<"participants">;

  async function setupJoined() {
    const { t, sessionId, hostParticipantId } = await setup();
    const join = (name: string, joinKey?: string, placeholderId?: Person) =>
      t.mutation(api.participants.join, {
        sessionId,
        name,
        joinKey,
        placeholderId,
      });
    const addSpot = (name: string) =>
      t.mutation(api.participants.addByHost, {
        sessionId,
        name,
        hostParticipantId,
      });
    const people = async () =>
      (await t.query(api.participants.listBySession, { sessionId })).map(
        (p) => p.name,
      );
    return { t, sessionId, hostParticipantId, join, addSpot, people };
  }

  it("is the same participant for the same browser", async () => {
    const { join, people } = await setupJoined();
    const samId = await join("Sam", KEY);
    expect(await join("sam", KEY)).toEqual(samId);
    expect(await people()).toEqual(["Host", "sam"]);
  });

  it("still finds the name taken for anyone else", async () => {
    const { join, people } = await setupJoined();
    await join("Sam", KEY);
    await expect(join("Sam", OTHER_KEY)).rejects.toThrow("already taken");
    await expect(join("Sam")).rejects.toThrow("already taken");
    expect(await people()).toEqual(["Host", "Sam"]);
  });

  it("only works on the bill the key was used on", async () => {
    const { t, join } = await setupJoined();
    const samId = await join("Sam", KEY);
    const other = await t.mutation(api.sessions.create, { hostName: "Host" });
    const otherId = await t.mutation(api.participants.join, {
      sessionId: other.sessionId,
      name: "Sam",
      joinKey: KEY,
    });
    expect(otherId).not.toEqual(samId);
  });

  it("keeps the spot that the first join took, picked or typed", async () => {
    const { join, addSpot, people } = await setupJoined();
    const spotId = await addSpot("Sam");
    expect(await join("Sammy", KEY, spotId)).toEqual(spotId);
    // The page may not know yet that the spot is theirs
    expect(await join("Sammy", KEY, spotId)).toEqual(spotId);
    expect(await join("Sammy", KEY)).toEqual(spotId);
    await expect(join("Kim", OTHER_KEY, spotId)).rejects.toThrow(
      SPOT_GONE_MESSAGE,
    );
    expect(await people()).toEqual(["Host", "Sammy"]);
  });

  it("stays one person under a new name, but not a taken one", async () => {
    const { join, people } = await setupJoined();
    const samId = await join("Sam", KEY);
    await join("Kim", OTHER_KEY);
    await expect(join("Kim", KEY)).rejects.toThrow("already taken");
    await expect(join("Host", KEY)).rejects.toThrow("already taken");
    expect(await join("Samira", KEY)).toEqual(samId);
    expect(await people()).toEqual(["Host", "Samira", "Kim"]);
  });

  it("takes over a spot with its claims, without losing any", async () => {
    const { t, sessionId, hostParticipantId, join, addSpot, people } =
      await setupJoined();
    const samId = await join("Sam", KEY);
    const spotId = await addSpot("Samira");
    const itemIds = [];
    for (const name of ["Fries", "Soup"]) {
      itemIds.push(
        await t.mutation(api.items.add, {
          sessionId,
          participantId: hostParticipantId,
          name,
          price: 500,
          quantity: 1,
        }),
      );
    }
    const claim = (itemId: Id<"items">, participantId: Person) =>
      t.mutation(api.claims.claim, {
        sessionId,
        itemId,
        participantId,
        callerParticipantId: hostParticipantId,
      });
    await claim(itemIds[0], samId);
    await claim(itemIds[0], spotId);
    await claim(itemIds[1], spotId);

    expect(await join("Samira", KEY)).toEqual(samId);
    expect(await people()).toEqual(["Host", "Samira"]);
    const claims = await t.query(api.claims.listBySession, { sessionId });
    expect(claims.map((c) => [c.itemId, c.participantId])).toEqual([
      [itemIds[0], samId],
      [itemIds[1], samId],
    ]);
    const sam = await t.run((ctx) => ctx.db.get(samId));
    expect(sam?.tookSpotIds).toEqual([spotId]);
  });

  it("joins anew after the host removed them", async () => {
    const { t, hostParticipantId, join, people } = await setupJoined();
    const samId = await join("Sam", KEY);
    await t.mutation(api.participants.remove, {
      participantId: samId,
      hostParticipantId,
    });
    expect(await t.run((ctx) => ctx.db.query("joinKeys").collect())).toEqual(
      [],
    );
    const newId = await join("Sam", KEY);
    expect(newId).not.toEqual(samId);
    expect(await join("Sam", KEY)).toEqual(newId);
    expect(await people()).toEqual(["Host", "Sam"]);
  });

  it("never sends a key to a page", async () => {
    const { t, sessionId, join } = await setupJoined();
    const samId = await join("Sam", KEY);
    const sent = JSON.stringify([
      await t.query(api.participants.listBySession, { sessionId }),
      await t.query(api.participants.getById, { participantId: samId }),
      await t.query(api.participants.getTotals, { sessionId }),
    ]);
    expect(sent).toContain("Sam");
    expect(sent).not.toContain(KEY);
  });

  it("rejects a malformed key", async () => {
    const { join, people } = await setupJoined();
    for (const key of ["", "abc", "x".repeat(32), "a".repeat(5000)]) {
      await expect(join("Sam", key)).rejects.toThrow("Invalid join key");
    }
    expect(await people()).toEqual(["Host"]);
  });
});
