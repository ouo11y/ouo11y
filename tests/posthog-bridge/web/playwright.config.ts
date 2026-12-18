import { defineConfig, devices } from "@playwright/test";

// Same conventions as sdk/browser/e2e (three browsers, pages on an overridable port), but parallel:
// every worker has its own tap on TAP_PORT + worker. Behind a bridge (PH_HOST) there is one tap, so one worker.
const PAGE_PORT = Number(process.env.PAGE_PORT ?? 4510);
process.env.PAGE_PORT = String(PAGE_PORT);

const CHROMIUM_ARGS = [
  "--disable-blink-features=AutomationControlled",
  "--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36",
];

export default defineConfig({
  testDir: ".",
  outputDir: "../test-results",
  fullyParallel: true,
  workers: process.env.PH_HOST ? 1 : 5,
  retries: 0,
  timeout: 180_000,
  reporter: "list",
  // Not plain localhost: posthog-js switches replay network capture off there.
  use: { timezoneId: "UTC", baseURL: `http://shop.localhost:${PAGE_PORT}`, viewport: { width: 1024, height: 700 } },
  webServer: { command: "node server.mjs", url: `http://localhost:${PAGE_PORT}/`, reuseExistingServer: false },
  projects: [
    // posthog-js drops every event of a bot: a HeadlessChrome brand (hence the full browser, not the headless
    // shell), the same word in the user agent, or navigator.webdriver. Flags, unlike Playwright's own overrides,
    // also hold while the page unloads; without them $pageleave is never sent.
    { name: "chromium", use: { ...devices["Desktop Chrome"], userAgent: undefined, channel: "chromium", launchOptions: { args: CHROMIUM_ARGS }, viewport: { width: 1024, height: 700 } } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport: { width: 1024, height: 700 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1024, height: 700 } } },
  ],
});
