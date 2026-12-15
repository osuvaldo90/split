import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Confirms the receipt model still exists and the API key works. Free: it
// looks up the model and generates nothing. 14:17 UTC is mid-morning in the US.
crons.daily(
  "check receipt model",
  { hourUTC: 14, minuteUTC: 17 },
  internal.actions.modelHealth.check,
  {},
);

// Records failed scheduled functions and sends the digest of repeat errors.
crons.hourly("error digest", { minuteUTC: 7 }, internal.errors.runHourly, {});

export default crons;
