import { describe, expect, it } from "vitest";
import type { Doc, Id } from "../convex/_generated/dataModel";
import {
  NO_TOASTS,
  toastReducer,
  toastToShow,
  type BillSnapshot,
  type ToastState,
} from "../src/lib/billToasts";

const START = 1000;

// A bill as Maya sees it, with Dana as the host. Each change is one update.
class Bill {
  state: ToastState = NO_TOASTS;
  people: Doc<"participants">[] = [];
  items: Doc<"items">[] = [];
  claims: Doc<"claims">[] = [];
  viewer: string | null = "Maya";
  session = "bill";

  constructor() {
    this.person("Dana", { isHost: true }).person("Maya");
    for (const name of ["Salad", "Soup", "Tea"]) {
      this.items.push({ _id: name, name } as unknown as Doc<"items">);
    }
  }

  person(name: string, extra: object = {}) {
    this.people = [
      ...this.people,
      {
        _id: name as Id<"participants">,
        name,
        joinedAt: 0,
        ...extra,
      } as Doc<"participants">,
    ];
    return this;
  }

  patch(name: string, extra: object) {
    this.people = this.people.map((p) =>
      p._id === name ? { ...p, ...extra } : p,
    );
    return this;
  }

  claim(
    id: string,
    item: string,
    by: string | undefined = "Dana",
    who = "Maya",
  ) {
    this.claims = [
      ...this.claims,
      {
        _id: id,
        itemId: item,
        participantId: who,
        claimedBy: by,
      } as unknown as Doc<"claims">,
    ];
    return this;
  }

  unclaim(...ids: string[]) {
    this.claims = this.claims.filter((c) => !ids.includes(c._id));
    return this;
  }

  snapshot(): BillSnapshot {
    return {
      sessionId: this.session as Id<"sessions">,
      participants: this.people,
      items: this.items,
      claims: this.claims,
      viewerId: this.viewer as Id<"participants"> | null,
    };
  }

  update(part: Partial<BillSnapshot> = {}) {
    this.state = toastReducer(this.state, {
      type: "update",
      bill: { ...this.snapshot(), ...part },
      now: START,
    });
    return this;
  }

  dismiss(updates = this.state.queue[0].updates) {
    this.state = toastReducer(this.state, {
      type: "dismiss",
      key: this.state.queue[0].key,
      updates,
    });
    return this;
  }

  get shown() {
    const toast = toastToShow(this.state.queue, this.snapshot());
    if (!toast) return null;
    if (toast.kind === "joined") return `${toast.name} joined`;
    const { maker, itemNames } = toast;
    return `${maker}: ${itemNames.join(", ")}`;
  }
}

