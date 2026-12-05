// Sessions: which shoppers had a bad time, and what did they see? One row per web or app
// session, newest first, with the pages it went through; a click opens its replay, timeline
// and traces.
import { PluginPage } from '@grafana/runtime';
import { Icon, RadioButtonGroup, useStyles2 } from '@grafana/ui';

import { type SessionList, get, query, sessionPath } from '../api';
import { ErrorAlert, Loading, Tile, Toolbar, styles } from '../components/common';
import { dateTime, duration } from '../format';
import { appUrl, go, href, msRange, setParams, useLoad, useTimeRange } from '../hooks';
import { APP, WEB, int, percent } from '../shop';
import { type Only, filterSessions, ordered, sessionTiles } from '../sessions';

/** The newest sessions read. */
const LIMIT = 500;

export const SESSIONS_QUESTION =
  'Which shoppers had a bad time, and what did they see? One row per web shop or app session with the pages it went through. Click a row for its replay, timeline and traces.';

const APPS = [
  { label: 'All', value: '' },
  { label: 'Web shop', value: WEB },
  { label: 'Mobile app', value: APP },
];
const ONLY: Array<{ label: string; value: Only }> = [
  { label: 'All', value: '' },
  { label: 'With an error', value: 'errors' },
  { label: 'Ordered', value: 'ordered' },
  { label: 'Left without ordering', value: 'abandoned' },
  { label: 'With a replay', value: 'replay' },
];

export function SessionsPage({ params }: { params: URLSearchParams }) {
  const s = useStyles2(styles);
  const [range, setRange] = useTimeRange(params);
  const service = params.get('service') ?? '';
  const only = (params.get('only') ?? '') as Only;
  const r = msRange(range);
  const listPath = `/sessions${query({ ...r, limit: LIMIT })}`;
  const pathsPath = `/paths${query(r)}`;
  const list = useLoad(listPath, (signal) => get<SessionList>(listPath, signal));
  const paths = useLoad(pathsPath, (signal) => get<{ paths: Record<string, string[]>; truncated: boolean }>(pathsPath, signal));
  const all = list.data?.sessions ?? [];
  const pathOf = paths.data?.paths ?? {};
  const shown = filterSessions(all, pathOf, service, only);
  const t = sessionTiles(all, pathOf, Date.now());

  return (
    <PluginPage subTitle={SESSIONS_QUESTION}>
      <Toolbar range={range} onRange={setRange} />
      <ErrorAlert title="Sessions could not be read" error={list.error} />
      <ErrorAlert title="The sessions' pages could not be read" error={paths.error} />
      {list.data && (
        <div className={s.tiles} data-testid="session-tiles">
          <Tile label="Live now" value={int(t.live)} sub="active in the last 15 min" />
          <Tile label="Web shop sessions" value={int(t.web)} sub={`app ${int(t.app)}`} />
          <Tile
            label="With an error"
            value={t.total ? percent(t.errored / t.total) : '–'}
            sub={`${int(t.errored)} of ${int(t.total)} sessions`}
            tone={t.errored ? 'error' : 'success'}
          />
          <Tile label="Ordered" value={t.web ? percent(t.ordered / t.web) : '–'} sub={`${int(t.ordered)} web sessions reached an order`} />
          <Tile label="With a replay" value={int(t.replay)} sub="click a row to watch it" />
        </div>
      )}
      <div className={s.toolbar}>
        <div className={s.filters}>
          <span className={s.muted}>App</span>
          <RadioButtonGroup size="sm" options={APPS} value={service} onChange={(v) => setParams({ service: v })} />
          <span className={s.muted}>Only</span>
          <RadioButtonGroup size="sm" options={ONLY} value={only} onChange={(v) => setParams({ only: v })} />
        </div>
      </div>
      {list.loading && !list.data ? (
        <Loading what="sessions" />
      ) : (
        <>
          <div className={s.muted} style={{ marginBottom: 8 }}>
            {`${int(shown.length)} of the newest ${int(all.length)} sessions`}
            {list.data?.truncated && ' (the read hit its limit: older sessions in the range are not listed; narrow the time range to see them)'}
          </div>
          <table className={s.table} data-testid="sessions">
            <thead>
              <tr>
                <th>Status</th>
                <th>Session</th>
                <th>Replay</th>
                <th>App</th>
                <th>Started</th>
                <th className="num">Length</th>
                <th>Path</th>
                <th className="num">Errors</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((x) => {
                const url = appUrl(sessionPath(x.project, x.id));
                const p = pathOf[x.id] ?? [];
                const live = Date.now() - x.end < 15 * 60_000;
                return (
                  <tr key={`${x.project}/${x.id}`} className={s.clickable} onClick={() => go(url)}>
                    <td>
                      {x.error_count > 0 ? <span className={s.error}>error</span> : live ? <span className={s.success}>live</span> : <span className={s.muted}>ended</span>}
                      {ordered(p) && <div className={s.success}>ordered</div>}
                    </td>
                    <td className={s.mono}>
                      <a href={href(url)} onClick={(e) => e.preventDefault()}>
                        {x.id.slice(0, 8)}
                      </a>
                      {x.user && <div className={s.muted}>shopper {x.user.slice(0, 8)}</div>}
                    </td>
                    <td>{x.has_replay && <Icon name="play" title="Has a replay" />}</td>
                    <td>{x.service === WEB ? 'Web shop' : x.service === APP ? 'Mobile app' : x.service}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{dateTime(x.start)}</td>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>
                      {duration(x.end - x.start)}
                    </td>
                    <td className={s.muted}>{p.length ? p.join(' → ') : '–'}</td>
                    <td className={`num ${x.error_count > 0 ? s.error : ''}`}>{x.error_count}</td>
                  </tr>
                );
              })}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={8} className={s.muted}>
                    No session matches in this range.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </>
      )}
    </PluginPage>
  );
}
