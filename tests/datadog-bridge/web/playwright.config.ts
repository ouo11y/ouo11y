import { defineConfig, devices } from "@playwright/test";

// Same conventions as sdk/browser/e2e (three browsers, pages on an overridable port), but parallel:
// every worker has its own tap on TAP_PORT + worker. A bridge (BRIDGE_URL) has one upstream, so one worker.
const PAGE_PORT = Number(process.env.PAGE_PORT ?? 4610);
process.env.PAGE_PORT = String(PAGE_PORT);
const viewport = { width: 1024, height: 700 };

export default defineConfig({
  testDir: ".",
  outputDir: "../test-results",
  fullyParallel: true,
  workers: process.env.BRIDGE_URL ? 1 : 4,
  retries: 0,
  timeout: 180_000,
  reporter: "list",
  use: { timezoneId: "UTC", baseURL: `http://localhost:${PAGE_PORT}` },
  webServer: { command: "node server.mjs", url: `http://localhost:${PAGE_PORT}/`, reuseExistingServer: false },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport } },
  ],
});
