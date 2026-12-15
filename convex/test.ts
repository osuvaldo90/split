import { query } from "./functions";

export const ping = query({
  args: {},
  handler: async () => {
    return { status: "connected", timestamp: Date.now() };
  },
});
