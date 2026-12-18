import { test as base, type Page } from "@playwright/test";
import { startTap, type Tap } from "./tap.ts";

const test = base.extend<{ tap: Tap }>({
  tap: async ({}, use, info) => {
    const name = info.title === "journey" ? `journey-${info.project.name}` : info.title;
    const tap = await startTap(name, info.parallelIndex);
    await use(tap);
    tap.stop();
  },
});

/** Fixed pauses on purpose: they let the SDK's own timers (3 s event batch, 2 s replay buffer) decide what is sent together. */
const pause = (page: Page, ms: number) => page.waitForTimeout(ms);
const open = (page: Page, tap: Tap, opts: object = {}, path = "/") =>
  page.goto(`${path}?host=${encodeURIComponent(tap.host)}&opts=${encodeURIComponent(JSON.stringify(opts))}`);
/** Leaves the site as a user does: the page is hidden and unloaded, which flushes with sendBeacon. */
const leave = async (page: Page) => {
  await page.goto("about:blank");
  await pause(page, 1500);
};

// posthog-js takes navigator.webdriver for a bot and sends no event at all (Chromium: a launch flag in the config).
test.beforeEach(({ page, browserName }) => browserName !== "chromium" ? page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false })) : undefined);

test("journey", async ({ page, tap }) => {
  await open(page, tap);
  await pause(page, 4000);
  await page.click("#grow");
  await page.click("#logs");
  await page.click("#fetch");
  await page.mouse.wheel(0, 300);
  await pause(page, 1000);
  await page.click("#sale");
  await pause(page, 4000);

  await page.click("#product");
  await pause(page, 2000);
  await page.click("#add");
  await pause(page, 1500);
  for (let i = 0; i < 4; i++) await page.click("#rage", { delay: 20 });
  await pause(page, 4000);
  await page.click("#dead");
  await pause(page, 6000);

  await page.click("#checkout");
  await pause(page, 2000);
  await page.locator("#name").pressSequentially("Ada Example", { delay: 40 });
  await page.locator("#password").pressSequentially("not-a-secret", { delay: 40 });
  await page.selectOption("#size", "Large");
  await page.click("#pay");
  await page.click("#login");
  await pause(page, 1500);
  await page.click("#throw");
  await page.click("#reject");
  await page.click("#handled");
  await page.click("#order");
  await pause(page, 5000);
  await page.click("#home"); // a real navigation with a queue that may hold events
  await pause(page, 3000);
  await page.click("#grow");
  await leave(page);
});

test.describe("chromium only", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "one browser is enough for these");

  // Every capture path answers 500 for a while: the same events come again with retry_count.
  test("retry-500", async ({ page, tap }) => {
    await open(page, tap, {}, "/product.html");
    await pause(page, 4000);
    await tap.fault({ status: 500, paths: ["/e", "/i/", "/s"] });
    await page.click("#add");
    await pause(page, 12_000);
    await tap.fault({});
    await pause(page, 25_000);
    await leave(page);
  });

  // PostHog cannot be reached for a while. Only a bridge can show what it makes of that.
  test("upstream-down", async ({ page, tap }) => {
    test.skip(!process.env.BRIDGE_URL, "needs a bridge");
    await open(page, tap, {}, "/product.html");
    await pause(page, 4000);
    await tap.down();
    await page.click("#add");
    await pause(page, 10_000);
    await tap.up();
    await pause(page, 25_000);
    await leave(page);
  });

  // The browser is offline for a while: nothing reaches the tap, then the queue is sent.
  test("offline", async ({ page, context, tap }) => {
    await open(page, tap, {}, "/product.html");
    await pause(page, 4000);
    await context.setOffline(true);
    await page.click("#add");
    await pause(page, 8000);
    await context.setOffline(false);
    await pause(page, 25_000);
    await leave(page);
  });

  // Same journey start with the two other encodings posthog-js can send, and with the script form of the remote config.
  test("config-js", async ({ page, tap }) => {
    await open(page, tap, { opt_in_site_apps: true }, "/product.html");
    await pause(page, 4000);
    await page.click("#add");
    await leave(page);
  });
  test("no-compression", async ({ page, tap }) => {
    await open(page, tap, { disable_compression: true }, "/product.html");
    await pause(page, 4000);
    await page.click("#add");
    await leave(page);
  });
  // Recording configured with no masking at all, to see how the recording itself says so.
  test("replay-unmasked", async ({ page, tap }) => {
    await open(page, tap, { session_recording: { maskAllInputs: false, maskInputOptions: { password: true } } }, "/checkout.html");
    await pause(page, 4000);
    await page.locator("#name").pressSequentially("Ada Example", { delay: 40 });
    await pause(page, 3000);
    await leave(page);
  });
  // Text masked too: the strict end.
  test("replay-text-masked", async ({ page, tap }) => {
    await open(page, tap, { session_recording: { maskAllInputs: true, maskTextSelector: "*" } }, "/checkout.html");
    await pause(page, 5000);
    await leave(page);
  });
});
