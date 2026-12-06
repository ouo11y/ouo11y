import { useState } from 'react';
import { LoadingPlaceholder, RadioButtonGroup, Tab, TabsBar } from '@grafana/ui';
import { dayHm, dayTime, n0, NOW, DAY } from '../../synthetic/core';
import { ENDPOINTS, endpointTo, findEndpoint, n4, reqs24, useDetail, type Detail, type Ep } from '../../synthetic/endpoints';
import { A, exploreHref, go, href } from '../../router';
import { Building, PageHeader, Panel, useClearance } from '../../ui';
import { BarChart, BigTiles, C, LineChart, Status, usePager } from '../../backend/ui';
import { bytes, ms, rate, share, weekday } from '../../backend/format';

const traceHref = (id: string, name: string, dur: number) => exploreHref('tempo', id, { view: 'trace', name, ms: String(dur) });

export function Endpoint({ r }: { r: string }) {
  const e = findEndpoint(r);
  if (!e) {
    return (
      <Building
        title={r || 'Endpoint'}
        what={`No route of tendlo-api matches "${r}" in the range. Pick one on the Endpoints page; ${ENDPOINTS.length} routes have traffic.`}
      />
    );
  }
  return <EndpointPage e={e} />;
}

/** A person's page, when the demo has one: "helper 21588" → people/helper/21588. */
function Person({ who, level }: { who: string; level: number }) {
  const [kind, id] = who.split(' ');
  if (kind === 'helper' && id) return level >= 3 ? <A to={`people/helper/${id}`}>{who}</A> : <span>helper ••••</span>;
  if (kind === 'staff' && id) return <A to={`people/staff/${id}`}>{who}</A>;
  return <span className="muted">{who}</span>;
}

function EndpointPage({ e }: { e: Ep }) {
  const d = useDetail(e);
  const name = `${e.method} ${e.route}`;
  return (
    <div className="page bk">
      <PageHeader title={name} sub={e.screen ? `Called by ${e.screen}.` : 'How much traffic does this route get, how fast is it, how often does it fail, where does its time go, and who calls it?'} />
      <div className="eyebrow">
        Endpoint{e.flow && <> · {e.flow}</>} · {e.app}
        <span className="end">
          <a href={href(exploreHref('tempo', `{resource.service.name="tendlo-api" && span.http.route="${e.route}"}`))}>Traces ↗</a>
          {'   '}
          <A to="endpoints">All endpoints</A>
        </span>
      </div>
      {d ? <Body e={e} d={d} /> : <LoadingPlaceholder text="Loading the route's requests…" />}
    </div>
  );
}

