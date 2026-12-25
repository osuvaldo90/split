/**
 * Example of the three levels of control beyond the bill data: declarative
 * steps, element capture, and a raw Playwright `run` hook that also changes
 * the bill mid-scenario. Shots run in order against the same bill.
 */
import { defineScenario } from "../scenario.ts";

const saladCard = "div.p-3.rounded-lg.transition-all:has-text('Caesar salad')";

export default defineScenario({
  description: "Bob claims the salad; the host switches the tip to manual",
  bill: {
    host: "Dana",
    guests: ["Bob"],
    items: [
      {
        key: "pizza",
        name: "Margherita pizza",
        price: 1800,
        claimedBy: ["Dana", "Bob"],
      },
      { key: "salad", name: "Caesar salad", price: 1200 },
    ],
    fees: [{ label: "Tax", amount: 270 }],
    tip: { type: "percent_total", percent: 18 },
  },
  shots: [
    // Element capture of the unclaimed item, before anyone claims it.
    { name: "salad-unclaimed", as: "Bob", element: saladCard },
    // Declarative steps: Bob taps the item to claim it.
    {
      name: "salad-claimed-by-bob",
      as: "Bob",
      steps: [
        { click: `${saladCard} >> text=Tap to claim` },
        { waitFor: `${saladCard} >> text=Bob` },
      ],
      element: saladCard,
    },
    // Escape hatch: change the bill through the API, then check the page.
    {
      name: "manual-tip-summary",
      as: "Bob",
      path: "summary",
      run: async (page, ctx) => {
        await ctx.client.mutation(ctx.api.sessions.updateTip, {
          sessionId: ctx.sessionId,
          participantId: ctx.hostId,
          tipType: "manual",
          tipValue: 1000,
        });
        // Bob has $21 of the $30 claimed, so $7.00 of the $10 tip.
        await page.getByText("$7.00", { exact: true }).waitFor();
      },
      fullPage: true,
    },
  ],
});
