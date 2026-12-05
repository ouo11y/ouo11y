import { useState } from 'react';
import { dayHm, n0 } from '../../synthetic/core';
import { COMMANDS, MEM24, PREFIXES, REDIS, cmdTotal } from '../../synthetic/redis';
import { A, exploreHref, href } from '../../router';
import { Badge, PageHeader, Panel } from '../../ui';
import { C, LineChart, Seg, ShareBar, Stats, SubTabs, usePager } from '../../backend/ui';
import { bytes, hhmm, share, us } from '../../backend/format';

export const REDIS_TABS = [
  { label: 'Overview', to: 'redis' },
  { label: 'bull:* (legacy keys)', to: 'redis/prefixes/bull' },
];

export function Redis() {
  const [group, setGroup] = useState('All');
  const groups = ['All', 'BullMQ', 'Queue polling', 'Rate limits & locks', 'Sessions', 'Connections & monitoring'];
  const rows = COMMANDS.filter((c) => group === 'All' || c.group === group);
  const pager = usePager(rows, 15);
  const shownCalls = rows.reduce((a, c) => a + c.calls, 0);
  const shownCpu = rows.reduce((a, c) => a + c.cpu, 0);
  const totalKeys = PREFIXES.reduce((a, p) => a + p.keys, 0);
  const dead = PREFIXES.filter((p) => p.dead);
  const first = MEM24[0]!;
  const last = MEM24[MEM24.length - 1]!;
  return (
    <div className="page">
      <PageHeader title="Redis" sub={`Is tendlo-redis healthy, what fills its memory, and who uses it? Production Redis on ${REDIS.host} (BullMQ queues, rate limits, admin sessions and the legacy bull:* keys), from the OTel redis receiver in Mimir.`} />
      <SubTabs tabs={REDIS_TABS} active="redis" />
      <div className="eyebrow">Redis {REDIS.version} · BullMQ + rate limits + sessions · production</div>
      <div className="bk-stack">
        <Panel title="Memory, keys, hit ratio, ops, evicted" sub="now · evicted over the range">
          <Stats
            stats={[
              { label: 'Memory', value: bytes(REDIS.used), lines: [`of ${bytes(REDIS.max)} maxmemory (${share(REDIS.used, REDIS.max, 0)})`] },
              { label: 'Keys', value: n0(REDIS.keys), lines: [`${n0(REDIS.ttl)} with a TTL`] },
              { label: 'Hit ratio', value: `${REDIS.hit} %`, lines: ['5 min · BullMQ polling misses; not a cache'] },
              { label: 'Ops / s', value: REDIS.ops, lines: [`${REDIS.clients} clients, ${REDIS.blocked} blocked`] },
              { label: 'Evicted', value: REDIS.evicted, tone: 'green', lines: ['no connection rejected'] },
              { label: 'Fragmentation', value: REDIS.frag.toFixed(2), lines: [`RSS ${bytes(REDIS.rss)} for ${bytes(REDIS.used)} used`] },
            ]}
          />
          <p className="foot">Persistence: AOF everysec + RDB, eviction policy <code>noeviction</code> (BullMQ needs it).</p>
        </Panel>

        <div className="bk-grid2" style={{ marginBottom: 0 }}>
          <Panel title="Dead keys" sub="written by nothing that runs today" end={<A to="redis/prefixes/bull">Open bull:* →</A>}>
            {dead.map((p) => (
              <div key={p.prefix}>
                <div style={{ fontSize: 22, color: 'var(--orange)' }}>{bytes(p.bytes)}</div>
                <div className="muted" style={{ fontSize: 10.5 }}>
                  {n0(p.keys)} keys under <code className="k">{p.prefix}</code>, {share(p.bytes, REDIS.used, 0)} of used memory · {p.what}
                </div>
              </div>
            ))}
            <p className="foot">The nightly key census on the replica (SCAN + MEMORY USAGE), exported as <code>redis_prefix_keys</code> and <code>redis_prefix_bytes</code>.</p>
          </Panel>
          <Panel title="Key prefixes" sub="memory and keys per prefix">
            <table className="t">
              <thead><tr><th>Prefix</th><th className="num">Keys</th><th className="num">Memory</th><th className="num">Share</th><th /><th>TTL</th></tr></thead>
              <tbody>
                {PREFIXES.map((p) => (
                  <tr key={p.prefix}>
                    <td className="mono strong" title={p.what}>{p.dead ? <A to="redis/prefixes/bull">{p.prefix}</A> : p.prefix} {p.dead && <Badge tone="orange">dead</Badge>}</td>
                    <td className="num mono">{n0(p.keys)}</td>
                    <td className="num mono">{bytes(p.bytes)}</td>
                    <td className="num mono">{share(p.keys, totalKeys, 0)}</td>
                    <td><ShareBar pct={(p.bytes / PREFIXES[0]!.bytes) * 100} /></td>
                    <td className="muted" style={{ fontSize: 10 }}>{p.ttl}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        </div>

        <Panel title="Memory" sub="used memory and keys, last 24 hours" end={<a href={href(exploreHref('mimir', 'redis_memory_used{job="tendlo/redis"}'))}>Explore ↗</a>}>
          <LineChart labels={MEM24.map((p) => hhmm(p.t))} fmt={(v) => bytes(v)} series={[{ name: 'used memory', color: C.green, values: MEM24.map((p) => p.mem) }]} height={140} />
          <p className="foot">
            {dayHm(first.t)} → {dayHm(last.t)} · last {bytes(last.mem)} · change {last.mem < first.mem ? '−' : '+'}{bytes(Math.abs(last.mem - first.mem))} · keys {n0(REDIS.keys)}
          </p>
        </Panel>

        <Panel title="Commands" sub="last 24 hours">
          <div className="fbar">
            <Seg options={groups.map((g) => ({ label: `${g} ${g === 'All' ? COMMANDS.length : COMMANDS.filter((c) => c.group === g).length}`, value: g }))} value={group} onChange={(v) => { setGroup(v); pager.reset(); }} />
            <span className="muted" style={{ fontSize: 10.5 }}>shown: {share(shownCalls, cmdTotal)} of calls, {shownCpu.toFixed(1)} % of Redis's time</span>
          </div>
          <table className="t">
            <thead>
              <tr><th>Command</th><th className="num">Calls</th><th className="num">per second</th><th className="num">Share of calls</th><th className="num">Share of Redis time</th><th /><th className="num">p99</th><th>who</th></tr>
            </thead>
            <tbody>
              {pager.shown.map((c) => (
                <tr key={c.cmd}>
                  <td className="mono strong">{c.cmd}</td>
                  <td className="num mono">{n0(c.calls)}</td>
                  <td className="num mono">{(c.calls / 86_400).toFixed(1)}</td>
                  <td className="num mono">{share(c.calls, cmdTotal)}</td>
                  <td className={`num mono ${c.cpu > 50 ? 'orange' : ''}`}>{c.cpu.toFixed(1)} %</td>
                  <td><ShareBar pct={c.cpu} /></td>
                  <td className="num mono">{us(c.p99)}</td>
                  <td className="muted">{c.who}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pager.pager}
          <p className="foot">
            <code>redis_cmd_calls</code> and <code>redis_cmd_usec</code> (commandstats) over the range; commands a Lua script runs count too, so BullMQ's scripts show as evalsha and as the commands inside them. p99 is Redis's latencystats, the highest value it reported in the range. Owners: from tendlo-api's code.
          </p>
        </Panel>

        <Panel title="Clients and persistence" sub="now">
          <dl className="kv">
            <dt>Clients</dt><dd>{REDIS.clients} connected, {REDIS.blocked} blocked (BullMQ workers waiting on BZPOPMIN) · by name: tendlo-api 118, tendlo-worker 82, bull-board 6, otel 2, other 6</dd>
            <dt>Replication</dt><dd>role primary, 1 replica connected (app-2), lag 0 B · Sentinel quorum 2 of 3</dd>
            <dt>RDB</dt><dd>{REDIS.rdbChanges} writes since the last save · last fork {REDIS.fork} ms · last bgsave ok</dd>
            <dt>AOF</dt><dd>appendfsync everysec · last rewrite ok</dd>
            <dt>Fragmentation</dt><dd>{REDIS.frag.toFixed(2)} (RSS {bytes(REDIS.rss)} for {bytes(REDIS.used)} used)</dd>
            <dt>Uptime</dt><dd>{REDIS.uptimeDays} d · since {dayHm(REDIS.since)}</dd>
          </dl>
        </Panel>
      </div>
    </div>
  );
}
