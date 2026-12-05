import { useEffect, useMemo, useRef, useState } from 'react';
import { RrwebFeed, RrwebPlayer, activityMarks, recordedActivity, type RecordedActivity, type RrwebEvent, type SeekHandle } from '@ouo11y/kit';
import { ago, dayTime, hms, mmss, rng } from '../../synthetic/core';
import { sessionById, type ReplayName, type Sess } from '../../model/sessions';
import { A, exploreHref, href } from '../../router';
import { fixture } from '../../constants';
import { Building, PageHeader, useClearance } from '../../ui';

// The recordings are real rrweb recordings of the synthetic Tendlo apps (scripts/record.mjs),
// moved in time so they start when the session does.
const RECORDINGS: Record<ReplayName, () => Promise<{ default: unknown }>> = {
  'helper-sign': () => fixture('replays/helper-sign.json').then((d) => ({ default: d })),
  'admin-confirm-all': () => fixture('replays/admin-confirm-all.json').then((d) => ({ default: d })),
};

function shift(events: RrwebEvent[], to: number): RrwebEvent[] {
  const d = to - events[0]!.timestamp;
  return events.map((e) => {
    const out = { ...e, timestamp: e.timestamp + d };
    if (e.type === 5) {
      const data = e.data as { tag: string; payload: Record<string, number> };
      const p = { ...data.payload };
      for (const k of ['timestamp', 'startTimestamp', 'endTimestamp']) if (typeof p[k] === 'number') p[k] += d / 1000;
      out.data = { ...data, payload: p };
    }
    return out;
  });
}

interface Row {
  time: number;
  title: string;
  detail?: string;
  kind: 'tap' | 'page' | 'other' | 'error' | 'net' | 'log';
  status?: number;
  ms?: number;
  trace?: string;
  method?: string;
  level?: string;
}

const traceOf = (seed: string) => {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) | 0;
  return rng(h).hex(32);
};

/** The session's rows: from the recording when there is one, else from the backend's requests. */
function rowsOf(s: Sess, act: RecordedActivity | null) {
  if (act) {
    const net: Row[] = act.calls
      .filter((c) => c.type !== 'navigate')
      .map((c) => {
        const u = new URL(c.url);
        return { time: c.time, title: `${c.method} ${u.pathname}${u.search}`, kind: 'net', status: c.status, ms: c.durationMs, method: c.method, trace: traceOf(c.url + c.time) };
      });
    const activity: Row[] = [
      { time: s.start, title: 'Session started', kind: 'other' },
      ...act.steps.map((x): Row => ({ time: x.time, title: x.kind === 'tap' ? (s.app === 'helper' ? 'Tapped' : 'Clicked') : x.title, detail: x.detail, kind: x.kind })),
    ];
    const errors: Row[] = [
      ...net.filter((n) => (n.status ?? 0) >= 400).map((n): Row => ({ ...n, kind: 'error', detail: `${n.status} · ${n.ms} ms` })),
      ...act.console.filter((c) => c.level === 'error' || c.level === 'warning').map((c): Row => ({ time: c.time, title: c.text, kind: 'error', level: c.level })),
    ].sort((a, b) => a.time - b.time);
    const logs: Row[] = net.flatMap((n) => [
      { time: n.time, title: `request ${n.method} ${n.title.split(' ')[1]}`, kind: 'log' as const, level: 'info', trace: n.trace },
      { time: n.time + (n.ms ?? 0), title: `response ${n.status} in ${n.ms} ms`, kind: 'log' as const, level: (n.status ?? 0) >= 500 ? 'error' : (n.status ?? 0) >= 400 ? 'warn' : 'info', trace: n.trace },
    ]);
    return { activity, net, errors, logs };
  }
  const net: Row[] = s.reqs.map((q) => ({ time: q.at, title: `${q.method} ${q.path}`, kind: 'net', status: q.status, ms: q.ms, method: q.method, trace: q.trace }));
  const activity: Row[] = [{ time: s.start, title: 'Session started', kind: 'other' }, ...net.map((n): Row => ({ ...n, kind: (n.status ?? 0) >= 400 ? 'error' : 'other', detail: `${n.status} · ${n.ms} ms` }))];
  const errors = net.filter((n) => (n.status ?? 0) >= 400).map((n): Row => ({ ...n, kind: 'error', detail: `${n.status} · ${n.ms} ms` }));
  const logs: Row[] = net.flatMap((n) => [
    { time: n.time, title: `request ${n.title}`, kind: 'log' as const, level: 'info', trace: n.trace },
    { time: n.time + (n.ms ?? 0), title: `response ${n.status} in ${n.ms} ms`, kind: 'log' as const, level: (n.status ?? 0) >= 500 ? 'error' : (n.status ?? 0) >= 400 ? 'warn' : 'info', trace: n.trace },
  ]);
  return { activity, net, errors, logs };
}

