import { useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { Badge, Button, Icon, Input, LinkButton, Tab, TabsBar, useStyles2, type IconName } from '@grafana/ui';
import { RrwebFeed, RrwebPlayer, activityMarks, recordedActivity, type RecordedActivity, type RrwebEvent, type SeekHandle } from '@ouo11y/kit';
import { ago, dayTime, hms, mmss } from '../../model/core';
import { rng } from '../../synthetic/core';
import { sessionById, type ReplayName, type Sess } from '../../model/sessions';
import { A, exploreHref, href } from '../../router';
import { fixture } from '../../constants';
import { Building, PageHeader, useClearance } from '../../ui';
import { NeedsLevel } from '../access/clearance';
import { Look, Sect } from '../access/look';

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
const TABS: Tab[] = ['activity', 'network', 'errors', 'traces', 'logs'];
const ICON: Record<Row['kind'], IconName> = { tap: 'circle', page: 'file-alt', other: 'info-circle', error: 'exclamation-triangle', net: 'exchange-alt', log: 'align-left' };
const tone = (status = 0) => (status >= 500 ? 'red' : status >= 400 ? 'orange' : 'green');

// The replay page, as the real app draws it: the player at the left (1.62 parts), the session's
// timeline at the right (1 part) in Grafana's tabs; every row seeks the player.
const getStyles = (theme: GrafanaTheme2) => {
  const c = theme.colors;
  const small = { fontSize: theme.typography.bodySmall.fontSize, lineHeight: theme.typography.bodySmall.lineHeight } as const;
  const mono = { fontFamily: theme.typography.fontFamilyMonospace, ...small } as const;
  const blueWeak = 'rgba(61, 113, 217, 0.15)';
  return {
    meta: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1), flexWrap: 'wrap', ...small, color: c.text.secondary }),
    app: css({ fontWeight: theme.typography.fontWeightMedium, background: blueWeak, color: c.text.link, borderRadius: theme.shape.radius.pill, padding: '1px 8px' }),
    grid: css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1.62fr) minmax(320px, 1fr)', gap: theme.spacing(1.5), height: 'calc(100vh - 210px)', minHeight: 560, [theme.breakpoints.down('lg')]: { gridTemplateColumns: '1fr', height: 'auto' } }),
    left: css({ '&&': { padding: theme.spacing(1), display: 'flex', flexDirection: 'column', gap: theme.spacing(1), minHeight: 0 } }),
    head: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1), background: c.background.secondary, border: `1px solid ${c.border.weak}`, borderRadius: theme.shape.radius.default, padding: theme.spacing(0.5, 0.5, 0.5, 1.5) }),
    headText: css({ ...mono, color: c.text.secondary }),
    player: css({
      flex: 1,
      minHeight: 0,
      background: c.background.canvas,
      borderRadius: theme.shape.radius.default,
      '--ouo-player-min-height': '300px',
      '--ouo-player-accent': c.text.link,
      '--ouo-player-bg': c.background.canvas,
      '--ouo-player-bar-bg': c.background.primary,
      '--ouo-player-border': c.border.weak,
      '--ouo-player-text': c.text.primary,
      '--ouo-player-muted': c.text.secondary,
      '--ouo-player-error': c.error.text,
      '--ouo-player-success': c.success.text,
    } as Record<string, string | number>),
    empty: css({ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: theme.spacing(1), color: c.text.secondary, textAlign: 'center', padding: theme.spacing(3) }),
    right: css({ '&&': { padding: theme.spacing(0.5, 1.5, 1.5), display: 'flex', flexDirection: 'column', gap: theme.spacing(1), minHeight: 0 } }),
    hint: css({ ...small, color: c.text.secondary, display: 'flex', gap: theme.spacing(1), alignItems: 'center', flexWrap: 'wrap' }),
    pills: css({ display: 'flex', gap: theme.spacing(0.5), alignItems: 'center', flexWrap: 'wrap' }),
    pill: css({ ...small, background: 'none', color: c.text.primary, border: `1px solid ${c.border.medium}`, borderRadius: theme.shape.radius.pill, padding: '2px 10px', cursor: 'pointer' }),
    pillOn: css({ background: blueWeak, borderColor: c.text.link }),
    list: css({ flex: 1, minHeight: 0, overflow: 'auto', border: `1px solid ${c.border.weak}`, borderRadius: theme.shape.radius.default }),
    row: css({ display: 'grid', gridTemplateColumns: '16px minmax(0, 1fr) auto', gap: theme.spacing(1), padding: theme.spacing(1), borderBottom: `1px solid ${c.border.weak}`, cursor: 'pointer', alignItems: 'start', '&:hover': { background: c.action.hover } }),
    cur: css({ background: blueWeak, '&:hover': { background: blueWeak } }),
    past: css({ opacity: 0.6 }),
    ic: css({ color: c.text.secondary, marginTop: 2 }),
    title: css({ fontWeight: theme.typography.fontWeightMedium, overflow: 'hidden', textOverflow: 'ellipsis' }),
    detail: css({ ...small, color: c.text.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
    at: css({ ...mono, color: c.text.secondary, whiteSpace: 'nowrap' }),
    netHead: css({ display: 'grid', gridTemplateColumns: '52px 44px minmax(0, 1fr) 64px 64px', gap: theme.spacing(1), padding: theme.spacing(0.75, 1), ...small, fontWeight: theme.typography.fontWeightMedium, color: c.text.secondary, textTransform: 'uppercase', borderBottom: `1px solid ${c.border.weak}`, position: 'sticky', top: 0, background: c.background.primary }),
    netRow: css({ display: 'grid', gridTemplateColumns: '52px 44px minmax(0, 1fr) 64px 64px', gap: theme.spacing(1), padding: theme.spacing(0.75, 1), borderBottom: `1px solid ${c.border.weak}`, cursor: 'pointer', alignItems: 'center', '&:hover': { background: c.action.hover } }),
    path: css({ ...small, color: c.text.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
    mono: css(mono),
    table: css({ width: '100%', borderCollapse: 'collapse', 'th, td': { padding: theme.spacing(0.75, 1), borderBottom: `1px solid ${c.border.weak}`, textAlign: 'left', whiteSpace: 'nowrap' }, th: { ...small, fontWeight: theme.typography.fontWeightMedium, color: c.text.secondary, textTransform: 'uppercase', position: 'sticky', top: 0, background: c.background.primary }, 'tr:hover td': { background: c.action.hover }, 'td.ellip': { maxWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }),
    level: css({ ...small, background: c.background.secondary, borderRadius: theme.shape.radius.pill, padding: '1px 8px' }),
    logRow: css({ display: 'grid', gridTemplateColumns: '44px 52px minmax(0, 1fr)', gap: theme.spacing(1), padding: theme.spacing(0.75, 1), borderBottom: `1px solid ${c.border.weak}`, cursor: 'pointer', alignItems: 'baseline', '&:hover': { background: c.action.hover } }),
    none: css({ color: c.text.secondary, padding: theme.spacing(2) }),
    red: css({ color: c.error.text }),
    orange: css({ color: c.warning.text }),
    green: css({ color: c.success.text }),
  };
};

export function Session({ id }: { id: string }) {
  const s = sessionById(id);
  const level = useClearance();
  const st = useStyles2(getStyles);
  const player = useRef<SeekHandle>(null);
  const [feed, setFeed] = useState<RrwebFeed | null>(null);
  const [act, setAct] = useState<RecordedActivity | null>(null);
  const [now, setNow] = useState(0);
  const [tab, setTab] = useState<Tab>('activity');
  const [netPill, setNetPill] = useState<'all' | 'bad'>('all');
  const [logPill, setLogPill] = useState<'all' | 'error' | 'warn' | 'info' | 'debug'>('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(true);
  const [loaded, setLoaded] = useState(() => Date.now());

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
  if (level < 2)
    return (
      <Look>
        <PageHeader title={`Session ${s.id.slice(0, 8)}`} time={false} />
        <NeedsLevel level={2}>A session's replay, requests and logs are telemetry rows.</NeedsLevel>
      </Look>
    );

  const sessionQuery = `{service_name="tendlo-api"} | json | session_id="${s.id}"`;
  const at = (t: number) => mmss(t - s.start);
  const seek = (t: number) => s.replay && player.current?.seek(t);
  const match = (r: Row) => !q || (r.title + ' ' + (r.detail ?? '')).toLowerCase().includes(q.toLowerCase());
  const ended = s.start + s.lengthMs;
  const person = s.person.kind === 'anonymous' ? (s.replay ? `people/anonymous/${s.id}` : undefined) : `people/${s.person.kind}/${s.person.id.split(' ')[1]}`;
  const traceHref = (r: Row) => href(exploreHref('tempo', r.trace!, { view: 'trace', name: r.title }));
  const curOf = (list: Row[], i: number) => {
    const r = list[i]!;
    const next = list[i + 1];
    const cur = !!s.replay && now >= r.time && (!next || now < next.time);
    return cur ? st.cur : s.replay && now > 0 && r.time < now ? st.past : '';
  };
  const count = (t: Tab) => (!rows || t === 'activity' ? undefined : t === 'network' || t === 'traces' ? rows.net.length : t === 'errors' ? rows.errors.length : rows.logs.length);
  const net = (rows?.net ?? []).filter((r) => match(r) && (netPill === 'all' || (r.status ?? 0) >= 400));
  const logs = (rows?.logs ?? []).filter((r) => match(r) && (logPill === 'all' || r.level === logPill));
  const pill = (on: boolean) => `${st.pill} ${on ? st.pillOn : ''}`;

  return (
    <Look>
      <PageHeader
        title={`Session ${s.id.slice(0, 8)}`}
        sub="The replay with what happened in it: activity, network, errors, backend traces and logs."
        time={false}
        right={
          <span style={{ display: 'inline-flex', gap: 8 }}>
            <Button size="sm" variant="secondary" icon="sync" onClick={() => setLoaded(Date.now())} title={`loaded ${dayTime(loaded)}`}>Refresh</Button>
            <LinkButton size="sm" variant="secondary" fill="outline" icon="external-link-alt" href={href(exploreHref('loki', sessionQuery))}>Logs in Explore</LinkButton>
            <LinkButton size="sm" variant="secondary" fill="outline" icon="external-link-alt" href={href(exploreHref('sentry', `project:${s.app === 'helper' ? 'tendlo-helper' : 'tendlo-admin'} replay:${s.id}`))}>Sentry</LinkButton>
          </span>
        }
      />
      <div className={st.meta}>
        <span className={st.app}>{s.app === 'helper' ? 'Helper app' : 'Admin web'}</span>
        {s.live ? <Badge color="green" text={`Live · last activity ${ago(ended)}`} /> : <span>ended {ago(ended)}</span>}
        {person ? <A to={person}>{s.person.id}</A> : <span>{s.person.id}</span>}
        <span>{dayTime(s.start)} · {mmss(s.lengthMs)}</span>
        <span>release {s.release}</span>
        <span>{s.client}</span>
      </div>

      <div className={st.grid}>
        <Sect className={st.left}>
          <div className={st.head}>
            <Icon name={s.app === 'helper' ? 'mobile-android' : 'monitor'} />
            <span className={st.headText}>{s.replay ? (s.app === 'helper' ? 'screen video · rrweb/2' : 'page recording · rrweb/2') : 'no recording'}</span>
            <span style={{ flex: 1 }} />
            <Button size="sm" variant="secondary" fill="text" icon={open ? 'angle-up' : 'angle-down'} onClick={() => setOpen(!open)} aria-label={open ? 'Hide the player' : 'Show the player'} />
          </div>
          {open && (
            <div className={st.player}>
              {s.replay ? (
                feed ? (
                  <RrwebPlayer key={s.id} ref={player} feed={feed} marks={marks} onTime={(_o, epoch) => setNow(epoch)} />
                ) : (
                  <div className={st.empty}>Loading the recording…</div>
                )
              ) : (
                <div className={st.empty}>
                  <h4 style={{ margin: 0 }}>No recording for this session</h4>
                  <span>Replays are sampled: this session sent its requests, traces and logs but no screen. Its timeline is on the right.</span>
                  <A to="sessions">Sessions with a recording</A>
                </div>
              )}
            </div>
          )}
        </Sect>

        <Sect className={st.right}>
          <TabsBar>
            {TABS.map((t) => (
              <Tab key={t} label={t[0]!.toUpperCase() + t.slice(1)} active={tab === t} onChangeTab={() => setTab(t)} counter={count(t)} />
            ))}
          </TabsBar>
          <Input prefix={<Icon name="search" />} placeholder="Search" value={q} onChange={(e) => setQ(e.currentTarget.value)} />

          {tab === 'activity' && (
            <div className={st.list}>
              {(rows?.activity ?? []).filter(match).map((r, i, list) => (
                <div key={i} className={`${st.row} ${curOf(list, i)}`} onClick={() => seek(r.time)}>
                  <Icon name={ICON[r.kind]} size="sm" className={st.ic} />
                  <div style={{ minWidth: 0 }}>
                    <div className={`${st.title} ${r.kind === 'error' ? st.red : ''}`}>{r.title}</div>
                    {r.detail && <div className={st.detail}>{r.detail}</div>}
                  </div>
                  <span className={st.at}>{s.replay ? '▷ ' : ''}{at(r.time)}</span>
                </div>
              ))}
            </div>
          )}

          {tab === 'network' && (
            <>
              <div className={st.pills}>
                <button className={pill(netPill === 'all')} onClick={() => setNetPill('all')}>All {rows?.net.length ?? 0}</button>
                <button className={pill(netPill === 'bad')} onClick={() => setNetPill('bad')}>4xx / 5xx {rows?.net.filter((r) => (r.status ?? 0) >= 400).length ?? 0}</button>
                <span className={st.hint}>requests the {s.app === 'helper' ? 'phone' : 'browser'} made; a row seeks the player</span>
              </div>
              <div className={st.list}>
                <div className={st.netHead}><span>Method</span><span>Status</span><span>Path</span><span>Duration</span><span>At</span></div>
                {net.map((r, i) => (
                  <div key={i} className={`${st.netRow} ${curOf(net, i)}`} onClick={() => seek(r.time)}>
                    <span className={st.mono}>{r.method}</span>
                    <span className={`${st.mono} ${st[tone(r.status)]}`}>{r.status}</span>
                    <span className={st.path} title={r.title}>{r.title.slice(r.title.indexOf(' ') + 1)}</span>
                    <span className={st.mono}>{r.ms} ms</span>
                    <a className={st.mono} onClick={(e) => { e.preventDefault(); seek(r.time); }} href="#"><Icon name="play" size="xs" /> {at(r.time)}</a>
                  </div>
                ))}
                {net.length === 0 && <div className={st.none}>No request matches.</div>}
              </div>
            </>
          )}

          {tab === 'errors' && (
            <div className={st.list}>
              {(rows?.errors ?? []).filter(match).map((r, i, list) => (
                <div key={i} className={`${st.row} ${curOf(list, i)}`} onClick={() => seek(r.time)}>
                  <Icon name="exclamation-triangle" size="sm" className={`${st.ic} ${r.level === 'warning' ? st.orange : st.red}`} />
                  <div style={{ minWidth: 0 }}>
                    <div className={st.title}>{r.title}</div>
                    {r.detail && <div className={st.detail}>{r.detail}</div>}
                  </div>
                  <span className={st.at}>{s.replay ? '▷ ' : ''}{at(r.time)}</span>
                </div>
              ))}
              {rows?.errors.filter(match).length === 0 && <div className={st.none}>No error in this session.</div>}
            </div>
          )}

          {tab === 'traces' && (
            <>
              <div className={st.hint}>
                Backend traces (Tempo), failed first.
                <a href={href(exploreHref('tempo', `{ resource.service.name = "tendlo-api" && span.session.id = "${s.id}" }`))} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>Open in Explore <Icon name="external-link-alt" size="sm" /></a>
              </div>
              <div className={st.list}>
                <table className={st.table}>
                  <thead>
                    <tr><th>At</th><th>Trace</th><th>Endpoint</th><th>Duration</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {[...net].sort((a, b) => (b.status ?? 0) - (a.status ?? 0) || a.time - b.time).map((r, i) => (
                      <tr key={i}>
                        <td className={st.mono}><a href="#" onClick={(e) => { e.preventDefault(); seek(r.time); }}>{at(r.time)}</a></td>
                        <td className={st.mono}><a href={traceHref(r)} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>{r.trace!.slice(0, 8)} <Icon name="external-link-alt" size="xs" /></a></td>
                        <td className={`${st.path} ellip`} title={r.title} style={{ width: '50%' }}>{r.title.split('?')[0]}</td>
                        <td className={st.mono}>{r.ms} ms</td>
                        <td className={`${st.mono} ${st[tone(r.status)]}`}>{r.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {tab === 'logs' && (
            <>
              <div className={st.hint}>
                Backend logs (Loki) with this session's id.
                <a href={href(exploreHref('loki', sessionQuery))} style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>Open in Explore <Icon name="external-link-alt" size="sm" /></a>
              </div>
              <div className={st.pills}>
                {(['all', 'error', 'warn', 'info', 'debug'] as const).map((l) => (
                  <button key={l} className={pill(logPill === l)} onClick={() => setLogPill(l)}>
                    {l} {(rows?.logs ?? []).filter((r) => l === 'all' || r.level === l).length}
                  </button>
                ))}
              </div>
              <div className={st.list}>
                {logs.map((r, i) => (
                  <div key={i} className={`${st.logRow} ${curOf(logs, i)}`} onClick={() => seek(r.time)}>
                    <span className={st.at}>{at(r.time)}</span>
                    <span><span className={`${st.level} ${r.level === 'error' ? st.red : r.level === 'warn' ? st.orange : ''}`}>{r.level}</span></span>
                    <span style={{ minWidth: 0 }}>
                      <span className={st.detail}>tendlo-api · {hms(r.time)} · </span>
                      <span className={st.mono}>{r.title}</span>{' '}
                      <a className={st.detail} href={href(exploreHref('loki', `{service_name="tendlo-api"} | json | trace_id="${r.trace}"`))} onClick={(e) => e.stopPropagation()}>trace logs</a>
                    </span>
                  </div>
                ))}
                {logs.length === 0 && <div className={st.none}>No log line matches.</div>}
              </div>
            </>
          )}
        </Sect>
      </div>
    </Look>
  );
}
