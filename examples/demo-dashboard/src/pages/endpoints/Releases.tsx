import { ago, dayHm, n0 } from '../../synthetic/core';
import { API_RELEASES, ENDPOINTS, endpointTo, reqs24 } from '../../synthetic/endpoints';
import { A, exploreHref, href } from '../../router';
import { Badge, PageHeader, Panel } from '../../ui';
import { BigTiles, SubTabs } from '../../backend/ui';
import { ms, share } from '../../backend/format';
import { ENDPOINT_TABS } from './Endpoints';

const pct = (v: number) => `${(v * 100).toFixed(v < 0.01 ? 2 : 1)} %`;

export function Releases() {
  const cur = API_RELEASES[0]!;
  const prev = API_RELEASES[1]!;
  const busiest = [...ENDPOINTS].sort((a, b) => b.rpm - a.rpm).slice(0, 8);
  return (
    <div className="page bk">
      <PageHeader title="Backend releases" sub="Which tendlo-api version runs in production, how did it get there, and did it make anything worse?" />
      <SubTabs tabs={ENDPOINT_TABS} active="endpoints/releases" />
      <BigTiles
        tiles={[
          { title: 'In production', tone: 'blue', value: cur.version, lines: [`deployed ${dayHm(cur.at)} (${ago(cur.at)})`, `commit ${cur.commit} · ${cur.by}`] },
          { title: 'p95 since the deploy', tone: 'green', value: ms(cur.p95), lines: [`${prev.version}: ${ms(prev.p95)}`] },
          { title: '5xx since the deploy', tone: cur.r5 > 0.01 ? 'red' : 'green', value: pct(cur.r5), lines: [`${prev.version}: ${pct(prev.r5)}`] },
          { title: '4xx since the deploy', tone: 'green', value: pct(cur.r4), lines: [`${prev.version}: ${pct(prev.r4)}`] },
          { title: 'Releases, 30 days', tone: 'grey', value: API_RELEASES.length, lines: ['1 hotfix · 1 made a route worse'] },
        ]}
      />

      <div className="bk-stack">
        <Panel title="Versions" sub="newest first · each version's numbers run from its deploy to the next one">
          <table className="t">
            <thead>
              <tr>
                <th>Version</th>
                <th>Deployed (Berlin)</th>
                <th>Commit</th>
                <th>What changed</th>
                <th className="num">Requests</th>
                <th className="num">p95</th>
                <th className="num">5xx</th>
                <th className="num">4xx</th>
                <th>Against the one before</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {API_RELEASES.map((r) => (
                <tr key={r.version}>
                  <td className="mono strong">{r.version} {r.current && <Badge tone="green">live</Badge>}</td>
                  <td className="mono">{dayHm(r.at)}</td>
                  <td className="mono">{r.commit}</td>
                  <td>{r.changes}</td>
                  <td className="num mono">{n0(r.requests)}</td>
                  <td className="num mono">{ms(r.p95)}</td>
                  <td className={`num mono ${r.r5 > 0.01 ? 'red' : ''}`}>{pct(r.r5)}</td>
                  <td className="num mono">{pct(r.r4)}</td>
                  <td><Badge tone={r.verdict === 'worse' ? 'red' : r.verdict === 'better' ? 'green' : 'grey'}>{r.verdict}</Badge> <span className="muted">{r.note}</span></td>
                  <td><a href={href(exploreHref('loki', `{service_name="tendlo-api", service_version="${r.version}"} |= "error"`))}>Logs ↗</a></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="foot">
            Deploy annotations from CI, and <code>service.version</code> on every span and metric of tendlo-api: a version's numbers are its own requests, not a time window around the deploy.
          </p>
        </Panel>

        <Panel title={`Busiest routes since ${cur.version}`} sub={`against ${prev.version}`}>
          <table className="t">
            <thead>
              <tr>
                <th>Route</th>
                <th className="num">Requests / day</th>
                <th className="num">p95 now</th>
                <th className="num">p95 before</th>
                <th className="num">Change</th>
              </tr>
            </thead>
            <tbody>
              {busiest.map((e, i) => {
                const before = e.p95 * (i === 2 ? 1.21 : 0.97 + (i % 3) * 0.02);
                const ch = (e.p95 - before) / before;
                return (
                  <tr key={e.method + e.route}>
                    <td><A to={endpointTo(e)} className="mono">{`${e.method} ${e.route}`}</A></td>
                    <td className="num mono">{n0(reqs24(e))}</td>
                    <td className="num mono">{ms(e.p95)}</td>
                    <td className="num mono">{ms(before)}</td>
                    <td className={`num mono ${ch < -0.1 ? 'green' : ch > 0.1 ? 'red' : ''}`}>{ch >= 0 ? '+' : '−'}{share(Math.abs(ch), 1, 0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Panel>
      </div>
    </div>
  );
}
