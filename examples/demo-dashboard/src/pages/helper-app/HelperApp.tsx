import { day, n0, NOW, DAY } from '../../model/core';
import { RELEASES, SCREENS, adoption, crashFreeTrend, errorsOf, health, type Release } from '../../model/apps';
import { SESSIONS } from '../../model/sessions';
import { A, exploreHref } from '../../router';
import { PageHeader, Panel } from '../../ui';
import { Chip, Ext, StatTiles, TimeChart, type TileProps, type TileTone, platformColor } from '../kit-apps';
import { ErrorsTable, SessionRows } from './parts';

export const crashTone = (v: number): TileTone => (v >= 99.8 ? 'good' : v >= 99 ? 'warn' : 'bad');
export const releaseHref = (r: Release) => `helper-app/releases/${r.id}`;
export const sentryRelease = (v: string) => exploreHref('sentry', `project:tendlo-helper release:"tendlo-helper@${v}"`);

function healthTiles(): TileProps[] {
  const plats = (['iOS', 'Android'] as const).map((name) => ({ name, p: health[name] }));
  return [
    ...plats.map(({ name, p }) => ({ title: `Crash-free sessions · ${name}`, tone: crashTone(p.crashFree), value: `${p.crashFree.toFixed(2)} %`, lines: [`${n0(p.ended)} ended · ${n0(p.crashed)} crashed`] })),
    ...plats.map(({ name, p }) => ({ title: `Crash-free users · ${name}`, tone: crashTone(p.crashFreeUsers), value: `${p.crashFreeUsers.toFixed(2)} %`, lines: [`${n0(p.users)} users · ${n0(p.crashedUsers)} with a crash`] })),
    { title: 'App start p75 (cold)', tone: 'info', value: '1.42 s', lines: ['iOS 1.31 s · Android 1.77 s', 'from app-start spans'] },
  ];
}

function ReleasesTable() {
  const total = RELEASES.reduce((n, r) => n + r.sessions, 0);
  return (
    <table className="t">
      <thead>
        <tr>
          <th>Release</th>
          <th>Platform</th>
          <th className="num">Sessions</th>
          <th className="num">Share</th>
          <th className="num">Crash-free sessions</th>
          <th className="num">Crash-free users</th>
          <th className="num">Errors</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {RELEASES.map((r) => (
          <tr key={r.id}>
            <td><A to={releaseHref(r)} className="mono">{r.version}</A></td>
            <td><Chip>{r.platform}</Chip></td>
            <td className="num">{n0(r.sessions)}</td>
            <td className="num">{((r.sessions / total) * 100).toFixed(1)} %</td>
            <td className={`num ${r.crashFree < 99.5 ? 'orange' : ''}`}>{r.crashFree.toFixed(2)} %</td>
            <td className="num">{r.crashFreeUsers.toFixed(2)} %</td>
            <td className="num">{n0(r.errors)}</td>
            <td>{r.errors > 0 && <Ext to={sentryRelease(r.version)} title="The release in Sentry" />}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function HelperApp() {
  const recent = SESSIONS.filter((s) => s.app === 'helper').slice(0, 30).map((s) => s.id);
  return (
    <div className="page ka apps">
      <PageHeader title="Helper app" sub="Is the helper app stable on iOS and Android, which build is out, and which errors hurt helpers most? From the app's Sentry SDK, sent through the ouo collector." />
      <div className="since">ⓘ Session health since {day(NOW - DAY)}, from the release health the SDK reports when a session ends.</div>
      <StatTiles tiles={healthTiles()} />
      <div className="two">
        <Panel title="Crash-free sessions over time" sub="last 24 hours · per platform, over the sessions that ended in each step">
          <TimeChart series={crashFreeTrend.map((x) => ({ ...x, color: platformColor(x.name) }))} unit="percent" min={97.5} max={100} height={170} />
        </Panel>
        <Panel title="Sessions started by release" sub="last 24 hours · adoption: the top 4 releases, the rest summed">
          <TimeChart series={adoption} min={0} height={170} />
        </Panel>
      </div>
      <Panel title="Releases" sub="last 24 hours · sessions started, crash-free over the sessions that ended" end={<A to={exploreHref('sentry', 'project:tendlo-helper')}>Releases in Sentry ↗</A>}>
        <ReleasesTable />
      </Panel>
      <Panel title="Top issues" sub="grouped by type and message · network noise folded · last 24 hours" end={<A to={exploreHref('sentry', 'project:tendlo-helper is:unresolved')}>Issues in Sentry ↗</A>}>
        <ErrorsTable groups={errorsOf('helper-app')} filters />
      </Panel>
      <div className="two">
        <Panel title="Screens" sub="views, load time and errors per screen · from navigation spans">
          <table className="t">
            <thead>
              <tr>
                <th>Screen</th>
                <th className="num">Views</th>
                <th className="num">Load p75</th>
                <th className="num">Errors</th>
              </tr>
            </thead>
            <tbody>
              {SCREENS.map((s) => (
                <tr key={s.name}>
                  <td className="mono">{s.name}</td>
                  <td className="num">{n0(s.views)}</td>
                  <td className={`num ${s.loadP75 > 1000 ? 'orange' : ''}`}>{s.loadP75} ms</td>
                  <td className="num">{s.errors || <span className="muted">0</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title="Recent sessions" sub="last 24 hours" end={<A to="sessions">All helper app sessions</A>}>
          <SessionRows ids={recent} />
        </Panel>
      </div>
      <p className="muted small">S opens the same object in Sentry; here it lands in Explore.</p>
    </div>
  );
}
