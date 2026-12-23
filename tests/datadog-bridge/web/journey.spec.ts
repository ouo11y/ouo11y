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

/** Fixed pauses on purpose: they let the SDK's own timers (30 s event batch, 5 s replay segment) decide what is sent together. */
const pause = (page: Page, ms: number) => page.waitForTimeout(ms);
const open = (page: Page, tap: Tap, rum: object = {}, path = "/", more = "") =>
  page.goto(`${path}?host=${encodeURIComponent(tap.host)}&rum=${encodeURIComponent(JSON.stringify(rum))}${more}`);
/** Leaves the site as a user does: the page is hidden and unloaded, which flushes with sendBeacon. */
const leave = async (page: Page) => {
  await page.goto("about:blank");
  await pause(page, 1500);
};

test("journey", async ({ page, tap }) => {
  await open(page, tap);
  await pause(page, 3000);
  await page.click("#grow");
  await page.click("#logs");
  await page.click("#fetch");
  await page.click("#busy");
  await page.mouse.wheel(0, 300);
  await pause(page, 1000);
  await page.click("#sale");
  await pause(page, 3000);

  await page.click("#product");
  await pause(page, 2000);
  await page.click("#add");
  await pause(page, 1500);
  for (let i = 0; i < 4; i++) await page.click("#rage", { delay: 20 });
  await pause(page, 3000);
  await page.click("#dead");
  await pause(page, 32_000); // one full batch interval: the view is sent while it is still active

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
  await pause(page, 3000);
  await page.click("#logout"); // the session ends here; the next click starts another one
  await pause(page, 2000);
  await page.click("#home");
  await pause(page, 3000);
  await page.click("#grow");
  await leave(page);
});

test.describe("chromium only", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "one browser is enough for these");

  // The intake answers 500 for a while: the same bodies come again with _dd.retry_count.
  test("retry-500", async ({ page, tap }) => {
    await open(page, tap, {}, "/product.html");
    await pause(page, 2000);
    await tap.fault({ status: 500 });
    await page.click("#add");
    await pause(page, 35_000);
    await tap.fault({});
    await pause(page, 35_000);
    await leave(page);
  });

  // The intake cannot be reached for a while. Only a bridge can show what it makes of that.
  test("upstream-down", async ({ page, tap }) => {
    test.skip(!process.env.BRIDGE_URL, "needs a bridge");
    await open(page, tap, {}, "/product.html");
    await pause(page, 2000);
    await tap.down();
    await page.click("#add");
    await pause(page, 35_000);
    await tap.up();
    await pause(page, 35_000);
    await leave(page);
  });

  // The browser is offline for a while: nothing reaches the tap, then the queue is sent.
  test("offline", async ({ page, context, tap }) => {
    await open(page, tap, {}, "/product.html");
    await pause(page, 2000);
    await context.setOffline(true);
    await page.click("#add");
    await pause(page, 35_000);
    await context.setOffline(false);
    await pause(page, 10_000);
    await leave(page);
  });

  // Deflated requests and the partial view updates, through the function form of "proxy".
  test("compressed", async ({ page, tap }) => {
    await open(page, tap, { compressIntakeRequests: true, betaEnableViewUpdates: true }, "/product.html", "&direct");
    await pause(page, 32_000);
    await page.click("#add");
    await pause(page, 32_000);
    await page.click("#rage");
    await leave(page);
  });

  // Recording configured with no masking at all, to see how the recording itself says so.
  test("replay-unmasked", async ({ page, tap }) => {
    await open(page, tap, { defaultPrivacyLevel: "allow" }, "/checkout.html");
    await pause(page, 2000);
    await page.locator("#name").pressSequentially("Ada Example", { delay: 40 });
    await pause(page, 6000);
    await leave(page);
  });
});
