import { useMemo, useState } from 'react';
import { n0 } from '../../synthetic/core';
import { ENDPOINTS, endpointTo, n4, reqs24, totals, type Ep } from '../../synthetic/endpoints';
import { A, exploreHref, go, href } from '../../router';
import { Badge, PageHeader, Panel } from '../../ui';
import { BigTiles, Check, RouteName, Seg, Spark, SubTabs, usePager } from '../../backend/ui';
import { bytes, ms, rate, share } from '../../backend/format';

export const ENDPOINT_TABS = [
  { label: 'Endpoints', to: 'endpoints' },
  { label: 'Query signatures', to: 'database/signatures' },
  { label: 'Backend releases', to: 'endpoints/releases' },
];

type Sort = 'rpm' | 'p50' | 'p95' | 'p99' | '4xx' | '5xx' | 'req' | 'resp' | 'qpr' | 'sql' | 'route';
type Only = '' | '5xx' | 'slow' | '4xx' | 'n1';
const SORTS: Record<Sort, (e: Ep) => number | string> = {
  rpm: (e) => e.rpm,
  p50: (e) => e.p50,
  p95: (e) => e.p95,
  p99: (e) => e.p99,
  '4xx': (e) => e.r4,
  '5xx': (e) => e.s5,
  req: (e) => e.req ?? -1,
  resp: (e) => e.resp,
  qpr: (e) => e.sqlPer ?? -1,
  sql: (e) => e.sqlShare ?? -1,
  route: (e) => e.route,
};
const APPS = ['All', 'Helper app', 'Admin web', 'Webhook', 'Other'];
const isBad = (e: Ep) => e.p95 >= 5000 || e.r4 > 0.1;
const tone = (v: number) => (v >= 5000 ? 'red' : v >= 1000 ? 'orange' : '');
const appClass = (a: string) => (a === 'Helper app' ? 'helper' : a === 'Admin web' ? 'admin' : a === 'Webhook' ? 'hook' : '');
const traces = (route?: string) => exploreHref('tempo', route ? `{resource.service.name="tendlo-api" && span.http.route="${route}"}` : '{resource.service.name="tendlo-api" && kind=server}');

interface F {
  app: string;
  flow: string;
  only: Only;
  q: string;
}
const passes = (e: Ep, f: F, skip?: keyof F) =>
  (skip === 'app' || f.app === 'All' || e.app === f.app) &&
  (skip === 'flow' || f.flow === 'All' || e.flow === f.flow) &&
  (skip === 'q' || !f.q || `${e.method} ${e.route}`.toLowerCase().includes(f.q.toLowerCase())) &&
  (skip === 'only' || !f.only || (f.only === '5xx' && e.s5 > 0) || (f.only === 'slow' && e.p95 >= 1000) || (f.only === '4xx' && e.r4 > 0.1) || (f.only === 'n1' && !!e.n1));

