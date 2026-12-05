import { HOUR, MIN, NOW, hms, rng } from '../synthetic/core';
import { href, type Route } from '../router';
import { PageHeader, Panel } from '../ui';

// Grafana Explore, static: every telemetry link of the app opens here with its query, and the
// answer is generated from the query text, so the same link always shows the same logs or trace.

const DS = {
  loki: { name: 'Loki', color: '#f5b73d' },
  tempo: { name: 'Tempo', color: '#6e9fff' },
  mimir: { name: 'Mimir', color: '#ff9830' },
  sentry: { name: 'Sentry bridge', color: '#b877d9' },
} as const;
type Ds = keyof typeof DS;

const seedOf = (s: string) => {
  let h = 7;
  for (const c of s) h = (h * 33 + c.charCodeAt(0)) | 0;
  return h;
};

const ROUTES = ['GET /v2/helpers/{id}/visits', 'POST /v2/visits/{id}/signature', 'GET /v2/notifications/count', 'POST /v2/auth/helper/session', 'GET /v2/admin/month-close', 'PATCH /v2/visits/{id}/report'];

function Logs({ query }: { query: string }) {
  const r = rng(seedOf(query));
  const n = 60;
  const lines = Array.from({ length: n }, (_, i) => {
    const t = NOW - i * r.int(4, 40) * 1000;
    const status = r.chance(0.08) ? r.pick([400, 401, 422, 500]) : r.pick([200, 200, 200, 201]);
    const lvl = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
    const route = r.pick(ROUTES).replace('{id}', String(r.int(3000, 99999)));
    return { t, lvl, text: `level=${lvl} service=tendlo-api route="${route}" status=${status} duration_ms=${r.int(12, status >= 500 ? 3100 : 700)} trace_id=${r.hex(32)} session_id=${r.hex(32)}` };
  });
  const bars = Array.from({ length: 48 }, () => r.int(4, 30));
  const max = Math.max(...bars);
  return (
    <>
      <Panel title="Logs volume" end="last 1 hour">
        <svg viewBox="0 0 480 60" style={{ width: '100%', height: 60 }} preserveAspectRatio="none">
          {bars.map((b, i) => (
            <rect key={i} x={i * 10 + 1} y={60 - (b / max) * 56} width={8} height={(b / max) * 56} fill="#73bf69" opacity={0.8} />
          ))}
        </svg>
      </Panel>
      <div style={{ height: 10 }} />
      <Panel title="Logs" end={`${n} lines · newest first`}>
        {lines.map((l, i) => (
          <div key={i} className={`logline ${l.lvl}`} title={l.text}>
            <span className="ts">{hms(l.t)}</span>
            {l.text}
          </div>
        ))}
      </Panel>
    </>
  );
}

