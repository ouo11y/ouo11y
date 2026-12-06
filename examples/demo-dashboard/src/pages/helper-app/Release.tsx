import { DAY, HOUR, NOW, day, n0 } from '../../model/core';
import { RELEASES, adoption, crashFreeTrend, errorsOf, releaseById } from '../../model/apps';
import { SESSIONS } from '../../model/sessions';
import { A } from '../../router';
import { Building, PageHeader, Panel } from '../../ui';
import { StatTiles, TimeChart, platformColor } from '../kit-apps';
import { crashTone, releaseHref, sentryRelease } from './HelperApp';
import { ErrorsTable, SessionRows } from './parts';

export function HelperRelease({ id }: { id: string }) {
  const r = releaseById(id);
  if (!r) return <Building title={`Release ${id}`} what="No helper app release has this id in the last 24 hours. The releases are listed on the Helper app page." />;
  const same = RELEASES.filter((x) => x.platform === r.platform);
  const total = same.reduce((n, x) => n + x.sessions, 0);
  const ended = Math.round(r.sessions * 0.97);
  const crashed = Math.round(ended * (1 - r.crashFree / 100));
  const abnormal = Math.round(ended * 0.004);
  const errored = Math.round(ended * 0.021);
  const mine = adoption.find((s) => s.name === `${r.platform} ${r.version}`);
  const others = adoption.filter((s) => s !== mine && s.name.startsWith(r.platform));
  const sessions = SESSIONS.filter((s) => s.release === r.version).slice(0, 20).map((s) => s.id);
  const status = [
    { s: 'Healthy', n: ended - crashed - abnormal - errored },
    { s: 'Errored (handled errors only)', n: errored },
    { s: 'Abnormal (killed, no crash report)', n: abnormal },
    { s: 'Crashed', n: crashed },
  ];
  return (
    <div className="page ka apps">
      <PageHeader title={r.version} sub={`tendlo-helper@${r.version} · ${r.platform} store build · health from the sessions the SDK reported.`} />
      <div className="verline">
        <span className="ver">{r.platform} {r.version}</span>
        <span>in the stores since {day(NOW - r.adopted)}</span>
        {r.errors > 0 ? <A to={sentryRelease(r.version)}>The release in Sentry ↗</A> : <span className="muted">no Sentry event in 24 hours</span>}
      </div>
      <StatTiles
        tiles={[
          { title: 'Sessions', tone: 'info', value: n0(r.sessions), lines: [`${((r.sessions / total) * 100).toFixed(1)} % of ${r.platform} sessions`] },
          { title: 'Crash-free sessions', tone: crashTone(r.crashFree), value: `${r.crashFree.toFixed(2)} %`, lines: [`${n0(ended)} ended · ${n0(crashed)} crashed`] },
          { title: 'Crash-free users', tone: crashTone(r.crashFreeUsers), value: `${r.crashFreeUsers.toFixed(2)} %`, lines: [] },
          { title: 'Errors', tone: r.errors ? 'warn' : 'good', value: n0(r.errors), lines: ['error events carrying this release'] },
          { title: 'Adoption', tone: 'quiet', value: `${Math.round(r.adopted / DAY)} days`, lines: [r.ota ? `OTA ${r.ota}` : 'no OTA bundle on top'] },
        ]}
      />
      <div className="two">
        <Panel title="Adoption" sub={`last 24 hours · sessions started per step, this release against the other ${r.platform} releases`}>
          <TimeChart series={[...(mine ? [{ ...mine, color: 'green' }] : []), ...others.map((o) => ({ ...o, color: 'text' }))]} min={0} height={160} />
        </Panel>
        <Panel title={`Crash-free sessions · ${r.platform}`} sub={`last 24 hours · all ${r.platform} releases together`}>
          <TimeChart series={crashFreeTrend.filter((s) => s.name.startsWith(r.platform)).map((x) => ({ ...x, color: platformColor(x.name) }))} unit="percent" min={97.5} max={100} height={160} />
        </Panel>
      </div>
      <div className="two">
        <Panel title="Session status" sub="ended sessions by status">
          <table className="t">
            <thead>
              <tr>
                <th>Status</th>
                <th className="num">Sessions</th>
                <th className="num">Share</th>
              </tr>
            </thead>
            <tbody>
              {status.map((x) => (
                <tr key={x.s}>
                  <td className={x.s === 'Crashed' && x.n ? 'red' : ''}>{x.s}</td>
                  <td className="num">{n0(x.n)}</td>
                  <td className="num">{((x.n / ended) * 100).toFixed(2)} %</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title="Compared with" sub={`the other ${r.platform} releases in the same range`}>
          <table className="t">
            <thead>
              <tr>
                <th>Release</th>
                <th className="num">Sessions</th>
                <th className="num">Crash-free sessions</th>
                <th className="num">Crash-free users</th>
              </tr>
            </thead>
            <tbody>
              {same.map((x) => (
                <tr key={x.id} style={x.id === r.id ? { background: 'var(--bg-hover)' } : undefined}>
                  <td>{x.id === r.id ? <span className="mono strong">{x.version} · this one</span> : <A to={releaseHref(x)} className="mono">{x.version}</A>}</td>
                  <td className="num">{n0(x.sessions)}</td>
                  <td className="num">{x.crashFree.toFixed(2)} %</td>
                  <td className="num">{x.crashFreeUsers.toFixed(2)} %</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>
      <Panel title="Errors of this release" sub={`error events carrying ${r.version} · last 24 hours`}>
        <ErrorsTable groups={errorsOf('helper-app')} release={r.version} />
      </Panel>
      {sessions.length > 0 && (
        <Panel title="Sessions on this release" sub="newest first · a row opens the session">
          <SessionRows ids={sessions} showRelease={false} />
        </Panel>
      )}
      <Panel title="OTA bundles" sub="which over-the-air bundle ran on top of this store build">
        {r.ota ? (
          <p className="small">
            {r.ota}: {n0(Math.round(r.sessions * 0.94))} sessions · the store bundle: {n0(r.sessions - Math.round(r.sessions * 0.94))} sessions (not yet updated, last seen{' '}
            {day(NOW - 6 * HOUR)}).
          </p>
        ) : (
          <p className="muted small">No OTA bundle was published for this build.</p>
        )}
      </Panel>
    </div>
  );
}
