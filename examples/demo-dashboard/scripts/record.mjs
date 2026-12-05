// Records the demo's replays: drives the two synthetic Tendlo apps in scripts/app/ with Playwright
// while rrweb records them, and writes fixtures/replays/<name>.json. Breadcrumbs and calls are written
// into the recording as rrweb custom events (type 5, tags `breadcrumb` and `performanceSpan`), the
// way Sentry's browser SDK writes them, so @ouo11y/kit's recordedActivity reads them as it would
// from a real recording. Nothing here talks to a network: the calls are written, not made.
//
//   npm run record -w examples/demo-dashboard     (about three minutes, real time)

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const rrweb = readFileSync(require.resolve('rrweb').replace(/rrweb\.c?js$/, 'rrweb.umd.cjs'), 'utf8');
const out = here('../fixtures/replays/');
mkdirSync(out, { recursive: true });

const INIT = `
  window.__events = [];
  window.addEventListener('DOMContentLoaded', () => {
    rrweb.record({ emit: (e) => window.__events.push(e), sampling: { mousemove: 50, scroll: 150, input: 'last' } });
  });
  window.__crumb = (category, message, data, level) => rrweb.record.addCustomEvent('breadcrumb', { type: 'default', category, message, data, level: level || 'info', timestamp: Date.now() / 1000 });
  window.__span = (op, description, ms, data) => {
    const end = Date.now() / 1000;
    rrweb.record.addCustomEvent('performanceSpan', { op, description, startTimestamp: end - ms / 1000, endTimestamp: end, data });
  };
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function session(name, file, viewport, script) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  // Top frame only: rrweb makes an iframe of its own, which would otherwise record itself, forever.
  await page.addInitScript({ content: 'if (window === window.top) {\n' + rrweb + '\n' + INIT + '\n}' });
  await page.goto('file://' + here('app/' + file));
  await sleep(600);
  const crumb = (c, m, d, l) => page.evaluate(([c, m, d, l]) => window.__crumb(c, m, d, l), [c, m, d ?? null, l ?? null]);
  const call = (method, url, status, ms) =>
    page.evaluate(([method, url, status, ms]) => window.__span('resource.fetch', url, ms, { method, statusCode: status }), [method, url, status, ms]);
  const click = async (sel, label) => {
    const box = await page.locator(sel).first().boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 14 });
    await sleep(250);
    await page.mouse.down();
    await page.mouse.up();
    await crumb('ui.click', label);
  };
  await script({ page, crumb, call, click, sleep });
  await sleep(800);
  const events = await page.evaluate(() => window.__events);
  await browser.close();
  writeFileSync(out + name + '.json', JSON.stringify(events));
  console.log(name, events.length, 'events', Math.round((events.at(-1).timestamp - events[0].timestamp) / 1000), 's');
}

const API = 'https://api.tendlo.example';

// A helper signs a visit: the signature upload answers 400 once, then goes through.
await session('helper-sign', 'helper.html', { width: 390, height: 844 }, async ({ page, crumb, call, click, sleep }) => {
  await page.evaluate(() => window.__span('navigation.navigate', 'app://tendlo-helper/today', 420, {}));
  await call('GET', `${API}/v2/app/config`, 200, 88);
  await call('GET', `${API}/v2/helpers/23376/visits?day=today`, 200, 212);
  await call('GET', `${API}/v2/notifications/count`, 200, 41);
  await crumb('device.connectivity', 'wifi');
  await sleep(3500);
  await click('#v2', 'VisitCard · Client 38804');
  await crumb('navigation', 'Visit', { to: '/visit/88213' });
  await call('GET', `${API}/v2/visits/88213`, 200, 134);
  await sleep(1800);
  await click('#t1', 'Checkbox · Weekly shopping');
  await sleep(900);
  await click('#t2', 'Checkbox · Walk and company');
  await sleep(1200);
  await click('#note', 'TextInput · note');
  await page.keyboard.type('Client asked to move next visit to Thursday.', { delay: 70 });
  await call('PATCH', `${API}/v2/visits/88213/report`, 200, 176);
  await sleep(1500);
  await click('#tosign', 'Button · Sign the visit');
  await crumb('navigation', 'Signature', { to: '/visit/88213/sign' });
  await sleep(1500);
  // The client signs on the pad.
  const pad = await page.locator('#pad').boundingBox();
  const strokes = [
    [[60, 260], [90, 150], [120, 250], [150, 140], [180, 255]],
    [[220, 200], [260, 160], [300, 210], [340, 150], [380, 220], [420, 170]],
    [[460, 250], [500, 140], [520, 240], [560, 180], [620, 230], [680, 160]],
  ];
  for (const s of strokes) {
    await page.mouse.move(pad.x + s[0][0] / 2, pad.y + s[0][1] / 2);
    await page.mouse.down();
    for (const [x, y] of s) {
      await page.mouse.move(pad.x + x / 2, pad.y + y / 2, { steps: 6 });
    }
    await page.mouse.up();
    await page.evaluate((s) => window.__stroke(s), s);
    await sleep(300);
  }
  await sleep(1000);
  await click('#send', 'Button · Send signature');
  await call('POST', `${API}/v2/visits/88213/signature`, 400, 612);
  await crumb('console', 'Signature rejected: 400 signature_too_short', undefined, 'warning');
  await page.evaluate(() => window.__toast('Could not send the signature. Try again.', true));
  await sleep(3000);
  await click('#send', 'Button · Send signature');
  await call('POST', `${API}/v2/visits/88213/signature`, 201, 948);
  await page.evaluate(() => { window.__toast('Signature sent ✓'); document.getElementById('v2p').textContent = 'signed'; document.getElementById('v2p').className = 'pill'; });
  await sleep(2200);
  await page.evaluate(() => window.__show('today'));
  await crumb('navigation', 'Today', { to: '/today' });
  await call('GET', `${API}/v2/helpers/23376/visits?day=today`, 200, 198);
  await sleep(2500);
  await click('#month', 'Button · Confirm December');
  await crumb('navigation', 'Confirm month', { to: '/month/2026-12' });
  await call('GET', `${API}/v2/helpers/23376/months/2026-12`, 200, 301);
  await sleep(3000);
  await click('#back3', 'Back');
  await sleep(1500);
});

// Office staff run Confirm-All on the month close: it fails for 14 months, they open one helper.
await session('admin-confirm-all', 'admin.html', { width: 1280, height: 760 }, async ({ page, crumb, call, click, sleep }) => {
  await page.evaluate(() => window.__span('navigation.navigate', 'https://admin.tendlo.example/dashboard', 640, {}));
  await call('GET', `${API}/v2/admin/me`, 200, 74);
  await call('GET', `${API}/v2/admin/kpis?month=2026-12`, 200, 388);
  await sleep(3000);
  await click('#n-close', 'a#n-close · Month close');
  await crumb('navigation', 'Month close', { to: '/month-close?month=2026-11' });
  await call('GET', `${API}/v2/admin/month-close?month=2026-11&page=1`, 200, 1240);
  await sleep(2500);
  await click('#q', 'input#q');
  await page.keyboard.type('190', { delay: 120 });
  await sleep(800);
  await click('#filter', 'button#filter · Filter');
  await call('GET', `${API}/v2/admin/month-close?month=2026-11&q=190`, 200, 410);
  await sleep(2000);
  await click('#confirmall', 'button#confirmall · Confirm all');
  await sleep(1650);
  await call('POST', `${API}/v2/admin/month-close/confirm-all`, 422, 1612);
  await crumb('console', 'ConfirmAllError: 14 months could not be confirmed (visit without signature)', undefined, 'error');
  await page.evaluate(() => window.__crumb('console', 'Uncaught (in promise) ConfirmAllError: 14 of 164 months failed', null, 'error'));
  await sleep(3500);
  await click('#tbl tbody tr:nth-child(2)', 'tr · Helper 19032');
  await crumb('navigation', 'Helper 19032', { to: '/helpers/19032/months/2026-11' });
  await call('GET', `${API}/v2/admin/helpers/19032/months/2026-11`, 200, 520);
  await call('GET', `${API}/v2/admin/helpers/19032/visits?month=2026-11`, 500, 3020);
  await sleep(4000);
  await page.mouse.wheel(0, 200);
  await sleep(2000);
});
