import { Alert } from '@grafana/ui';
import { useState } from 'react';
import { DAY, NOW, ago, dayHm, n0 } from '../../synthetic/core';
import { BACKUPS, CERTS, DEPLOYS, HOSTS, PROBES, edgeTotals, type Host } from '../../synthetic/infrastructure';
import { A, exploreHref, href } from '../../router';
import { Badge, Dot, PageHeader, Panel } from '../../ui';
import { Meter, Seg, Stats, SubTabs, usePager } from '../../backend/ui';
import { bytes, date, share } from '../../backend/format';

export const INFRA_TABS = [
  { label: 'Overview', to: 'infrastructure' },
  ...HOSTS.map((h) => ({ label: h.key, to: `infrastructure/servers/${h.key}` })),
  { label: 'Nginx edge', to: 'infrastructure/edge' },
];

const daysTo85 = (h: Host) => (h.growth <= 0 ? Infinity : ((0.85 - h.diskPct / 100) * h.disk) / h.growth);
const rank = (code: number) => (!code ? 0 : code >= 500 ? 1 : 2);
const fmtDays = (d: number) => (!isFinite(d) ? '–' : d > 365 ? '> 1 y' : `~${Math.round(d)} d`);

export function Infrastructure() {
  const [cf, setCf] = useState<'all' | 'soon'>('all');
  const [pf, setPf] = useState<'all' | 'ok' | '5xx' | 'none'>('all');
  const certs = CERTS.filter((c) => cf === 'all' || c.left < 30);
  const probes = PROBES.filter((p) => pf === 'all' || (pf === 'ok' && p.code && p.code < 500) || (pf === '5xx' && p.code >= 500) || (pf === 'none' && !p.code)).sort((a, b) => rank(a.code) - rank(b.code));
  const certPager = usePager(certs, 8);
  const probePager = usePager(probes, 8);
  const first = [...HOSTS].sort((a, b) => daysTo85(a) - daysTo85(b))[0]!;
  const silent = PROBES.filter((p) => !p.code).length;
  const soon = CERTS.filter((c) => c.left < 30);
  const app1 = HOSTS[0]!;

  return (
    <div className="page bk dash">
      <PageHeader title="Infrastructure" sub="Is the fleet healthy, and what breaks first? The five dedicated boxes, the nginx edge, certificates, probes, backups and deploys." />
      <SubTabs tabs={INFRA_TABS} active="infrastructure" />

      <Alert severity="warning" title="One box carries production: app-1 runs the API, the public edge, the Redis master and the Postgres leader">
        Postgres and Redis fail over to app-2; the API and the edge need a manual switch (DNS to app-2's standby edge, about 10 minutes). At the range's end the Postgres leader reports replica app-2 (lag 0 B), and Redis reports role primary. <A to="infrastructure/servers/app-1">app-1 →</A>
      </Alert>

      <div className="bk-stack">
        <Panel title="The fleet at a glance" sub="last 24 hours">
          <Stats
            stats={[
              { label: 'Servers up', value: `${HOSTS.length} / ${HOSTS.length}`, tone: 'green', lines: ['all report host metrics; none restarted in the range'] },
              { label: 'Edge 5xx', value: n0(edgeTotals.s5), tone: 'orange', lines: [<>{share(edgeTotals.s5, edgeTotals.req)} of {n0(edgeTotals.req)} requests; status.tendlo.example answers 503 on every call · <A to="infrastructure/edge">Nginx edge →</A></>] },
              { label: 'Certificates under 30 days', value: soon.length, tone: soon.length ? 'orange' : 'green', lines: [`of ${CERTS.length} probed; soonest ${CERTS[0]!.name} in ${CERTS[0]!.left} d`] },
              { label: 'Probes without an answer', value: `${silent} / ${PROBES.length}`, lines: [`${PROBES.filter((p) => p.err.startsWith('DNS')).length} names no longer resolve`] },
              { label: 'First disk to fill (85 %)', value: fmtDays(daysTo85(first)), tone: 'orange', lines: [`${first.key}, ${first.diskPct} % used, +${bytes(first.growth)} a day`] },
              { label: 'Last backup', value: ago(BACKUPS[0]!.last), tone: BACKUPS.every((b) => b.ok) ? 'green' : 'orange', lines: [`${BACKUPS.filter((b) => !b.ok).length} of ${BACKUPS.length} jobs late`] },
            ]}
          />
        </Panel>

        <Panel title="Servers" sub="CPU over the last 24 hours; memory, swap and disk at its end">
          <div className="servers">
            {HOSTS.map((h) => (
              <div key={h.key} className={`server ${h.warn ? 'warn' : ''}`} title={h.warn}>
                <div className="hd">
                  <Dot tone={h.warn ? 'orange' : 'green'} />
                  <A to={`infrastructure/servers/${h.key}`}>{h.key}</A>
                  <span className="ip">{h.ip}</span>
                </div>
                <div className="role">{h.role}</div>
                <div className="hw">{h.hw} · {h.cpus} CPUs reported</div>
                <div className="row"><span>CPU</span><Meter pct={h.cpu} /><span>{h.cpu} % · peak {h.cpuPeak} %</span></div>
                <div className="row"><span>MEM</span><Meter pct={h.mem} /><span>{h.mem} % of {bytes(h.memTotal)}</span></div>
                <div className="row"><span>DISK</span><Meter pct={h.diskPct} tone={h.diskPct > 60 ? 'orange' : undefined} /><span>{h.diskPct} %</span></div>
                <div className="procs">
                  {h.procs.slice(0, 3).map((p) => <span key={p.name} title={p.what}>{p.name} {bytes(p.mem)}</span>)}
                </div>
                <div className="ft">swap {bytes(h.swap)} · up {((NOW - h.up) / DAY).toFixed(1)} days</div>
                {h.key === 'app-1' && <A to="infrastructure/edge">Nginx edge →</A>}
              </div>
            ))}
          </div>
          <p className="foot">
            Mimir <code>job="tendlo/hostmetrics"</code> (the ouo collector agent on every box); the chips are each box's three largest executables by memory (<code>process_memory_usage</code>). Role and hardware: the ops inventory.
          </p>
        </Panel>

        <Panel title="Deploys and changes" sub="last 24 hours and the last deploy of production">
          <table className="t">
            <thead><tr><th>When (Berlin)</th><th>What</th><th>Where</th><th>How we know</th></tr></thead>
            <tbody>
              {DEPLOYS.map((d) => (
                <tr key={d.what}>
                  <td className="mono">{dayHm(d.at)}</td>
                  <td>{d.what.startsWith('tendlo-api 2026.12.4') ? <A to="endpoints/releases">{d.what}</A> : d.what}</td>
                  <td><A to={`infrastructure/servers/${d.where}`}>{d.where}</A></td>
                  <td className="muted">{d.how}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <div className="bk-grid2" style={{ marginBottom: 0 }}>
          <Panel title="Certificates" sub={`${CERTS.length} names probed, at the range's end`}>
            <div className="fbar">
              <Seg options={[{ label: `All ${CERTS.length}`, value: 'all' }, { label: `Under 30 days ${soon.length}`, value: 'soon' }]} value={cf} onChange={(v) => { setCf(v); certPager.reset(); }} />
            </div>
            <table className="t">
              <thead><tr><th>Name</th><th>Expires</th><th className="num">Left</th></tr></thead>
              <tbody>
                {certPager.shown.map((c) => (
                  <tr key={c.name}>
                    <td className="mono">{c.name}</td>
                    <td>{date(c.expires)}</td>
                    <td className={`num mono ${c.left < 14 ? 'red' : c.left < 30 ? 'orange' : ''}`}>{c.left} d</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {certPager.pager}
            <p className="foot">Mimir <code>httpcheck_tls_cert_remaining</code>. Renewal is certbot's timer; a certificate under 30 days means it did not renew. Last certbot run: {dayHm(DEPLOYS[2]!.at)}, ok.</p>
          </Panel>
          <Panel title="Probes" sub={`${PROBES.length} URLs the probe checks, at the range's end`}>
            <div className="fbar">
              <Seg
                options={[
                  { label: `All ${PROBES.length}`, value: 'all' },
                  { label: `Answering ${PROBES.filter((p) => p.code && p.code < 500).length}`, value: 'ok' },
                  { label: `5xx ${PROBES.filter((p) => p.code >= 500).length}`, value: '5xx' },
                  { label: `No answer ${silent}`, value: 'none' },
                ]}
                value={pf}
                onChange={(v) => { setPf(v); probePager.reset(); }}
              />
            </div>
            <table className="t">
              <thead><tr><th>URL</th><th>Answer</th></tr></thead>
              <tbody>
                {probePager.shown.map((p) => (
                  <tr key={p.url}>
                    <td className="mono">{p.url}</td>
                    <td>{p.code ? <><Badge tone={p.code >= 500 ? 'red' : p.code >= 400 ? 'grey' : 'green'}>{p.code}</Badge> <span className="muted mono">{p.ms} ms</span></> : <span className="red">no answer: {p.err}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {probePager.pager}
            <p className="foot">Mimir <code>httpcheck_status</code> and <code>httpcheck_error</code>, GET on each URL. A 4xx on an API's / is its normal answer.</p>
          </Panel>
        </div>

        <div className="bk-grid2" style={{ marginBottom: 0 }}>
          <Panel title="Disk forecast" sub="root filesystem; linear fit over 14 days">
            <table className="t">
              <thead><tr><th>Server</th><th>Used</th><th className="num">Growth / day</th><th className="num">85 % in</th><th className="num">Inodes</th></tr></thead>
              <tbody>
                {[...HOSTS].sort((a, b) => daysTo85(a) - daysTo85(b)).map((h) => (
                  <tr key={h.key}>
                    <td><A to={`infrastructure/servers/${h.key}`}>{h.key}</A></td>
                    <td className="mono">{bytes((h.diskPct / 100) * h.disk)} of {bytes(h.disk)} ({h.diskPct} %)</td>
                    <td className="num mono">+{bytes(h.growth)}</td>
                    <td className={`num mono ${daysTo85(h) < 120 ? 'orange' : ''}`}>{fmtDays(daysTo85(h))}</td>
                    <td className="num mono">{h.inodes} %</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="foot">ops-1 grows with Loki and Tempo's retention (14 days) and Muninn's replays (30 days): <a href={href(exploreHref('mimir', 'system_filesystem_usage{host_name="ops-1", mountpoint="/", state="used"}'))}>Explore ↗</a></p>
          </Panel>
          <Panel title="Backups" sub="last success per job">
            <table className="t">
              <thead><tr><th>Backup</th><th>Last success</th><th className="num">Size</th><th>Restore test</th></tr></thead>
              <tbody>
                {BACKUPS.map((b) => (
                  <tr key={b.what}>
                    <td><Dot tone={b.ok ? 'green' : 'orange'} /> {b.what}<div className="muted" style={{ fontSize: 10 }}>{b.where}</div></td>
                    <td className={b.ok ? '' : 'orange'}>{ago(b.last)}</td>
                    <td className="num mono">{bytes(b.size)}</td>
                    <td className="muted">{b.restore ? `ok, ${ago(b.restore)}` : 'never'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="foot"><code>backup_last_success_timestamp</code> from each job. The signed PDFs copy runs daily and is 25 h old: one run late.</p>
          </Panel>
        </div>
      </div>
      <p className="foot">Production: {app1.key} at {app1.ip}. Every address is on the private network; the public edge is the only thing that listens on the internet.</p>
    </div>
  );
}
