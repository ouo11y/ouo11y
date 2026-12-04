// Sessions: every session with records in the range, newest first, filtered by project
// (in the read) and service (here, from the services in the list).
import { PluginPage } from '@grafana/runtime';
import { Icon, useStyles2 } from '@grafana/ui';

import { type SessionList, get, query, sessionPath } from '../api';
import { ErrorAlert, FilterSelect, Loading, Toolbar, Truncated, distinct, styles } from '../components/common';
import { dateTime, duration } from '../format';
import { appUrl, go, href, msRange, useLoad, useTimeRange } from '../hooks';

/** The newest sessions read; the service filter applies to these (ListSessions has none). */
const LIMIT = 500;

export function SessionsPage({ params }: { params: URLSearchParams }) {
  const s = useStyles2(styles);
  const [range, setRange] = useTimeRange(params);
  const project = params.get('project') ?? '';
  const service = params.get('service') ?? '';
  const path = `/sessions${query({ ...msRange(range), project, limit: LIMIT })}`;
  const { data, error, loading } = useLoad(path, (signal) => get<SessionList>(path, signal));
  const all = data?.sessions ?? [];
  const shown = service ? all.filter((x) => x.service === service) : all;
  const showUser = all.some((x) => x.user);

  return (
    <PluginPage>
      <Toolbar range={range} onRange={setRange}>
        <FilterSelect label="Project" param="project" value={project} options={distinct(all.map((x) => x.project))} />
        <FilterSelect label="Service" param="service" value={service} options={distinct(all.map((x) => x.service))} />
      </Toolbar>
      <ErrorAlert title="Sessions could not be read" error={error} />
      <Truncated show={data?.truncated} what="the list" />
      {loading && !data ? (
        <Loading what="sessions" />
      ) : (
        <table className={s.table} data-testid="sessions">
          <thead>
            <tr>
              <th>Started</th>
              <th>Session</th>
              <th>Service</th>
              <th>Project</th>
              {showUser && <th>User</th>}
              <th className="num">Duration</th>
              <th className="num">Events</th>
              <th className="num">Errors</th>
              <th>Replay</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((x) => {
              const url = appUrl(sessionPath(x.project, x.id));
              return (
                <tr key={`${x.project}/${x.id}`} className={s.clickable} onClick={() => go(url)}>
                  <td>{dateTime(x.start)}</td>
                  <td className={s.mono}>
                    <a href={href(url)} onClick={(e) => e.preventDefault()}>
                      {x.id.slice(0, 12)}…
                    </a>
                  </td>
                  <td>{x.service}</td>
                  <td>{x.project}</td>
                  {showUser && <td>{x.user ?? ''}</td>}
                  <td className="num">{duration(x.end - x.start)}</td>
                  <td className="num">{x.event_count}</td>
                  <td className={`num ${x.error_count > 0 ? s.error : ''}`}>{x.error_count}</td>
                  <td>{x.has_replay && <Icon name="play" title="Has a replay" />}</td>
                </tr>
              );
            })}
            {shown.length === 0 && (
              <tr>
                <td colSpan={9} className={s.muted}>
                  {service && all.length >= LIMIT ? `No session of ${service} among the newest ${LIMIT}: narrow the time range.` : 'No sessions in this range.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </PluginPage>
  );
}
