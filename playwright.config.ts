import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: "html",
  use: {
    baseURL: "http://localhost:5173",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  // Local Convex backend + Vite, see e2e/start-servers.sh. The first run
  // downloads the Convex backend binary, hence the long timeout.
  webServer: {
    command: "bash e2e/start-servers.sh",
    url: "http://localhost:5173",
    reuseExistingServer: true,
    timeout: 180000,
    // `convex dev` runs Vite in its own process group, which Playwright's
    // default SIGKILL doesn't reach. On SIGINT it stops Vite and the local
    // backend itself.
    gracefulShutdown: { signal: "SIGINT", timeout: 10000 },
  },
});
