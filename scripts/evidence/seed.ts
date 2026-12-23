/**
 * Seeds a scenario's bill through the app's public mutations (the same calls
 * the browser makes), so it also works against an older commit's backend.
 */
import type { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ScenarioBill } from "./scenario.ts";
import { canonicalName } from "./scenario.ts";

export interface SeededBill {
  code: string;
  sessionId: Id<"sessions">;
  hostId: Id<"participants">;
  /** Participant IDs by name as written in the scenario. */
  participants: Record<string, Id<"participants">>;
  items: Record<string, Id<"items">>;
  fees: Record<string, Id<"fees">>;
}

/** One-line message for an error, including a ConvexError's data. */
export function errorMessage(err: unknown): string {
  const message =
    err instanceof ConvexError
      ? typeof err.data === "string"
        ? err.data
        : JSON.stringify(err.data)
      : err instanceof Error
        ? err.message
        : String(err);
  return (
    message
      // Playwright colors its call logs; keep the console and manifest plain.
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-9;]*m/g, "")
      .replace(/\s*\n\s*/g, " ")
      .trim()
  );
}

export async function seedBill(
  client: ConvexHttpClient,
  bill: ScenarioBill,
): Promise<SeededBill> {
  let step = "sessions.create";
  try {
    const created = await client.mutation(api.sessions.create, {
      hostName: bill.host,
    });
    const sessionId = created.sessionId;
    const hostId = created.hostParticipantId;
    const participants: Record<string, Id<"participants">> = {
      [bill.host]: hostId,
    };

    for (const guest of bill.guests ?? []) {
      step = `participants.join (${guest})`;
      participants[guest] = await client.mutation(api.participants.join, {
        sessionId,
        name: guest,
      });
    }

    if (bill.merchant !== undefined) {
      step = "sessions.updateMerchant";
      await client.mutation(api.sessions.updateMerchant, {
        sessionId,
        participantId: hostId,
        merchant: bill.merchant,
      });
    }

    const items: Record<string, Id<"items">> = {};
    for (const item of bill.items ?? []) {
      step = `items.add (${item.key})`;
      const itemId = await client.mutation(api.items.add, {
        sessionId,
        participantId: hostId,
        name: item.name,
        price: item.price,
        ...(item.quantity !== undefined ? { quantity: item.quantity } : {}),
      });
      items[item.key] = itemId;
      for (const name of item.claimedBy ?? []) {
        const who = canonicalName(bill, name);
        step = `claims.claim (${item.key} by ${who})`;
        await client.mutation(api.claims.claim, {
          sessionId,
          itemId,
          participantId: participants[who],
          callerParticipantId: participants[who],
        });
      }
    }

    const fees: Record<string, Id<"fees">> = {};
    for (const fee of bill.fees ?? []) {
      step = `fees.add (${fee.label})`;
      fees[fee.label] = await client.mutation(api.fees.add, {
        sessionId,
        participantId: hostId,
        label: fee.label,
        amount: fee.amount,
        ...(fee.kind !== undefined ? { kind: fee.kind } : {}),
      });
    }

    if (bill.tip !== undefined) {
      step = "sessions.updateTip";
      await client.mutation(api.sessions.updateTip, {
        sessionId,
        participantId: hostId,
        tipType: bill.tip.type,
        tipValue:
          bill.tip.type === "manual" ? bill.tip.amount : bill.tip.percent,
      });
    }

    return {
      code: created.code,
      sessionId,
      hostId,
      participants,
      items,
      fees,
    };
  } catch (err) {
    throw new Error(`Seeding failed at ${step}: ${errorMessage(err)}`);
  }
}
