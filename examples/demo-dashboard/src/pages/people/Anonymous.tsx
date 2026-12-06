import { useState } from 'react';
import { RadioButtonGroup } from '@grafana/ui';
import { hms, mmss, n0 } from '../../model/core';
import { anonymousById, summary } from '../../model/people';
import { A, exploreHref, go, href } from '../../router';
import { Building, PageHeader, useClearance } from '../../ui';
import { LockChip, NeedsLevel, Tile, Tiles } from '../access/clearance';
import { Ext, Look, Sect } from '../access/look';

// A phone that used the Helper app without a valid login. It has no user id in the backend; the
// app keys it by the replay id the phone sends with every request.

export function Anonymous({ replay }: { replay: string }) {
  const level = useClearance();
  const a = anonymousById(replay);
  const [show, setShow] = useState<'' | 'request' | 'app' | 'bad'>('');
  if (!a) return <Building title={`anonymous ${replay.slice(0, 8)}`} what="No phone without a login has this replay id in the demo's data. The Sessions page lists the anonymous ones." />;
  const s = a.session;
  const signedIn = s && s.person.kind !== 'anonymous';
  const rows = a.steps.filter((x) => !show || (show === 'bad' ? x.bad : x.side === show));
  return (
    <Look>
      <PageHeader title={`anonymous ${replay.slice(0, 8)}`} time={false} sub="A phone that used the app without a valid login. It has no user id in the backend; the app keys it by the replay id the phone sends with every request." />
      {level < 2 ? (
        <NeedsLevel level={2}>One phone's session is a row. Your clearance shows the counts on the People page only.</NeedsLevel>
      ) : (
        <>
          {signedIn && (
            <div className="needs">
              <b>Not anonymous</b> A request of this session carried a user id:{' '}
              {s.person.kind === 'helper' ? <A to={`people/helper/${s.person.id.split(' ')[1]}`}>{s.person.id}</A> : level >= 3 ? <A to={`people/staff/${s.person.id.split(' ')[1]}`}>{s.person.id}</A> : 'a staff id (c3)'}.
            </div>
          )}
          <Tiles>
            <Tile label="Failed logins" value={a.failedLogins} tone={a.failedLogins ? 'red' : 'grey'}>of {a.logins} login attempt{a.logins === 1 ? '' : 's'} · POST /v2/auth/helper/session → 401</Tile>
            <Tile label="Session length" value={mmss(a.end - a.start)} tone="blue">{a.steps.filter((x) => x.side === 'request').length} requests · {a.steps.filter((x) => x.side === 'app').length} app events</Tile>
            <Tile label="Device" value={a.os}>{level >= 3 ? a.device : <LockChip level={3} what="device model" />}<br />app {a.release}</Tile>
            <Tile label="App side" value={a.crashed ? 'crashed' : 'recorded'} tone={a.crashed ? 'red' : 'grey'}>{a.crashed ? '1 fatal error' : '0 error events'}</Tile>
          </Tiles>

          <Sect
            title="What happened"
            sub="the app's events and the backend's requests of this session, in time order (Berlin) · click a request for its trace"
            end={
              <>
                {s ? <A to={`sessions/replay/${replay}`}>Session page (replay, timeline)</A> : <span>no session page</span>} ·{' '}
                <Ext href={href(exploreHref('sentry', `replay_id:${replay}`))}>Sentry</Ext>
              </>
            }
          >
            <div className="frow2">
              <RadioButtonGroup
                size="sm"
                value={show}
                onChange={setShow}
                options={[
                  { label: `All ${a.steps.length}`, value: '' },
                  { label: `Requests ${a.steps.filter((x) => x.side === 'request').length}`, value: 'request' },
                  { label: `App ${a.steps.filter((x) => x.side === 'app').length}`, value: 'app' },
                  { label: `Failed ${a.steps.filter((x) => x.bad).length}`, value: 'bad' },
                ]}
              />
            </div>
            <table className="t">
              <thead>
                <tr>
                  <th>Time (Berlin)</th>
                  <th>Side</th>
                  <th>Event</th>
                  <th>Trace</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((x, i) => {
                  const to = x.trace ? exploreHref('tempo', x.trace, { view: 'trace', name: x.what.split(' →')[0]! }) : undefined;
                  return (
                    <tr key={i} className={to ? 'click' : ''} onClick={to ? () => go(to) : undefined}>
                      <td className="mono">{hms(x.at)}</td>
                      <td><span className="pill">{x.side === 'app' ? 'app' : 'backend'}</span></td>
                      <td className={x.bad ? 'red' : ''}>{x.what}</td>
                      <td>{to ? <Ext href={href(to)}>{x.trace!.slice(0, 8)}</Ext> : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Sect>

          <Sect title="Identity" sub="all phones without a login · last 24 hours (c1)">
            <p className="muted" style={{ margin: 0 }}>
              A session counts as anonymous until a request with a user id arrives. In the last 24 hours {n0(summary.anonymousRequests)} requests came from phones without a login ({summary.anonymousSessions} sessions). Helper logins: {summary.logins}, of which {summary.loginsFailed} answered 401 ({Math.round((summary.loginsFailed / summary.logins) * 100)} %). <A to="sessions">All sessions</A>
            </p>
          </Sect>
          <p className="foot">Device model and user agent are c3.</p>
        </>
      )}
    </Look>
  );
}
