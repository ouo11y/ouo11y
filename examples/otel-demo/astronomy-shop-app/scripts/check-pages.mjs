// Checks that each page of the Astronomy Shop app gets real data from a running stack, through
// Grafana, as the pages do: the app pages answer, module.js is served, and each backend call
// a page makes returns data (the shop's business numbers, session paths, a session with events,
// a replay manifest and a chunk, a funnel, health, web vitals). Run against the shop's Grafana (examples/otel-demo/scripts/shop.sh up)
// after some traffic.
//
//   node scripts/check-pages.mjs [grafana-url]      default http://localhost:8080/grafana, admin / testing567
//   OUO_CHECK_HOURS=6 node scripts/check-pages.mjs  the time range read (default the last 24 hours)
//   OUO_CHECK_MOBILE=1 ...                         also require mobile vitals
const base = (process.argv[2] ?? 'http://localhost:8080/grafana').replace(/\/$/, '');
const auth = `Basic ${Buffer.from(process.env.OUO_GRAFANA_AUTH ?? 'admin:testing567').toString('base64')}`;
const to = Date.now();
const from = to - Number(process.env.OUO_CHECK_HOURS ?? 24) * 3_600_000;
const app = `${base}/api/datasources/uid/astronomy-shop/resources`;
let failed = 0;

async function req(url, as = 'json') {
  const r = await fetch(url, { headers: { Authorization: auth } });
  if (!r.ok) {
    throw new Error(`${r.status} ${url}: ${(await r.text()).slice(0, 200)}`);
  }
  return as === 'json' ? r.json() : as === 'bytes' ? new Uint8Array(await r.arrayBuffer()) : r.text();
}

async function check(name, fn) {
  try {
    console.log(`ok   ${name}: ${await fn()}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

function must(cond, msg) {
  if (!cond) {
    throw new Error(msg);
  }
}

const range = `from=${from}&to=${to}`;
let list;

for (const page of ['overview', 'flows', 'sessions', 'funnels', 'health', 'vitals']) {
  await check(`page /a/astronomy-shop-app/${page}`, async () => {
    const html = await req(`${base}/a/astronomy-shop-app/${page}`, 'text');
    must(html.includes('<html'), 'not an HTML page');
    return 'served';
  });
}
await check('module.js', async () => {
  const js = await req(`${base}/public/plugins/astronomy-shop-app/module.js`, 'text');
  must(js.length > 10_000, `module.js is ${js.length} bytes`);
  return `${Math.round(js.length / 1024)} KiB`;
});
await check('datasource', async () => {
  const h = await req(`${base}/api/datasources/uid/astronomy-shop/health`);
  must(h.status === 'OK', h.message);
  return h.message;
});

await check('Overview and Flows (GET /shop)', async () => {
  const s = await req(`${app}/shop?${range}`);
  must(!s.errors, `parts not read: ${JSON.stringify(s.errors)}`);
  must(s.orders > 0 && s.checkouts > 0, 'no order or checkout in the range');
  must(Object.keys(s.revenue).length > 0, 'no revenue');
  must(Object.keys(s.calls).length > 0, 'no span metrics');
  must(Object.keys(s.sli).length > 0, 'no SLI');
  const cur = Object.entries(s.revenue).map(([c, v]) => `${c} ${Math.round(v)}`).join(', ');
  return `${s.orders} orders of ${Math.round(s.checkouts)} checkouts, ${cur}, ${s.payments_declined} declined, ${s.flags.length} flags on`;
});

await check('Session paths (GET /paths)', async () => {
  const p = await req(`${app}/paths?${range}`);
  const n = Object.keys(p.paths).length;
  must(n > 0, 'no session with a page');
  return `${n} sessions with pages`;
});

await check('Sessions', async () => {
  list = await req(`${app}/sessions?${range}&limit=500`);
  must(list.sessions.length > 0, 'no session in the range');
  const services = [...new Set(list.sessions.map((s) => s.service))];
  return `${list.sessions.length} sessions, services ${services.join(', ')}`;
});

if (list?.sessions.length) {
  const withErrors = list.sessions.find((s) => s.error_count > 0) ?? list.sessions[0];
  await check('Session', async () => {
    const d = await req(`${app}/sessions/${withErrors.project}/${withErrors.id}?${range}`);
    must(d.events.length > 0, 'no events');
    return `${withErrors.id}: ${d.events.length} events, ${d.traces.length} traces${d.traces_error ? ` (${d.traces_error})` : ''}, ${d.replays.length} replays`;
  });
  const replayed = list.sessions.find((s) => s.has_replay);
  await check('Session replay', async () => {
    must(replayed, 'no session with a replay in the range');
    const d = await req(`${app}/sessions/${replayed.project}/${replayed.id}?${range}`);
    must(d.replays.length > 0, `Muninn lists no replay${d.replays_error ? `: ${d.replays_error}` : ''}`);
    const r = d.replays[0];
    const m = await req(`${app}/sessions/${replayed.project}/${replayed.id}/replays/${r.replay_id}`);
    const stream = m.streams?.[0];
    must(stream?.chunks?.length, 'manifest has no chunk');
    const c = stream.chunks[0];
    const bytes = await req(`${app}/sessions/${replayed.project}/${replayed.id}/replays/${r.replay_id}/streams/${stream.stream_id}/chunks/${c.sequence}`, 'bytes');
    must(bytes.length > 0, 'empty chunk');
    return `${replayed.id}: ${r.formats.join(', ')}, ${stream.chunks.length} chunks, chunk ${c.sequence} ${bytes.length} bytes`;
  });
}

await check('Funnels', async () => {
  const steps = await req(`${app}/funnel/steps?${range}`);
  must(steps.pages.length > 0, 'no page seen');
  // The two most seen pages as a funnel: real data, whatever the app's paths are.
  const top = steps.pages.slice(0, 2).map((p) => `page:${p.value}`);
  must(top.length === 2, 'fewer than two pages seen');
  const f = await req(`${app}/funnel?${range}&steps=${encodeURIComponent(top.join(','))}`);
  must(f.steps[0].sessions > 0, 'no session entered step 1');
  return `${top.join(' → ')}: ${f.steps.map((s) => s.sessions).join(' → ')} sessions`;
});

await check('Health', async () => {
  const h = await req(`${app}/health?${range}&slices=24`);
  must(h.totals.total > 0, 'no session started in the range');
  must(h.series.length === 24, `${h.series.length} slices`);
  return `${h.totals.total} sessions: ${h.totals.healthy_pct}% healthy, ${h.totals.errored_pct}% errored, ${h.totals.crashed_pct}% crashed`;
});

await check('Vitals', async () => {
  const v = await req(`${app}/vitals?${range}`);
  must(v.web.length > 0 || v.mobile.app_start.length > 0, 'no web or mobile vital');
  if (process.env.OUO_CHECK_MOBILE) {
    must(v.mobile.app_start.length > 0 || v.mobile.ttid_ms.count > 0, 'no mobile vital');
  }
  const web = v.web.map((w) => `${w.name} p75 ${Math.round(w.dist.p75 * 1000) / 1000}`).join(', ');
  return `web: ${web || 'none'}; mobile: ${v.mobile.app_start.length} start types, ${v.mobile.ttid_ms.count} screens`;
});

console.log(failed ? `${failed} check(s) failed` : 'all pages have data');
process.exit(failed ? 1 : 0);
