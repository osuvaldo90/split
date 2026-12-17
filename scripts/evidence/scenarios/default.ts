/**
 * Default scenario: a host and two guests with items claimed by the viewer,
 * by someone else, shared, and unclaimed; the Items, Tax & Tip and Summary
 * tabs from each person's view, plus the view of someone who hasn't joined.
 */
import { defineScenario, type Shot } from "../scenario.ts";

const people = ["Dana", "Bob", "Priya"];
const tabs = ["items", "taxtip", "summary"];

const shots: Shot[] = people.flatMap((as) =>
  tabs.map((tab) => ({
    name: `${as.toLowerCase()}-${tab}`,
    as,
    path: tab,
    fullPage: true,
  })),
);
shots.push({ name: "not-joined", as: null, path: "items" });

export default defineScenario({
  description:
    "Host Dana with guests Bob and Priya; own, others', shared and unclaimed items",
  bill: {
    host: "Dana",
    guests: ["Bob", "Priya"],
    merchant: "Luigi's Trattoria",
    items: [
      {
        key: "pizza",
        name: "Margherita pizza",
        price: 1800,
        claimedBy: ["Dana", "Bob"],
      },
      { key: "wine", name: "House red", price: 3200, claimedBy: ["Priya"] },
      { key: "pasta", name: "Carbonara", price: 1650, claimedBy: ["Bob"] },
      { key: "tiramisu", name: "Tiramisu", price: 900, claimedBy: ["Dana"] },
      { key: "salad", name: "Caesar salad", price: 1200 },
    ],
    fees: [{ label: "Sales tax", amount: 774 }],
    tip: { type: "percent_subtotal", percent: 20 },
  },
  shots,
});
