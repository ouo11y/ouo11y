// One session: its summary, the replay (kit's ReplayPlayer) beside its event timeline,
// which seeks the replay on a click and follows it while it plays, the selected event's
// attributes, its traces with links to Explore, and its web and mobile vitals.
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { PluginPage } from '@grafana/runtime';
import { Alert, Icon, LinkButton, RadioButtonGroup, useStyles2, useTheme2 } from '@grafana/ui';
import { ReplayPlayer, type SeekHandle } from '@ouo11y/kit';
import { useCallback, useMemo, useRef, useState } from 'react';

import { useSettings } from '../App';
import { type SessionDetail, type SessionEvent, chunkFetcher, get, getManifest, query, sessionPath } from '../api';
import { ErrorAlert, Loading, Tile, styles } from '../components/common';
import { currentEvent, dateTime, duration, isError, marksOf, offset, summary, traceExploreUrl } from '../format';
import { appUrl, href, msRange, useLoad, useTimeRange } from '../hooks';
import { APP, WEB } from '../shop';

export function SessionPage({ project, id, params }: { project: string; id: string; params: URLSearchParams }) {
  const s = useStyles2(styles);
  const [range] = useTimeRange(params);
  const path = `/${sessionPath(project, id)}${query(msRange(range))}`;
  const { data, error, loading } = useLoad(path, (signal) => get<SessionDetail>(path, signal));

  if (loading && !data) {
    return (
      <PluginPage>
        <Loading what="the session" />
      </PluginPage>
    );
  }
  if (!data) {
    return (
      <PluginPage>
        <ErrorAlert
          title="Session could not be read"
          error={error === 'not found' ? 'No record of this session in the time range: widen the range on the Sessions page.' : error}
        />
        <LinkButton variant="secondary" icon="arrow-left" href={href(appUrl('sessions'))}>
          Sessions
        </LinkButton>
      </PluginPage>
    );
  }
  const x = data.session;
  const errors = data.events.filter(isError).length;
  const app = x.service === WEB ? 'Web shop' : x.service === APP ? 'Mobile app' : x.service;
  return (
    <PluginPage
      pageNav={{ text: `${app} session ${x.id.slice(0, 8)}`, subTitle: 'What did this shopper do and see? The replay beside the timeline: click an event to jump to it.' }}
    >
      <div className={s.tiles}>
        <Tile label="App" value={app} sub={<span className={s.mono} title={x.id}>{`session ${x.id.slice(0, 16)}…`}</span>} />
        <Tile label="Started" value={dateTime(x.start)} sub={`lasted ${duration(x.end - x.start)}`} />
        <Tile label="Events" value={x.event_count} sub={data.truncated ? 'first 5000 shown' : undefined} />
        <Tile label="Errors" value={errors} tone={errors > 0 ? 'error' : 'success'} sub={errors > 0 ? 'marked red on the timeline' : 'the shopper saw none'} />
        {x.user && <Tile label="Shopper" value={<span className={s.mono}>{x.user.slice(0, 8)}</span>} sub={x.user} />}
      </div>
      <ReplayAndTimeline data={data} />
      <Traces data={data} />
      <Vitals data={data} />
    </PluginPage>
  );
}

