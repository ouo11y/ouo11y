// Posts one synthetic mobile session to an env's collector as OTLP JSON logs, on the mobile
// wire (user.id, navigation with url.path): mobile vitals (app start, screen TTID, frames, a
// stall), a fatal exception and session.end with reason crash. It gives the Health and Vitals pages a
// crashed session and mobile vitals without a simulator; the demo's Expo app records the
// real ones. The project comes from the ingest token (the env's demo project).
//
//   node scripts/seed-mobile-session.mjs [otlp-base]   default http://otlp.<env>.ouo.localhost
//   OUO_ENV=<env> node scripts/seed-mobile-session.mjs
import { randomBytes } from 'node:crypto';

const env = process.env.OUO_ENV;
const base = process.argv[2] ?? (env ? `http://otlp.${env}.ouo.localhost` : undefined);
if (!base) {
  console.error('usage: seed-mobile-session.mjs <otlp-base> (or OUO_ENV=<env>)');
  process.exit(2);
}
const token = process.env.OUO_INGEST_AUTH ?? 'demo:pt_dev_demo_0000000000000000';
const session = randomBytes(16).toString('hex');
const t0 = Date.now() - 60_000;
const attr = (key, v) => ({ key, value: typeof v === 'number' ? (Number.isInteger(v) ? { intValue: v } : { doubleValue: v }) : { stringValue: String(v) } });
const rec = (dt, eventName, attrs, severityText = 'INFO') => ({
  timeUnixNano: String((t0 + dt) * 1e6),
  observedTimeUnixNano: String((t0 + dt) * 1e6),
  eventName,
  severityText,
  attributes: [attr('session.id', session), attr('user.id', 'demo-shopper-1'), attr('event.name', eventName), ...Object.entries(attrs).map(([k, v]) => attr(k, v))],
});

const records = [
  rec(0, 'session.start', {}),
  rec(100, 'ouo.app.start', { 'ouo.app.start.type': 'cold', 'ouo.app.start.duration_ms': 1850 }),
  rec(400, 'navigation', { 'url.path': '/', 'app.screen.name': 'Home' }),
  rec(900, 'ouo.screen.display', { 'app.screen.name': 'Home', 'ouo.screen.ttid_ms': 420 }),
  rec(5_000, 'navigation', { 'url.path': '/product/OLJCESPC7Z', 'app.screen.name': 'Product' }),
  rec(5_600, 'ouo.screen.display', { 'app.screen.name': 'Product', 'ouo.screen.ttid_ms': 780 }),
  rec(9_000, 'navigation', { 'url.path': '/cart', 'app.screen.name': 'Cart' }),
  rec(9_900, 'ouo.screen.display', { 'app.screen.name': 'Cart', 'ouo.screen.ttid_ms': 1300 }),
  rec(12_000, 'app.jank', { 'ouo.frames.total': 600, 'ouo.frames.slow': 54, 'ouo.frames.frozen': 3 }),
  rec(14_000, 'ouo.stall', { 'ouo.stall.count': 2, 'ouo.stall.total_ms': 1450, 'ouo.stall.longest_ms': 900 }),
  rec(15_000, 'exception', { 'exception.type': 'Error', 'exception.message': 'Cart total is NaN', 'ouo.exception.fatal': 'true' }, 'FATAL'),
  rec(15_100, 'session.end', { 'ouo.session.end.reason': 'crash' }),
];

const body = {
  resourceLogs: [
    {
      resource: {
        attributes: [attr('service.name', 'shop-mobile'), attr('service.version', '1.0.0'), attr('ouo.platform', 'mobile'), attr('os.name', 'iOS')],
      },
      scopeLogs: [{ scope: { name: 'seed-mobile-session' }, logRecords: records }],
    },
  ],
};

const r = await fetch(`${base.replace(/\/$/, '')}/v1/logs`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(token).toString('base64')}` },
  body: JSON.stringify(body),
});
if (!r.ok) {
  console.error(`collector answered ${r.status}: ${await r.text()}`);
  process.exit(1);
}
console.log(`mobile session ${session}: ${records.length} records`);