function Body({ e, d }: { e: Ep; d: Detail }) {
  const level = useClearance();
  const [tab, setTab] = useState<'requests' | 'traces' | 'status'>('requests');
  const [cls, setCls] = useState('all');
  const name = `${e.method} ${e.route}`;
  const c4 = n4(e);
  const total = reqs24(e);
  const codes4 = d.statuses.filter(([c]) => c >= 400 && c < 500);
  const outside = d.split.db + d.split.up + d.split.pool;
  const rows = d.rows.filter((q) => cls === 'all' || `${Math.floor(q.status / 100)}xx` === cls);
  const pager = usePager(rows, 25);
  const tracePager = usePager(d.traces, 25);
  const classes = ['2xx', '3xx', '4xx', '5xx'].map((c) => ({ c, n: d.statuses.filter(([s]) => `${Math.floor(s / 100)}xx` === c).reduce((a, [, n]) => a + n, 0) })).filter((x) => x.n > 0);
  const days = Array.from({ length: 7 }, (_, i) => weekday(NOW - (6 - i) * DAY));
  const parts = [
    { name: 'app code', v: d.split.code, c: C.blue },
    { name: 'DB pool wait', v: d.split.pool, c: C.purple },
    { name: `DB queries (${d.split.statements})`, v: d.split.db, c: C.orange },
    { name: 'upstream', v: d.split.up, c: C.red },
  ];
  const oldest = d.rows[d.rows.length - 1];

  return (
    <>
      <BigTiles
        tiles={[
          { title: 'Requests', tone: 'blue', value: n0(total), lines: [`${rate(e.rpm)} req/min`] },
          { title: 'Latency p95', tone: e.p95 >= 5000 ? 'red' : e.p95 >= 1000 ? 'orange' : 'green', value: ms(e.p95), lines: [`p50 ${ms(e.p50)} · p99 ${ms(e.p99)}`, `worst 1h: ${ms(d.worst.v)}, ${dayHm(d.worst.at)}`] },
          { title: 'Client errors 4xx', tone: e.r4 > 0.1 ? 'red' : 'orange', value: share(c4, total), lines: [codes4.length ? codes4.map(([c, n]) => `${n0(n)} × ${c}`).join(' · ') : 'none'] },
          { title: 'HTTP 5xx', tone: e.s5 ? 'red' : 'grey', value: e.s5, lines: [e.s5 ? `${share(e.s5, total)} of responses` : 'none'] },
          { title: 'Time outside the code', tone: 'blue', value: share(outside, d.split.all, 0), lines: [[d.split.db && `DB queries, ${ms(d.split.db + d.split.pool)}`, d.split.up && `upstream ${ms(d.split.up)}`].filter(Boolean).join(' + ') + ` of ${ms(d.split.all)}`, 'one typical trace (Tempo)'] },
          { title: 'Response size', tone: 'grey', value: `${bytes(e.resp)} avg`, lines: [`p50 ${bytes(e.resp * 0.86)} · p95 ${bytes(e.resp * 2.25)}`, e.req != null ? `request avg ${bytes(e.req)}` : 'no request body'] },
        ]}
      />

      <div className="bk-grid2">
        <Panel title="Traffic and latency" sub="p50 and p95 per 1h · last 24 hours">
          <LineChart
            times={d.hours}
            unit="ms"
            height={130}
            legend
            series={[
              { name: 'p50', color: C.green, values: d.p50s },
              { name: 'p95', color: C.orange, values: d.p95s },
            ]}
          />
          <LineChart times={d.hours} bars height={70} legend series={[{ name: 'requests per 1h', color: C.blue, values: d.perHour }]} />
        </Panel>
        <Panel title="Requests per day" sub="Berlin days, the last 7">
          <BarChart labels={days} height={200} stacks={[{ name: 'requests', color: C.blue, values: e.perDay }]} />
        </Panel>
      </div>

      <div className="bk-grid2">
        <Panel title="Where the time goes" sub="one typical request: the route's median trace in the range">
          <div className="timebar">
            {parts.filter((p) => p.v > 0).map((p) => (
              <i key={p.name} style={{ width: `${(p.v / d.split.all) * 100}%`, background: p.c }} title={`${p.name}: ${ms(p.v)}`} />
            ))}
          </div>
          <div className="legend">
            {parts.map((p) => (
              <span key={p.name} className="dot"><i style={{ background: p.c }} />{p.name} {ms(p.v)}</span>
            ))}
          </div>
          <p style={{ margin: '12px 0' }}>
            {ms(d.split.all)} in all. <a href={href(traceHref(d.split.trace, name, d.split.all))}>Open trace {d.split.trace.slice(0, 8)}</a>.
          </p>
          {e.upstream && (
            <table className="t">
              <thead>
                <tr><th>Upstream service</th><th className="num">Calls</th><th className="num">Time</th></tr>
              </thead>
              <tbody>
                <tr><td className="mono">{e.upstream.name}</td><td className="num mono">1</td><td className="num mono">{ms(d.split.up)}</td></tr>
              </tbody>
            </table>
          )}
          {e.n1 && <p className="foot red">N+1: {e.n1.op} on {e.n1.table} ran {e.n1.times}× in one request. <A to="database/signatures">Query signatures</A></p>}
        </Panel>
        <Panel title="Callers" sub="apps and releases, from the access log">
          <table className="t">
            <thead>
              <tr><th>App</th><th>Release</th><th className="num">Requests</th><th className="num">Share</th></tr>
            </thead>
            <tbody>
              {d.callers.map((c) => (
                <tr key={c.release}>
                  <td>{c.app}</td>
                  <td className="mono">{c.release}</td>
                  <td className="num mono">{n0(c.n)}</td>
                  <td className="num mono">{share(c.n, total, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>

      <Panel>
        <div className="ptabs">
          <TabsBar>
            <Tab label="Requests" counter={total} active={tab === 'requests'} onChangeTab={() => setTab('requests')} />
            <Tab label="Traces" counter={d.traces.length} active={tab === 'traces'} onChangeTab={() => setTab('traces')} />
            <Tab label="Status codes" counter={d.statuses.length} active={tab === 'status'} onChangeTab={() => setTab('status')} />
          </TabsBar>
        </div>
        {level < 2 ? (
          <div className="building" style={{ padding: 30 }}><div><h2>Rows need c2 Telemetry</h2><p>At c1 the tiles and charts above are all you see. Switch clearance to c2 or higher.</p></div></div>
        ) : tab === 'requests' ? (
          <>
            <div className="fbar">
              <RadioButtonGroup
                size="sm"
                options={[{ label: `All ${n0(total)}`, value: 'all' }, ...classes.map((x) => ({ label: `${x.c} ${n0(x.n)}`, value: x.c }))]}
                value={cls}
                onChange={(v) => { setCls(v); pager.reset(); }}
              />
              <span className="muted" style={{ fontSize: 12 }}>newest first · a row opens its trace: spans and logs</span>
            </div>
            <table className="t">
              <thead>
                <tr><th>Time (Berlin)</th><th>Status</th><th>Path</th><th>App</th><th>Person</th><th>Session</th><th className="num">Duration</th><th>Trace</th></tr>
              </thead>
              <tbody>
                {pager.shown.map((q) => {
                  const to = traceHref(q.trace, name, q.ms);
                  return (
                    <tr key={q.trace} className="click" onClick={() => go(to)}>
                      <td className="mono">{dayTime(q.at)}</td>
                      <td><Status code={q.status} /></td>
                      <td className="mono ellip" style={{ maxWidth: 360 }}>{level >= 3 ? q.path : q.path.replace(/\/\d{3,}/g, '/••••')}</td>
                      <td>{q.app} <span className="muted mono">{q.release}</span></td>
                      <td onClick={(ev) => ev.stopPropagation()}><Person who={q.person} level={level} /></td>
                      <td onClick={(ev) => ev.stopPropagation()}>{q.session ? <A to={`sessions/replay/${q.session}`} className="mono">{q.sessionShort}</A> : <span className="mono muted" title="older than the sessions the demo keeps">{q.sessionShort}</span>}</td>
                      <td className="num mono">{ms(q.ms)}</td>
                      <td><A to={to} className="mono">{q.trace.slice(0, 8)}</A></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {pager.pager}
            <p className="foot">
              The newest {d.rows.length}{oldest ? `, since ${dayTime(oldest.at)}` : ''} · from the API's access log (Loki), joined to sessions by session id · duration from the trace.
            </p>
          </>
        ) : tab === 'traces' ? (
          <>
            <table className="t">
              <thead>
                <tr><th>Trace</th><th>Started (Berlin)</th><th className="num">Duration</th><th className="num">Spans</th><th>Status</th></tr>
              </thead>
              <tbody>
                {tracePager.shown.map((t) => {
                  const to = traceHref(t.id, name, t.ms);
                  return (
                    <tr key={t.id} className="click" onClick={() => go(to)}>
                      <td><A to={to} className="mono">{t.id.slice(0, 16)}</A></td>
                      <td className="mono">{dayTime(t.at)}</td>
                      <td className="num mono">{ms(t.ms)}</td>
                      <td className="num mono">{t.spans}</td>
                      <td><Status code={t.status} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {tracePager.pager}
            <p className="foot">The newest {d.traces.length} traces Tempo kept of this route.</p>
          </>
        ) : (
          <table className="t">
            <thead>
              <tr><th>Status</th><th className="num">Responses</th><th className="num">Share</th><th /></tr>
            </thead>
            <tbody>
              {d.statuses.map(([c, n]) => (
                <tr key={c}>
                  <td><Status code={c} /></td>
                  <td className="num mono">{n0(n)}</td>
                  <td className="num mono">{share(n, total)}</td>
                  <td><a href={href(exploreHref('loki', `{service_name="tendlo-api"} | route="${e.route}" | status = ${c}`))}>Logs ↗</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      <p className="foot">
        Other routes of the same flow:{' '}
        {ENDPOINTS.filter((x) => x.flow && x.flow === e.flow && x !== e).slice(0, 5).map((x, i) => (
          <span key={x.route + x.method}>{i > 0 && ' · '}<A to={endpointTo(x)}>{`${x.method} ${x.route}`}</A></span>
        ))}
      </p>
    </>
  );
}