function ReplayAndTimeline({ data }: { data: SessionDetail }) {
  const s = useStyles2(styles);
  const l = useStyles2(layout);
  const theme = useTheme2();
  const { session, events, replays } = data;
  const player = useRef<SeekHandle>(null);
  const [replayId, setReplayId] = useState(replays[0]?.replay_id);
  const [selected, setSelected] = useState<number>(-1);
  const [playing, setPlaying] = useState<number>(-1);
  const marks = useMemo(() => marksOf(events), [events]);
  const manifest = useLoad(replayId, (signal) => getManifest(session.project, session.id, replayId!, signal));
  const fetchChunk = useMemo(
    () => (replayId ? chunkFetcher(session.project, session.id, replayId) : undefined),
    [session.project, session.id, replayId]
  );
  const onTime = useCallback((_: number, epochMs: number) => setPlaying(currentEvent(events, epochMs)), [events]);

  const pick = (i: number) => {
    setSelected(i);
    player.current?.seek(events[i].time);
  };

  // The player's colours from Grafana's theme (kit README, Theming).
  const playerTheme = css({
    height: 560,
    '--ouo-player-accent': theme.colors.primary.main,
    '--ouo-player-bg': theme.colors.background.canvas,
    '--ouo-player-bar-bg': theme.colors.background.secondary,
    '--ouo-player-border': theme.colors.border.weak,
    '--ouo-player-text': theme.colors.text.primary,
    '--ouo-player-muted': theme.colors.text.secondary,
    '--ouo-player-error': theme.colors.error.main,
    '--ouo-player-success': theme.colors.success.main,
  } as Record<string, string | number>);

  const sel = selected >= 0 ? events[selected] : undefined;
  return (
    <div className={s.section}>
      <div className={l.split}>
        <div className={l.replay}>
          {replays.length > 1 && (
            <RadioButtonGroup
              size="sm"
              value={replayId}
              onChange={setReplayId}
              options={replays.map((r, i) => ({ label: `Replay ${i + 1} (${r.formats.join(', ')})`, value: r.replay_id }))}
            />
          )}
          {data.replays_error && <Alert severity="warning" title={`Replays: ${data.replays_error}`} />}
          {!replayId && !data.replays_error && (
            <div className={l.noReplay}>
              <Icon name="play" size="xl" />
              <div>No replay for this session.</div>
            </div>
          )}
          {replayId && manifest.error && <ErrorAlert title="Replay could not be read" error={manifest.error} />}
          {replayId && manifest.loading && !manifest.data && <Loading what="the replay" />}
          {replayId && manifest.data && fetchChunk && (
            <div className={playerTheme} data-testid="replay">
              <ReplayPlayer key={replayId} ref={player} manifest={manifest.data} fetchChunk={fetchChunk} marks={marks} onTime={onTime} />
            </div>
          )}
        </div>
        <div className={l.timeline} data-testid="timeline">
          <table className={s.table}>
            <tbody>
              {events.map((e, i) => (
                <tr
                  key={i}
                  className={`${s.clickable} ${i === selected ? s.selected : ''} ${i === playing ? l.playing : ''}`}
                  onClick={() => pick(i)}
                  title={replayId ? 'Show in the replay' : undefined}
                >
                  <td className={`${s.mono} ${s.muted}`}>{offset(e.time - session.start)}</td>
                  <td className={isError(e) ? s.error : undefined}>
                    <strong>{e.name}</strong> <span className={s.muted}>{summary(e)}</span>
                  </td>
                  <td>{e.trace_id && <TraceLink traceId={e.trace_id} at={e.time} icon />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {sel && <EventDetail event={sel} />}
    </div>
  );
}

function EventDetail({ event }: { event: SessionEvent }) {
  const s = useStyles2(styles);
  const attrs = Object.entries(event.attributes ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div className={s.section} data-testid="event-detail">
      <h4>
        {event.name} <span className={s.muted}>at {dateTime(event.time)}</span>
      </h4>
      <table className={s.table}>
        <tbody>
          {event.severity && <Row k="severity" v={event.severity} />}
          {event.trace_id && <Row k="trace_id" v={event.trace_id} />}
          {event.span_id && <Row k="span_id" v={event.span_id} />}
          {event.view_id && <Row k="view_id" v={event.view_id} />}
          {attrs.map(([k, v]) => (
            <Row key={k} k={k} v={v} />
          ))}
          {event.body && <Row k="body" v={event.body} />}
        </tbody>
      </table>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  const s = useStyles2(styles);
  return (
    <tr>
      <th className={s.mono}>{k}</th>
      <td className={s.mono} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
        {v}
      </td>
    </tr>
  );
}

function TraceLink({ traceId, at, until, icon }: { traceId: string; at: number; until?: number; icon?: boolean }) {
  const uid = useSettings().tempoDatasourceUid || 'tempo';
  const url = href(traceExploreUrl(uid, traceId, at - 60_000, (until ?? at) + 60_000));
  return (
    <a href={url} target="_blank" rel="noreferrer" title="Open the trace in Explore" onClick={(e) => e.stopPropagation()}>
      {icon ? <Icon name="gf-traces" /> : <span>{traceId}</span>}
    </a>
  );
}

function Traces({ data }: { data: SessionDetail }) {
  const s = useStyles2(styles);
  return (
    <div className={s.section} data-testid="traces">
      <h3>Traces</h3>
      {data.traces_error && <Alert severity="warning" title={`Traces: ${data.traces_error}`} />}
      {data.traces.length === 0 && !data.traces_error ? (
        <p className={s.muted}>No trace carries this session's id.</p>
      ) : (
        <table className={s.table}>
          <thead>
            <tr>
              <th>Started</th>
              <th>Root</th>
              <th>Service</th>
              <th className="num">Duration</th>
              <th className="num">Spans</th>
              <th>Trace</th>
            </tr>
          </thead>
          <tbody>
            {data.traces.map((t) => {
              const start = Date.parse(t.start);
              return (
                <tr key={t.trace_id}>
                  <td>{dateTime(start)}</td>
                  <td className={t.has_error ? s.error : undefined}>
                    {t.has_error && <Icon name="exclamation-triangle" />} {t.root_name}
                    {t.root_url_path && <span className={s.muted}> {t.root_url_path}</span>}
                  </td>
                  <td>{t.root_service}</td>
                  <td className="num">{duration(t.duration_ms)}</td>
                  <td className="num">{t.span_count}</td>
                  <td className={s.mono}>
                    <TraceLink traceId={t.trace_id} at={start} until={start + t.duration_ms} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Vitals({ data }: { data: SessionDetail }) {
  const s = useStyles2(styles);
  const web = data.events.filter((e) => e.name === 'browser.web_vital');
  const mobile = data.vitals;
  const sum = mobile?.summary;
  const hasMobile = !!mobile && mobile.vitals.length > 0;
  if (web.length === 0 && !hasMobile && !data.vitals_error) {
    return null;
  }
  return (
    <div className={s.section} data-testid="session-vitals">
      <h3>Vitals</h3>
      {data.vitals_error && <Alert severity="warning" title={`Mobile vitals: ${data.vitals_error}`} />}
      {web.length > 0 && (
        <div className={s.tiles}>
          {web.map((e, i) => {
            const a = e.attributes ?? {};
            const name = (a.browser_web_vital_name ?? '').toUpperCase();
            const v = Number(a.browser_web_vital_value);
            const tone = a.browser_web_vital_rating === 'good' ? 'success' : a.browser_web_vital_rating === 'poor' ? 'error' : 'warning';
            return <Tile key={i} label={name} value={name === 'CLS' ? v.toFixed(3) : duration(v)} sub={a.browser_web_vital_rating} tone={tone} />;
          })}
        </div>
      )}
      {hasMobile && sum && (
        <div className={s.tiles}>
          {sum.app_start && <Tile label={`App start (${sum.app_start.type})`} value={duration(sum.app_start.duration_ms)} sub={sum.app_start.rating} />}
          {sum.ttid_ms && <Tile label="TTID p50" value={duration(sum.ttid_ms.p50)} sub={`max ${duration(sum.ttid_ms.max)}, ${sum.screens ?? 0} screens`} />}
          {sum.frames && (
            <Tile label="Slow frames" value={`${(sum.frames.slow_ratio * 100).toFixed(1)}%`} sub={`${sum.frames.slow} slow, ${sum.frames.frozen} frozen of ${sum.frames.total}`} />
          )}
          {sum.stalls && <Tile label="Stalls" value={sum.stalls.count} sub={`${duration(sum.stalls.total_ms)}, longest ${duration(sum.stalls.longest_ms)}`} />}
        </div>
      )}
    </div>
  );
}

const layout = (theme: GrafanaTheme2) => ({
  split: css({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 3fr) minmax(320px, 2fr)',
    gap: theme.spacing(2),
    [theme.breakpoints.down('lg')]: { gridTemplateColumns: '1fr' },
  }),
  replay: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1), minWidth: 0 }),
  timeline: css({ maxHeight: 600, overflowY: 'auto', border: `1px solid ${theme.colors.border.weak}`, borderRadius: theme.shape.radius.default }),
  playing: css({ boxShadow: `inset 3px 0 0 ${theme.colors.primary.main}` }),
  noReplay: css({
    height: 200,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing(1),
    color: theme.colors.text.secondary,
    border: `1px dashed ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
  }),
});