describe("claim pop-ups", () => {
  it("shows a claim the host makes while the bill is open, once", () => {
    const bill = new Bill().update().claim("1", "Salad").update();
    expect(bill.shown).toBe("Dana: Salad");
    // Effects can run twice, and updates can repeat what's known
    bill.update();
    expect(bill.state.queue).toHaveLength(1);
    bill.dismiss().update();
    expect(bill.shown).toBeNull();
  });

  it("isn't for what was there on the first load, however it arrives", () => {
    const bill = new Bill().claim("1", "Salad");
    bill
      .update({
        participants: undefined,
        items: undefined,
        claims: undefined,
      })
      .update({ claims: undefined })
      .update({ items: undefined })
      .update();
    expect(bill.shown).toBeNull();
  });

  it("isn't for claims by themselves, for others, or without a known maker", () => {
    const bill = new Bill().update();
    bill
      .claim("1", "Salad", "Maya")
      .claim("2", "Soup", "Dana", "Dana")
      .claim("3", "Tea", "Gone");
    bill.claims.push({
      ...bill.claims[0],
      _id: "4" as Id<"claims">,
      claimedBy: undefined,
    });
    bill.update();
    expect(bill.shown).toBeNull();
  });

  it("isn't for what came with the spot they joined as", () => {
    const bill = new Bill();
    bill.patch("Maya", { addedByHost: true });
    bill.viewer = null;
    bill.claim("1", "Salad").update();
    bill.viewer = "Maya";
    bill.patch("Maya", { addedByHost: false }).update().dismiss();
    expect(bill.shown).toBeNull();
    bill.claim("2", "Soup").update();
    expect(bill.shown).toBe("Dana: Soup");
  });

  it("isn't for what came with a spot they took later", () => {
    const bill = new Bill().person("May", { addedByHost: true });
    bill.claim("1", "Salad", "Dana", "May").update();
    // The claims move, and one more is first seen in the same update
    bill.people = bill.people.filter((p) => p.name !== "May");
    bill.unclaim("1").claim("1", "Salad").claim("2", "Soup");
    bill.patch("Maya", { tookSpotIds: ["May"] }).update();
    expect(bill.shown).toBeNull();
    bill.claim("3", "Tea").update();
    expect(bill.shown).toBe("Dana: Tea");
  });

  it("puts several in a row in one, that stays longer", () => {
    const bill = new Bill().update().claim("1", "Salad").update();
    const { key, updates } = bill.state.queue[0];
    bill.claim("2", "Soup").claim("3", "Tea").update();
    expect(bill.shown).toBe("Dana: Salad, Soup, Tea");
    expect(bill.state.queue).toHaveLength(1);
    expect(bill.state.queue[0].key).toBe(key);
    expect(bill.state.queue[0].updates).toBeGreaterThan(updates);
    // Its time was up just before the others came
    bill.dismiss(updates);
    expect(bill.shown).toBe("Dana: Salad, Soup, Tea");

    // The next one after it is gone starts again
    bill.dismiss().claim("4", "Salad").update();
    expect(bill.shown).toBe("Dana: Salad");
    expect(bill.state.queue[0].key).not.toBe(key);
  });

  it("doesn't stay longer for anything else that happens", () => {
    const bill = new Bill().update().claim("1", "Salad").claim("2", "Soup");
    const { updates } = bill.update().state.queue[0];
    bill.unclaim("1").patch("Dana", { name: "Dan" }).update();
    expect(bill.shown).toBe("Dan: Soup");
    expect(bill.state.queue[0].updates).toBe(updates);
  });

  it("leaves out what was undone, right away", () => {
    const bill = new Bill().update().claim("1", "Salad").claim("2", "Soup");
    bill.update();
    bill.unclaim("1");
    expect(bill.shown).toBe("Dana: Soup");
    bill.update().unclaim("2");
    expect(bill.shown).toBeNull();
    bill.update();
    expect(bill.state.queue).toEqual([]);
    // Claimed again, it counts once
    bill.claim("3", "Soup").update();
    expect(bill.shown).toBe("Dana: Soup");
  });
});

describe("with joined pop-ups", () => {
  it("shows them one at a time, in the order they came", () => {
    const bill = new Bill().update();
    bill.person("Jules", { joinedAt: START + 1 }).update();
    bill.claim("1", "Salad").update();
    bill.person("Theo", { joinedAt: START + 2 }).update();
    // Joins the one that is waiting
    bill.claim("2", "Soup").update();
    expect(bill.shown).toBe("Jules joined");
    expect(bill.dismiss().shown).toBe("Dana: Salad, Soup");
    expect(bill.dismiss().shown).toBe("Theo joined");
    expect(bill.dismiss().shown).toBeNull();
  });

  it("never shows a waiting one that was undone", () => {
    const bill = new Bill().update();
    bill.person("Jules", { joinedAt: START + 1 }).update();
    bill.claim("1", "Salad").update().unclaim("1").update();
    expect(bill.dismiss().shown).toBeNull();
  });

  it("is for people who join, also in a spot the host added", () => {
    const bill = new Bill().person("Jules", { addedByHost: true }).update();
    expect(bill.shown).toBeNull();
    bill.person("Theo", { addedByHost: true, joinedAt: START + 1 }).update();
    expect(bill.shown).toBeNull();
    bill.patch("Jules", { addedByHost: false, name: "Julie" }).update();
    expect(bill.shown).toBe("Julie joined");
  });
});

it("starts from scratch on another bill", () => {
  const bill = new Bill().update().claim("1", "Salad").update();
  bill.session = "other";
  bill
    .claim("2", "Soup")
    .person("Jules", { joinedAt: START + 1 })
    .update();
  expect(bill.shown).toBeNull();
  bill.claim("3", "Tea").update();
  expect(bill.shown).toBe("Dana: Tea");
});