type Tab = 'activity' | 'network' | 'errors' | 'traces' | 'logs';

export function Session({ id }: { id: string }) {
  const s = sessionById(id);
  const level = useClearance();
  const player = useRef<SeekHandle>(null);
  const [feed, setFeed] = useState<RrwebFeed | null>(null);
  const [act, setAct] = useState<RecordedActivity | null>(null);
  const [now, setNow] = useState(0);
  const [tab, setTab] = useState<Tab>('activity');
  const [pill, setPill] = useState<'all' | 'tap' | 'other'>('all');
  const [q, setQ] = useState('');

  useEffect(() => {
    if (!s?.replay) return;
    let live = true;
    RECORDINGS[s.replay]().then((m) => {
      if (!live) return;
      const events = shift(m.default as RrwebEvent[], s.start);
      setFeed(RrwebFeed.of(events));
      setAct(recordedActivity(events));
    });
    return () => {
      live = false;
    };
  }, [s]);

  const rows = useMemo(() => (s ? rowsOf(s, act) : null), [s, act]);
  const marks = useMemo(() => (act ? activityMarks(act) : []), [act]);

  if (!s) return <Building title={`Session ${id.slice(0, 8)}`} what="This session is not in the demo's data." />;
  if (level < 2) return <Building title={`Session ${s.id.slice(0, 8)}`} what="Sessions need clearance c2 Telemetry: switch it in the header." />;

  const sessionQuery = `{service_name="tendlo-api"} | json | session_id="${s.id}"`;
  const at = (t: number) => mmss(t - s.start);
  const seek = (t: number) => player.current?.seek(t);
  const list = (() => {
    if (!rows) return [];
    const base = tab === 'activity' ? rows.activity : tab === 'network' || tab === 'traces' ? rows.net : tab === 'errors' ? rows.errors : rows.logs;
    return base.filter((r) => (tab !== 'activity' || pill === 'all' || (pill === 'tap' ? r.kind === 'tap' : r.kind !== 'tap')) && (!q || (r.title + ' ' + (r.detail ?? '')).toLowerCase().includes(q.toLowerCase())));
  })();
  const ended = s.start + s.lengthMs;

  return (
    <div className="page">
      <PageHeader
        title={`Session ${s.id.slice(0, 8)}`}
        sub="The replay with what happened in it: activity, network, errors, backend traces and logs."
        time={false}
        right={<a className="btn" href={href(exploreHref('loki', sessionQuery))}>↗ Explore logs</a>}
      />
      <div className="sess-meta">
        <span className="chip">{s.app === 'helper' ? 'Helper app' : 'Admin web'}</span>
        {s.live ? <span className="live">◯ Live · last activity {ago(ended)}</span> : <span>ended {ago(ended)}</span>}
        <A to={s.person.kind === 'anonymous' ? `people/anonymous/${s.id}` : `people/${s.person.kind}/${s.person.id.split(' ')[1]}`}>{s.person.id}</A>
        <span>{dayTime(s.start)} · {mmss(s.lengthMs)}</span>
        <span>release {s.release}</span>
        <span>{s.client}</span>
      </div>

      <div className="sess-grid">
        <div className="panel player-box">
          <div className="player-head">
            <span>{s.app === 'helper' ? '▯' : '▭'}</span>
            {s.replay ? (s.app === 'helper' ? 'screen recording · rrweb/2' : 'page recording · rrweb/2') : 'no recording'}
            <span style={{ marginLeft: 'auto' }} className="muted">{s.replay ? '@ouo11y/kit player' : ''}</span>
          </div>
          <div className="player-wrap">
            {s.replay ? (
              feed ? (
                <RrwebPlayer key={s.id} ref={player} feed={feed} marks={marks} onTime={(_o, epoch) => setNow(epoch)} />
              ) : (
                <div className="building"><div className="muted">Loading the recording…</div></div>
              )
            ) : (
              <div className="building" style={{ height: '100%' }}>
                <div>
                  <h2>No recording for this session</h2>
                  <p>Replays are sampled: this session sent its requests, traces and logs but no screen. Its timeline is on the right.</p>
                  <p><A to="sessions">Sessions with a recording</A></p>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="panel side-panel">
          <div className="tabs">
            {(['activity', 'network', 'errors', 'traces', 'logs'] as Tab[]).map((t) => {
              const n = !rows ? 0 : t === 'activity' ? null : t === 'network' || t === 'traces' ? rows.net.length : t === 'errors' ? rows.errors.length : rows.logs.length;
              return (
                <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
                  {t[0]!.toUpperCase() + t.slice(1)}
                  {n !== null && <span className="n">{n}</span>}
                </button>
              );
            })}
          </div>
          {tab === 'activity' && rows && (
            <div className="pills">
              <button className={pill === 'all' ? 'on' : ''} onClick={() => setPill('all')}>All {rows.activity.length}</button>
              <button className={pill === 'tap' ? 'on' : ''} onClick={() => setPill('tap')}>{s.app === 'helper' ? 'Taps' : 'Clicks'} {rows.activity.filter((r) => r.kind === 'tap').length}</button>
              <button className={pill === 'other' ? 'on' : ''} onClick={() => setPill('other')}>Other {rows.activity.filter((r) => r.kind !== 'tap').length}</button>
            </div>
          )}
          <input className="inp" style={{ marginBottom: 6, height: 23 }} placeholder="⌕ search" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="list">
            {list.map((r, i) => {
              const next = list[i + 1];
              const cur = s.replay && now >= r.time && (!next || now < next.time);
              const past = s.replay && now > 0 && r.time < now && !cur;
              return (
                <div key={i} className={`li ${cur ? 'cur' : ''} ${past ? 'past' : ''}`} onClick={() => s.replay && seek(r.time)}>
                  <span className="ic">{r.kind === 'tap' ? '⌖' : r.kind === 'page' ? '▭' : r.kind === 'error' ? '⚠︎' : r.kind === 'net' ? '⇅' : r.kind === 'log' ? '≡' : 'ⓘ'}</span>
                  <div className="body">
                    {tab === 'traces' ? (
                      <>
                        <div className="ti"><a href={href(exploreHref('tempo', r.trace!, { view: 'trace', name: r.title }))} onClick={(e) => e.stopPropagation()}>{r.title}</a></div>
                        <div className="de mono">trace {r.trace!.slice(0, 16)} · {r.status} · {r.ms} ms</div>
                      </>
                    ) : tab === 'logs' ? (
                      <>
                        <div className={`ti mono ${r.level === 'error' ? 'err' : ''}`} style={{ fontSize: 10.5, color: r.level === 'warn' ? 'var(--orange)' : undefined }}>{r.title}</div>
                        <div className="de mono">{hms(r.time)} · <a href={href(exploreHref('loki', `{service_name="tendlo-api"} | json | trace_id="${r.trace}"`))} onClick={(e) => e.stopPropagation()}>logs of this trace</a></div>
                      </>
                    ) : tab === 'network' ? (
                      <>
                        <div className="ti mono" style={{ fontSize: 10.5 }}>{r.title}</div>
                        <div className="de">
                          <span className={(r.status ?? 0) >= 500 ? 'red' : (r.status ?? 0) >= 400 ? 'orange' : 'green'}>{r.status}</span> · {r.ms} ms ·{' '}
                          <a href={href(exploreHref('tempo', r.trace!, { view: 'trace', name: r.title }))} onClick={(e) => e.stopPropagation()}>trace</a>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className={`ti ${r.kind === 'tap' ? 'tap' : r.kind === 'error' ? 'err' : ''}`}>{r.title}</div>
                        {r.detail && <div className="de">{r.detail}</div>}
                      </>
                    )}
                  </div>
                  <span className="at">{s.replay ? '▷ ' : ''}{at(r.time)}</span>
                </div>
              );
            })}
            {list.length === 0 && <div className="li muted">Nothing here.</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
