import { useMemo, useState } from 'react';
import { dayHm, dayTime, n0 } from '../../synthetic/core';
import { hostByKey, hostSeries, HOSTS, type Host } from '../../synthetic/infrastructure';
import { exploreHref, href } from '../../router';
import { Building, PageHeader, Panel } from '../../ui';
import { C, LineChart, Seg, Stats, SubTabs, usePager } from '../../backend/ui';
import { bytes, date, hhmm } from '../../backend/format';
import { INFRA_TABS } from './Infrastructure';

export function Server({ host }: { host: string }) {
  const h = hostByKey(host);
  if (!h) return <Building title={host} what={`No server called "${host}" in the fleet. The fleet: ${HOSTS.map((x) => x.key).join(', ')}.`} />;
  return <ServerPage h={h} />;
}

function Chart({ title, values, labels, fmt, q, max }: { title: string; values: number[]; labels: string[]; fmt: (v: number) => string; q: string; max?: number }) {
  const last = values[values.length - 1]!;
  const top = Math.max(...values);
  return (
    <Panel title={title} sub={`last ${fmt(last)} · max ${fmt(top)}`} end={<a href={href(exploreHref('mimir', q))}>Explore</a>}>
      <LineChart labels={labels} series={[{ name: title, color: C.green, values }]} fmt={fmt} height={120} max={max} />
    </Panel>
  );
}

function ServerPage({ h }: { h: Host }) {
  const s = useMemo(() => hostSeries(h), [h]);
  const [sort, setSort] = useState<'mem' | 'peak' | 'cpu'>('mem');
  const procs = [...h.procs].sort((a, b) => (sort === 'cpu' ? b.cpu - a.cpu : sort === 'peak' ? b.peak - a.peak : b.mem - a.mem));
  const pager = usePager(procs, 10);
  const labels = s.t.map(hhmm);
  const sel = `host_name="${h.key}"`;
  const avg = s.cpu.reduce((a, b) => a + b, 0) / s.cpu.length;
  const used = (h.diskPct / 100) * h.disk;
  return (
    <div className="page">
      <PageHeader title={h.key} sub={h.question} />
      <SubTabs tabs={INFRA_TABS} active={`infrastructure/servers/${h.key}`} />
      <div className="bk-stack">
        <Panel title="Facts">
          <dl className="kv">
            <dt>Role</dt><dd>{h.role}</dd>
            <dt>Hardware</dt><dd>{h.hw} · {h.cpus} CPUs reported</dd>
            <dt>OS</dt><dd>{h.os}</dd>
            <dt>Private address</dt><dd><code className="k">{h.ip}</code></dd>
            <dt>Up since</dt><dd>{dayTime(h.up)} ({((s.t[s.t.length - 1]! - h.up) / 86_400_000).toFixed(1)} days)</dd>
            <dt>Monitoring since</dt><dd>{date(h.up)} in this store</dd>
          </dl>
        </Panel>

        <Panel title="CPU · Memory · Disk / · Swap" sub="at the range's end">
          <Stats
            stats={[
              { label: 'CPU (last 5 min)', value: `${s.cpu[s.cpu.length - 1]!.toFixed(1)} %`, lines: [`last 24 hours: average ${avg.toFixed(1)} %, peak ${h.cpuPeak} % (5 min)`] },
              { label: 'Memory used', value: `${h.mem} %`, lines: [`${bytes((h.mem / 100) * h.memTotal)} of ${bytes(h.memTotal)}`] },
              { label: 'Disk /', value: `${h.diskPct} %`, tone: h.diskPct > 60 ? 'orange' : undefined, lines: [`${bytes(used)} used, ${bytes(h.disk - used)} free, inodes ${h.inodes} %`] },
              { label: 'Swap used', value: bytes(h.swap), lines: [`load 15 min ${(h.cpu / 40).toFixed(2)} per CPU`] },
            ]}
          />
        </Panel>

        <div className="bk-grid3" style={{ marginBottom: 0 }}>
          <Chart title="CPU %" values={s.cpu} labels={labels} fmt={(v) => `${v.toFixed(v < 10 ? 1 : 0)}%`} q={`avg(1 - rate(system_cpu_time_seconds_total{${sel}, state="idle"}[5m]))`} />
          <Chart title="Memory used %" values={s.mem} labels={labels} fmt={(v) => `${v.toFixed(0)}%`} q={`system_memory_utilization{${sel}, state="used"}`} max={100} />
          <Chart title="Disk write" values={s.write} labels={labels} fmt={(v) => `${bytes(v)}/s`} q={`rate(system_disk_io_bytes_total{${sel}, direction="write"}[5m])`} />
        </div>
        <div className="bk-grid3" style={{ marginBottom: 0 }}>
          <Chart title="Disk used /" values={s.disk} labels={labels} fmt={(v) => bytes(v)} q={`system_filesystem_usage{${sel}, mountpoint="/", state="used"}`} />
          <Chart title="Swap used" values={s.swap} labels={labels} fmt={(v) => bytes(v)} q={`system_paging_usage{${sel}, state="used"}`} />
        </div>
        <p className="foot" style={{ marginTop: -4 }}>One point per 15 min; CPU and disk write are averaged over the step. Explore opens the same series.</p>

        <Panel title="Processes" sub={`the ${h.procs.length} largest executables by memory at the range's end`}>
          <div className="fbar">
            <Seg options={[{ label: 'Memory now', value: 'mem' }, { label: 'Memory peak', value: 'peak' }, { label: 'CPU, last 24 hours', value: 'cpu' }]} value={sort} onChange={(v) => { setSort(v); pager.reset(); }} />
          </div>
          <table className="t">
            <thead><tr><th>Process</th><th>What it is</th><th className="num">Memory (RSS)</th><th className="num">Peak in range</th><th className="num">CPU avg (% of box)</th><th>Started</th></tr></thead>
            <tbody>
              {pager.shown.map((p) => (
                <tr key={p.name}>
                  <td className="mono strong">{p.name}</td>
                  <td className="muted">{p.what}</td>
                  <td className="num mono">{bytes(p.mem)}</td>
                  <td className="num mono">{bytes(p.peak)}</td>
                  <td className="num mono">{p.cpu.toFixed(2)} %</td>
                  <td className="mono">{dayHm(p.started)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pager.pager}
          <p className="foot">All processes of one executable are summed. Mimir <code>process_memory_usage</code>, <code>process_cpu_utilization</code>, <code>process_uptime</code>.</p>
        </Panel>

        <Panel title="Services" sub="containers on this box, now">
          <table className="t">
            <thead><tr><th>Container</th><th>Image</th><th>State</th><th className="num">Restarts (24 h)</th><th className="num">Memory</th><th /></tr></thead>
            <tbody>
              {h.services.map((c) => (
                <tr key={c.name}>
                  <td className="mono strong">{c.name}</td>
                  <td className="mono muted">{c.image}</td>
                  <td>{c.state}</td>
                  <td className={`num mono ${c.restarts ? 'orange' : ''}`}>{n0(c.restarts)}</td>
                  <td className="num mono">{bytes(c.mem)}</td>
                  <td><a href={href(exploreHref('loki', `{host_name="${h.key}", container="${c.name}"}`))}>Logs ↗</a></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="foot">The collector's docker_stats receiver. Host log: <a href={href(exploreHref('loki', `{host_name="${h.key}", service_name="journald"}`))}>journald on {h.key} ↗</a></p>
        </Panel>
      </div>
    </div>
  );
}