export function Endpoints() {
  const [f, setF] = useState<F>({ app: 'All', flow: 'All', only: '', q: '' });
  const [sort, setSort] = useState<Sort>('rpm');
  const rows = useMemo(() => {
    const by = SORTS[sort];
    return ENDPOINTS.filter((e) => passes(e, f)).sort((a, b) => {
      const x = by(a);
      const y = by(b);
      return typeof x === 'string' ? x.localeCompare(y as string) : (y as number) - x || b.rpm - a.rpm;
    });
  }, [f, sort]);
  const pager = usePager(rows, 25);
  const set = (c: Partial<F>) => {
    setF({ ...f, ...c });
    pager.reset();
  };
  const facet = (k: keyof F, pred: (e: Ep) => boolean) => ` ${ENDPOINTS.filter((e) => passes(e, f, k) && pred(e)).length}`;
  const flows = ['All', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'AUTH'].filter((x) => x === 'All' || ENDPOINTS.some((e) => e.flow === x));

  const slowest = ENDPOINTS.reduce((m, e) => (e.p95 > m.p95 ? e : m));
  const heaviest = ENDPOINTS.reduce((m, e) => ((e.sqlShare ?? 0) * e.p50 * e.rpm > (m.sqlShare ?? 0) * m.p50 * m.rpm ? e : m));
  const sqlTime = (e: Ep) => ((e.sqlShare ?? 0) / 100) * e.p50 * reqs24(e);
  const allSql = ENDPOINTS.reduce((a, e) => a + sqlTime(e), 0);
  const nPlus = ENDPOINTS.filter((e) => e.n1).length;
  const filter = (only: Only, text: string) => (
    <a onClick={() => set({ only })}>{text}</a>
  );

  const head = (label: string, k: Sort, num = true, title?: string) => (
    <th className={num ? 'num' : ''} title={title}>
      <button className={`sort ${sort === k ? 'on' : ''}`} onClick={() => setSort(k)}>
        {label}
        {sort === k ? (k === 'route' ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  );

  return (
    <div className="page">
      <PageHeader
        title="Endpoints"
        sub="Which backend routes carry the traffic, which are slow or failing, and where does their time go? Every route of tendlo-api in production with traffic in the range."
      />
      <SubTabs tabs={ENDPOINT_TABS} active="endpoints" />
      <BigTiles
        tiles={[
          { title: 'Requests', tone: 'blue', value: n0(totals.requests), lines: [`${rate(totals.rpm)} req/min`, `${ENDPOINTS.length} routes with traffic`] },
          { title: 'HTTP 5xx', tone: totals.c5 ? 'orange' : 'green', value: n0(totals.c5), lines: [`${share(totals.c5, totals.requests)} of responses`, filter('5xx', `${ENDPOINTS.filter((e) => e.s5).length} routes with 5xx`)] },
          { title: 'Client errors 4xx', tone: 'green', value: share(totals.c4, totals.requests), lines: [`${n0(totals.c4)} responses`, filter('4xx', `${ENDPOINTS.filter((e) => e.r4 > 0.1).length} routes above 10 %`)] },
          { title: 'Slowest p95', tone: slowest.p95 >= 5000 ? 'red' : 'orange', value: ms(slowest.p95), lines: [<A key="s" to={endpointTo(slowest)}>{`${slowest.method} ${slowest.route}`}</A>, filter('slow', `${ENDPOINTS.filter((e) => e.p95 >= 1000).length} routes with p95 ≥ 1 s`)] },
          { title: 'Most SQL time (of all routes)', tone: nPlus ? 'orange' : 'blue', value: share(sqlTime(heaviest), allSql), lines: [<A key="h" to={endpointTo(heaviest)}>{`${heaviest.method} ${heaviest.route}`}</A>, filter('n1', `${nPlus} routes with N+1`)] },
        ]}
      />

      <Panel title="Endpoints" sub="last 24 hours · click a row for the route's traffic, latency, requests and traces" end={<a href={href(traces())}>All backend traces ↗</a>}>
        <div className="fbar">
          <input className="inp" style={{ width: 230 }} placeholder="⌕ method or path, e.g. POST /v2/visits" value={f.q} onChange={(e) => set({ q: e.target.value })} />
          <Seg options={APPS.map((a) => ({ label: `${a}${facet('app', (e) => a === 'All' || e.app === a)}`, value: a }))} value={f.app} onChange={(v) => set({ app: v })} />
          <Seg options={flows.map((x) => ({ label: `${x}${facet('flow', (e) => x === 'All' || e.flow === x)}`, value: x }))} value={f.flow} onChange={(v) => set({ flow: v })} />
        </div>
        <div className="fbar">
          <Check label={`With 5xx${facet('only', (e) => e.s5 > 0)}`} on={f.only === '5xx'} onChange={(v) => set({ only: v ? '5xx' : '' })} />
          <Check label={`p95 ≥ 1 s${facet('only', (e) => e.p95 >= 1000)}`} on={f.only === 'slow'} onChange={(v) => set({ only: v ? 'slow' : '' })} />
          <Check label={`4xx above 10 %${facet('only', (e) => e.r4 > 0.1)}`} on={f.only === '4xx'} onChange={(v) => set({ only: v ? '4xx' : '' })} />
          <Check label={`N+1 suspected${facet('only', (e) => !!e.n1)}`} on={f.only === 'n1'} onChange={(v) => set({ only: v ? 'n1' : '' })} />
        </div>
        {rows.length === 0 ? (
          <div className="muted" style={{ padding: 20, textAlign: 'center' }}>No route with traffic matches these filters.</div>
        ) : (
          <table className="t">
            <thead>
              <tr>
                {head('Endpoint', 'route', false, 'method · http.route')}
                <th>Flow</th>
                <th>App</th>
                {head('req/min', 'rpm')}
                {head('p50', 'p50')}
                {head('p95', 'p95')}
                {head('p99', 'p99')}
                {head('4xx', '4xx', true, 'share of the route’s responses')}
                {head('5xx', '5xx')}
                {head('Req', 'req', true, 'average request content-length')}
                {head('Resp', 'resp', true, 'average response content-length')}
                {head('SQL/req', 'qpr', true, 'SQL statements per request')}
                {head('SQL %', 'sql', true, 'share of the route’s server time in SQL')}
                <th>7 days</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pager.shown.map((e) => {
                const k = `${e.method} ${e.route}`;
                const to = endpointTo(e);
                const noRoute = e.route === '/';
                return (
                  <tr key={k} className={`${noRoute ? '' : 'click'} ${isBad(e) ? 'bad' : ''}`} onClick={() => !noRoute && go(to)}>
                    <td style={{ maxWidth: 300 }}>
                      {noRoute ? <span title="requests the router matched to no route: probes and scanners"><RouteName method={e.method} route="(no route)" /></span> : <A to={to}><RouteName method={e.method} route={e.route} /></A>}
                    </td>
                    <td className="muted">{e.flow ?? ''}</td>
                    <td><span className={`tag ${appClass(e.app)}`}>{e.app}</span></td>
                    <td className="num mono">{e.rpm >= 0.05 ? rate(e.rpm) : `${reqs24(e) * 7} / 7d`}</td>
                    <td className="num mono">{ms(e.p50)}</td>
                    <td className={`num mono ${tone(e.p95)}`}>{ms(e.p95)}</td>
                    <td className={`num mono ${tone(e.p99)}`}>{ms(e.p99)}</td>
                    <td className={`num mono ${e.r4 > 0.1 ? 'red' : e.r4 > 0.03 ? 'orange' : ''}`}>{share(n4(e), reqs24(e))}</td>
                    <td className={`num mono ${e.s5 ? 'red' : ''}`}>{e.s5}</td>
                    <td className="num mono">{bytes(e.req)}</td>
                    <td className="num mono">{bytes(e.resp)}</td>
                    <td className="num mono">
                      {e.n1 && <span title={`${e.n1.op} ${e.n1.table} ran ${e.n1.times}× in one request`}><Badge tone="red">N+1</Badge> </span>}
                      {e.sqlPer == null ? <span className="muted">–</span> : e.sqlPer >= 10 ? Math.round(e.sqlPer) : e.sqlPer.toFixed(1)}
                    </td>
                    <td className={`num mono ${(e.sqlShare ?? 0) >= 50 ? 'orange' : ''}`}>{e.sqlShare == null ? <span className="muted">–</span> : `${e.sqlShare} %`}</td>
                    <td><Spark values={e.perDay} tone={isBad(e) ? 'red' : undefined} title={e.perDay.map(n0).join(' · ')} /></td>
                    <td onClick={(ev) => ev.stopPropagation()}>{!noRoute && <a href={href(traces(e.route))} title="Traces of this route">↗</a>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {pager.pager}
        <p className="foot">
          {rows.length} of {ENDPOINTS.length} routes with traffic · Rows tinted red: p95 ≥ 5 s or 4xx above 10 %. req/min, p50/p95/p99, 4xx and 5xx: Mimir <code>http_server_request_duration</code> (production API instances). Req and Resp: average content-length in the API's access log (Loki), paths folded to routes. SQL/req and SQL %: Tempo TraceQL metrics over every trace, <code>db.query</code> spans by the trace's root. N+1: one statement shape repeated 10+ times in one request. 7 days: requests per day.
        </p>
      </Panel>
    </div>
  );
}
