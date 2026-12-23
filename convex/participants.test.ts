import { convexTest } from "convex-test";
import { describe, it, expect } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";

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
    expect(p?.name).toBe("Alice");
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