function Trace({ id, name, ms }: { id: string; name: string; ms?: number }) {
  const r = rng(seedOf(id));
  const total = ms ?? r.int(180, 1400);
  const spans: { name: string; svc: string; start: number; dur: number; depth: number; color: string }[] = [
    { name: name || 'GET /v2/helpers/{id}/visits', svc: 'tendlo-api', start: 0, dur: total, depth: 0, color: '#6e9fff' },
    { name: 'middleware · auth', svc: 'tendlo-api', start: 2, dur: Math.round(total * 0.06), depth: 1, color: '#6e9fff' },
    { name: 'redis GET session:*', svc: 'redis', start: 4, dur: Math.round(total * 0.02) + 1, depth: 2, color: '#ff5286' },
  ];
  let t = Math.round(total * 0.08);
  for (let i = 0; i < r.int(3, 7); i++) {
    const d = Math.round(total * (0.04 + r.next() * 0.18));
    spans.push({ name: r.pick(['postgres SELECT visits', 'postgres SELECT helpers', 'postgres UPDATE visits', 'postgres SELECT month_close', 'postgres INSERT signatures']), svc: 'postgres', start: t, dur: d, depth: 1, color: '#b877d9' });
    t += d + r.int(1, 8);
  }
  if (r.chance(0.5)) spans.push({ name: 'HTTP POST pdf-renderer /render', svc: 'pdf-renderer', start: t, dur: Math.max(1, total - t - 4), depth: 1, color: '#6ccf8e' });
  return (
    <Panel title={`Trace ${id.slice(0, 16)}`} end={`${spans.length} spans · ${total} ms · tendlo-api`}>
      <div className="wf">
        <div className="wf-row muted" style={{ fontSize: 9.5 }}>
          <span>SERVICE · OPERATION</span>
          <span style={{ display: 'flex', justifyContent: 'space-between' }}><span>0 ms</span><span>{Math.round(total / 2)} ms</span><span>{total} ms</span></span>
        </div>
        {spans.map((s, i) => (
          <div className="wf-row" key={i}>
            <span className="nm" style={{ paddingLeft: s.depth * 14 }}>
              <span style={{ color: s.color }}>■</span> <span className="muted">{s.svc}</span> {s.name}
            </span>
            <span className="bar">
              <i style={{ left: `${(s.start / total) * 100}%`, width: `${Math.max(0.4, (s.dur / total) * 100)}%`, background: s.color }} />
              <span style={{ left: `calc(${Math.min(88, ((s.start + s.dur) / total) * 100)}% + 4px)` }}>{s.dur} ms</span>
            </span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

function Metric({ query }: { query: string }) {
  const r = rng(seedOf(query));
  const pts = Array.from({ length: 96 }, (_, i) => 40 + Math.sin(i / 9) * 18 + r.next() * 10);
  const max = Math.max(...pts);
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${(i / 95) * 600},${120 - (p / max) * 110}`).join(' ');
  return (
    <Panel title="Graph" end={`${hms(NOW - 24 * HOUR)} – ${hms(NOW)}`}>
      <svg viewBox="0 0 600 120" style={{ width: '100%', height: 200 }} preserveAspectRatio="none">
        <path d={d} fill="none" stroke="#73bf69" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
    </Panel>
  );
}

const SAMPLES: { ds: Ds; q: string; label: string; extra?: Record<string, string> }[] = [
  { ds: 'loki', q: '{service_name="tendlo-api"} | json | status >= 500', label: 'Backend 5xx in Loki' },
  { ds: 'loki', q: '{service_name="tendlo-helper"} |= "signature"', label: 'Helper app signature logs' },
  { ds: 'tempo', q: '7c41e0d9a2f84b6c', label: 'The slow login trace', extra: { view: 'trace', name: 'POST /v2/auth/helper/session', ms: '11800' } },
  { ds: 'mimir', q: 'sum(rate(http_server_request_duration_seconds_count{service_name="tendlo-api"}[5m]))', label: 'API requests per second' },
];

export function Explore({ route }: { route: Route }) {
  const ds = (route.query.get('ds') as Ds) || null;
  const q = route.query.get('q') ?? '';
  const view = route.query.get('view');
  const name = route.query.get('name') ?? '';
  const info = ds ? DS[ds] ?? DS.loki : null;

  return (
    <div className="page">
      <PageHeader time={false} title="Explore" sub="Every log, trace and metric link of the Tendlo app opens here. Static demo: the answer is generated from the query." />
      <div className="ex-bar">
        <span className="ds"><span style={{ color: info?.color ?? 'var(--text-muted)' }}>●</span> {info?.name ?? 'Choose a data source'} ⌄</span>
        <span className="tp">◷ Last 1 hour ⌄</span>
        <span style={{ flex: 1 }} />
        <a className="btn" href={href('overview')}>‹ Back to Tendlo</a>
      </div>
      {!ds ? (
        <Panel title="Start from a query">
          <table className="t">
            <tbody>
              {SAMPLES.map((s) => (
                <tr key={s.label}>
                  <td style={{ width: 90 }}><span style={{ color: DS[s.ds].color }}>●</span> {DS[s.ds].name}</td>
                  <td><a href={'#/explore?' + new URLSearchParams({ ds: s.ds, q: s.q, ...(s.extra ?? {}) }).toString()}>{s.label}</a></td>
                  <td className="mono muted ellip" style={{ width: '50%' }}>{s.q}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      ) : (
        <>
          <div className="query">
            <div className="qa">A <span className="muted">({info!.name})</span></div>
            <pre>{view === 'trace' ? `trace ${q}` : q}</pre>
          </div>
          {ds === 'tempo' ? <Trace id={q} name={name} ms={Number(route.query.get('ms')) || undefined} /> : ds === 'mimir' ? <Metric query={q} /> : <Logs query={q} />}
          <div className="muted" style={{ marginTop: 8, fontSize: 10 }}>Queried at {hms(NOW)} · {Math.round(HOUR / MIN)} minutes back · synthetic answer</div>
        </>
      )}
    </div>
  );
}
