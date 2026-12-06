import { useState } from 'react';
import { n0 } from '../../synthetic/core';
import { ENDPOINTS, endpointTo, reqs24 } from '../../synthetic/endpoints';
import { EDGE_SETTINGS, STATUS_MIX, VHOSTS, edgeTotals } from '../../synthetic/infrastructure';
import { A, exploreHref, href } from '../../router';
import { Badge, PageHeader, Panel } from '../../ui';
import { LineChart, C, RouteName, Seg, Stats, SubTabs, usePager } from '../../backend/ui';
import { ms, share } from '../../backend/format';
import { INFRA_TABS } from './Infrastructure';

export function Edge() {
  const [bind, setBind] = useState('all');
  const [sort, setSort] = useState<'p95' | 'p50' | 'calls'>('p95');
  const vhosts = VHOSTS.filter((v) => bind === 'all' || v.binds === bind);
  const vpager = usePager(vhosts, 10);
  const routes = ENDPOINTS.filter((e) => reqs24(e) > 20 && e.route !== '/').sort((a, b) => (sort === 'calls' ? b.rpm - a.rpm : sort === 'p50' ? b.p50 - a.p50 : b.p95 - a.p95));
  const rpager = usePager(routes, 10);
  const api = edgeTotals.api;
  return (
    <div className="page bk dash">
      <PageHeader title="Nginx edge" sub={`Is the public edge serving well, where does its traffic go, and which API routes are slow? ${VHOSTS.length} vhosts; app-1 serves the public edge, app-2 stands by.`} />
      <SubTabs tabs={INFRA_TABS} active="infrastructure/edge" />
      <div className="bk-stack">
        <Panel title="Requests · 5xx · 499 client closed · API 4xx · Rate limits" sub="every vhost, last 24 hours">
          <Stats
            stats={[
              { label: 'Requests', value: n0(edgeTotals.req), lines: [`api.tendlo.example ${n0(api.req)} · otel.tendlo.example ${n0(VHOSTS[3]!.req)}`] },
              { label: '5xx', value: n0(edgeTotals.s5), tone: 'orange', lines: [`${share(edgeTotals.s5, edgeTotals.req)} · status ${n0(VHOSTS[7]!.s5)}, help ${VHOSTS[8]!.s5}, api ${api.s5}`] },
              { label: '499 client closed', value: n0(edgeTotals.c499), lines: [`${share(edgeTotals.c499, edgeTotals.req)} · mostly otel (phones leaving the app)`] },
              { label: 'API 4xx', value: share(api.c4, api.req), lines: [`${n0(api.c4)} of ${n0(api.req)}`] },
              { label: 'Rate limits', value: n0(edgeTotals.limited), lines: ['429 from limit_req: login 188, signature uploads 24'] },
            ]}
          />
          <p className="foot">The edge access log in Loki (JSON, <code>service_name="nginx"</code>): <a href={href(exploreHref('loki', 'sum by (status) (count_over_time({service_name="nginx"} | json [1h]))'))}>Explore ↗</a></p>
        </Panel>

        <Panel title="Status mix over time" sub="requests per 1h by status class">
          <LineChart
            times={STATUS_MIX.hours}
            bars
            stacked
            height={180}
            series={[
              { name: '2xx', color: C.green, values: STATUS_MIX.s2 },
              { name: '3xx', color: C.blue, values: STATUS_MIX.s3 },
              { name: '4xx', color: C.orange, values: STATUS_MIX.s4 },
              { name: '5xx', color: C.red, values: STATUS_MIX.s5 },
            ]}
          />
          <p className="foot">Each bar is the hour that ends at it. 499 (client closed) counts as 4xx.</p>
        </Panel>

        <Panel title="Upstreams" sub="the vhost files; numbers last 24 hours">
          <div className="fbar">
            <Seg
              options={[
                { label: `All ${VHOSTS.length}`, value: 'all' },
                { label: `Public ${VHOSTS.filter((v) => v.binds === 'public').length}`, value: 'public' },
                { label: `VPN only ${VHOSTS.filter((v) => v.binds === 'VPN only').length}`, value: 'VPN only' },
              ]}
              value={bind}
              onChange={(v) => { setBind(v); vpager.reset(); }}
            />
          </div>
          <table className="t">
            <thead>
              <tr><th>Vhost</th><th>Binds</th><th>Upstream servers</th><th className="num">Requests</th><th className="num">Share</th><th className="num">5xx</th><th className="num">499</th><th className="num">4xx</th><th className="num">p50 / p95</th><th>Read timeout</th><th>Body max</th></tr>
            </thead>
            <tbody>
              {vpager.shown.map((v) => (
                <tr key={v.host}>
                  <td className="mono strong">{v.host === 'api.tendlo.example' ? <A to="endpoints">{v.host}</A> : v.host}</td>
                  <td><span className={`bind ${v.binds === 'public' ? 'pub' : 'vpn'}`}>{v.binds}</span></td>
                  <td className="mono" style={{ fontSize: 10 }}>{v.ups.map((u) => u.split(':')[0] && u.includes(':') ? <span key={u}><A to={`infrastructure/servers/${u.split(':')[0]}`}>{u.split(':')[0]}</A>:{u.split(':')[1]} </span> : <span key={u}>{u} </span>)}</td>
                  <td className="num mono">{n0(v.req)}</td>
                  <td className="num mono">{share(v.req, edgeTotals.req)}</td>
                  <td className={`num mono ${v.s5 ? 'red' : ''}`}>{n0(v.s5)}</td>
                  <td className="num mono">{n0(v.c499)}</td>
                  <td className="num mono">{n0(v.c4)}</td>
                  <td className="num mono">{ms(v.p50)} / {ms(v.p95)}</td>
                  <td className="mono">{v.timeout}</td>
                  <td className="mono">{v.body}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {vpager.pager}
          <p className="foot">Vhost files from the ops repo; numbers from the edge access log (<code>$host</code>, <code>$request_time</code>, <code>$upstream_addr</code>). status.tendlo.example answers 503 on every call: its upstream on ops-1 was never started after the move.</p>
        </Panel>

        <Panel title="Slowest API routes" sub={`${routes.length} routes with more than 20 calls, last 24 hours`}>
          <div className="fbar">
            <Seg options={[{ label: 'Slowest p95', value: 'p95' }, { label: 'Slowest p50', value: 'p50' }, { label: 'Most calls', value: 'calls' }]} value={sort} onChange={(v) => { setSort(v); rpager.reset(); }} />
          </div>
          <table className="t">
            <thead><tr><th>Route</th><th className="num">Calls</th><th className="num">p50 app</th><th className="num">p95 app</th><th className="num">p95 edge</th><th>Traces</th></tr></thead>
            <tbody>
              {rpager.shown.map((e) => (
                <tr key={e.method + e.route}>
                  <td><A to={endpointTo(e)}><RouteName method={e.method} route={e.route} /></A></td>
                  <td className="num mono">{n0(reqs24(e))}</td>
                  <td className="num mono">{ms(e.p50)}</td>
                  <td className={`num mono ${e.p95 >= 1000 ? 'orange' : ''}`}>{ms(e.p95)}</td>
                  <td className="num mono">{ms(e.p95 * 1.04 + 3)}</td>
                  <td><a href={href(exploreHref('tempo', `{resource.service.name="tendlo-api" && span.http.route="${e.route}"}`))}>Traces ↗</a></td>
                </tr>
              ))}
            </tbody>
          </table>
          {rpager.pager}
          <p className="foot">App time from Mimir's <code>http_server_request_duration</code>; edge time from <code>$request_time</code>. The Endpoints pages show the same routes over the same range.</p>
        </Panel>

        <Panel title="Edge settings" sub="the ops repo, not the running nginx">
          <table className="t">
            <thead><tr><th>Setting</th><th>Value</th></tr></thead>
            <tbody>
              {EDGE_SETTINGS.map(([k, v]) => (
                <tr key={k}>
                  <td className="mono strong">{k}</td>
                  <td className="wrap">{v} {k === 'limit_req' && <Badge tone="green">on</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>
    </div>
  );
}
