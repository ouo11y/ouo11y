import { useState } from 'react';
import { hms, mmss, n0 } from '../../synthetic/core';
import { anonymousById, summary } from '../../synthetic/people';
import { A, exploreHref, go } from '../../router';
import { PageHeader, Panel, useClearance } from '../../ui';
import { LockChip, NeedsLevel, Tile, Tiles } from '../access/clearance';

// A phone that used the Helper app without a valid login. It has no user id in the backend; the
// app keys it by the replay id the phone sends with every request.

export function Anonymous({ replay }: { replay: string }) {
  const level = useClearance();
  const a = anonymousById(replay);
  const [show, setShow] = useState<'' | 'request' | 'app' | 'bad'>('');
  const s = a.session;
  const signedIn = s && s.person.kind !== 'anonymous';
  const rows = a.steps.filter((x) => !show || (show === 'bad' ? x.bad : x.side === show));
  return (
    <div className="page">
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
          {!s && <div className="needs"><b>Not in the newest hour</b> This replay id is not one of the demo's sessions: its steps are generated from the id.</div>}
          <Tiles>
            <Tile label="Failed logins" value={a.failedLogins} tone={a.failedLogins ? 'red' : 'grey'}>of {a.logins} login attempt{a.logins === 1 ? '' : 's'} · POST /v2/auth/helper/session → 401</Tile>
            <Tile label="Session length" value={mmss(a.end - a.start)} tone="blue">{a.steps.filter((x) => x.side === 'request').length} requests · {a.steps.filter((x) => x.side === 'app').length} app events</Tile>
            <Tile label="Device" value={a.os}>{level >= 3 ? a.device : <LockChip level={3} what="device model" />}<br />app {a.release}</Tile>
            <Tile label="App side" value={a.crashed ? 'crashed' : 'recorded'} tone={a.crashed ? 'red' : 'grey'}>{a.crashed ? '1 fatal error' : '0 error events'}</Tile>
          </Tiles>

          <Panel
            title="What happened"
            sub="the app's events and the backend's requests of this session, in time order (Berlin) · click a request for its trace"
            end={
              <>
                {s ? <A to={`sessions/replay/${replay}`}>Session page (replay, timeline)</A> : <span>no session page</span>} ·{' '}
                <A to={exploreHref('sentry', `replay_id:${replay}`)}>Sentry ↗</A>
              </>
            }
          >
            <div className="frow2">
              <span className="seg">
                <button className={show === '' ? 'on' : ''} onClick={() => setShow('')}>All {a.steps.length}</button>
                <button className={show === 'request' ? 'on' : ''} onClick={() => setShow('request')}>Requests {a.steps.filter((x) => x.side === 'request').length}</button>
                <button className={show === 'app' ? 'on' : ''} onClick={() => setShow('app')}>App {a.steps.filter((x) => x.side === 'app').length}</button>
                <button className={show === 'bad' ? 'on' : ''} onClick={() => setShow('bad')}>Failed {a.steps.filter((x) => x.bad).length}</button>
              </span>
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
                      <td><span className="appchip">{x.side === 'app' ? 'app' : 'backend'}</span></td>
                      <td className={x.bad ? 'red' : ''}>{x.what}</td>
                      <td>{to ? <A to={to} className="mono">{x.trace!.slice(0, 8)}</A> : ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Panel>

          <Panel title="Identity" sub="all phones without a login · last 24 hours (c1)">
            <p className="muted" style={{ margin: 0 }}>
              A session counts as anonymous until a request with a user id arrives. In the last 24 hours {n0(summary.anonymousRequests)} requests came from phones without a login ({summary.anonymousSessions} sessions). Helper logins: {summary.logins}, of which {summary.loginsFailed} answered 401 ({Math.round((summary.loginsFailed / summary.logins) * 100)} %). <A to="sessions">All sessions</A>
            </p>
          </Panel>
          <p className="foot">Device model and user agent are c3.</p>
        </>
      )}
    </div>
  );
}
