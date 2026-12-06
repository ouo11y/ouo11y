import { dayHm, n0 } from '../../model/core';
import { BUILDS, buildById, errorsOf } from '../../model/apps';
import { A } from '../../router';
import { Badge, Building, PageHeader, Panel } from '../../ui';
import { StatTiles } from '../kit-apps';
import { ErrorsTable } from '../helper-app/parts';

const STATUS = { current: { text: 'serving now', tone: 'green' }, previous: { text: 'replaced', tone: 'grey' }, old: { text: 'replaced', tone: 'grey' } } as const;

export function AdminReleases() {
  return (
    <div className="page ka apps">
      <PageHeader title="Releases" sub="Which Admin web build ran when, and with which errors? Builds as the bundle names them (main.<hash>.js), first and last seen in the browser SDK's events." />
      <Panel title="Builds" sub="last 30 days · newest last seen first · when events carried it, not the deploy time">
        <table className="t">
          <thead>
            <tr>
              <th>Build</th>
              <th>First seen (Berlin)</th>
              <th>Last seen</th>
              <th className="num">Error events</th>
              <th className="num">Error groups</th>
              <th>Served from</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {BUILDS.map((b) => (
              <tr key={b.hash}>
                <td><A to={`admin-web/releases/${b.hash}`} className="mono">main.{b.hash}.js</A></td>
                <td className="mono">{dayHm(b.first)}</td>
                <td className="mono">{dayHm(b.last)}</td>
                <td className="num">{n0(b.events)}</td>
                <td className="num">{n0(b.groups)}</td>
                <td>admin.tendlo.example</td>
                <td><Badge tone={STATUS[b.status].tone}>{STATUS[b.status].text}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}

export function AdminRelease({ build }: { build: string }) {
  const b = buildById(build);
  if (!b) return <Building title={`Build ${build}`} what="No Admin web build has this hash in the last 30 days. The builds are listed on Releases." />;
  return (
    <div className="page ka apps">
      <PageHeader title={`main.${b.hash}.js`} sub="One Admin web build: when its events arrived and which errors it had." />
      <StatTiles
        tiles={[
          { title: 'Error events', tone: b.events ? 'warn' : 'good', value: n0(b.events), lines: [`${n0(b.groups)} groups`] },
          { title: 'First seen', tone: 'quiet', value: dayHm(b.first), lines: ['in the last 30 days'] },
          { title: 'Last seen', tone: 'quiet', value: dayHm(b.last), lines: [STATUS[b.status].text] },
        ]}
      />
      <Panel title="Errors of this build" sub="last 24 hours">
        <ErrorsTable groups={errorsOf('admin-web')} release={b.hash} />
      </Panel>
    </div>
  );
}
