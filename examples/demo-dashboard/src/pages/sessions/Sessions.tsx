import { useMemo, useState, type ReactNode } from 'react';
import { dayTime, mmss, n0, NOW, MIN } from '../../synthetic/core';
import { SESSIONS, errs, tiles, type Sess } from '../../synthetic/sessions';
import { A, go } from '../../router';
import { Badge, Dot, PageHeader, useClearance, usePager } from '../../ui';

type AppF = 'all' | 'helper' | 'admin';
type PersonF = 'all' | 'in' | 'anon';

function Tile({ label, value, tone = 'green', children }: { label: string; value: string | number; tone?: string; children: ReactNode }) {
  return (
    <div className={`tile ${tone}`}>
      <div className="l">{label}</div>
      <div className="v">{value}</div>
      <div className="d">{children}</div>
    </div>
  );
}

export function Sessions() {
  const level = useClearance();
  const [app, setApp] = useState<AppF>('all');
  const [person, setPerson] = useState<PersonF>('all');
  const [helper, setHelper] = useState('');
  const [rec, setRec] = useState(false);
  const [bad, setBad] = useState(false);
  const [q, setQ] = useState('');

  const base = SESSIONS;
  const count = (f: (s: Sess) => boolean) => n0(base.filter(f).length);
  const rows = useMemo(
    () =>
      base.filter((s) => {
        if (app !== 'all' && s.app !== app) return false;
        if (person === 'in' && s.person.kind === 'anonymous') return false;
        if (person === 'anon' && s.person.kind !== 'anonymous') return false;
        if (helper && !s.person.id.includes(helper)) return false;
        if (rec && !s.replay) return false;
        const e = errs(s);
        if (bad && e.c4 + e.c5 === 0) return false;
        if (q) {
          const hay = [s.id, s.person.id, s.release, ...s.reqs.map((r) => r.path)].join(' ').toLowerCase();
          if (!hay.includes(q.toLowerCase())) return false;
        }
        return true;
      }),
    [base, app, person, helper, rec, bad, q],
  );
  const pager = usePager(rows, 50);
  const reset = () => {
    setApp('all'); setPerson('all'); setHelper(''); setRec(false); setBad(false); setQ(''); pager.reset();
  };
  const withRec = base.filter((s) => s.replay).length;
  const oldest = base[base.length - 1]!.start;

  return (
    <div className="page">
      <PageHeader
        title="Sessions"
        sub="Which sessions went wrong, and what did the person see? One row per Helper app or Admin web session, joined to the backend's requests, traces and logs. Click a row to watch it. Rows need c2."
      />
      <div className="muted" style={{ fontSize: 10.5, margin: '-4px 0 8px' }}>
        Helper app and Admin web send to the ouo collector; replays are stored in Muninn, requests in Tempo and Loki.
      </div>

      <div className="tiles">
        <Tile label="● Live now" value={tiles.live}>Helper app {tiles.live - 1} · Admin web 1<br />activity in the last 15 min</Tile>
        <Tile label="Helper app sessions" value={n0(tiles.helper.total)} tone="blue">iOS {n0(tiles.helper.ios)} · Android {n0(tiles.helper.android)}<br />median length {tiles.helper.median} · {tiles.helper.p90}</Tile>
        <Tile label="Admin web sessions" value={tiles.admin} tone="blue">staff sessions with any activity</Tile>
        <Tile label="Ended with errors" value={`${tiles.endedWithErrors.pct} %`} tone="orange">{tiles.endedWithErrors.n} of {n0(tiles.endedWithErrors.of)} ended Helper app sessions</Tile>
        <Tile label="Crashed" value={tiles.crashed} tone="red">{tiles.crashed} fatal errors<br /><A to="helper-app/errors/sig-layout">commonest crash</A></Tile>
        <Tile label="Network failures" value={tiles.network.sessions} tone="orange">sessions · {tiles.network.failed} failed requests on the phone<br /><A to="helper-app">Helper app errors</A></Tile>
        <Tile label="Failed logins" value={tiles.failedLogins.n} tone="orange">POST /v2/auth/helper/session → 401<br />{tiles.failedLogins.never} sessions never signed in</Tile>
        <Tile label="Signature rejected" value={tiles.signatureRejected} tone="red"><A to="endpoints/route?r=POST%20%2Fv2%2Fvisits%2F%7Bid%7D%2Fsignature">POST /v2/visits/{'{id}'}/signature → 400</A></Tile>
      </div>

      <div className="panel" style={{ marginTop: 12 }}>
        <div className="panel-h">
          <h3 style={{ fontSize: 13 }}>Sessions</h3>
          <span className="sub">newest first · click a row for its replay, timeline, traces and logs</span>
        </div>
        <div className="filters">
          <div className="frow">
            <span className="k">App</span>
            <span className="seg">
              <button className={app === 'all' ? 'on' : ''} onClick={() => setApp('all')}>All apps · {count(() => true)}</button>
              <button className={app === 'helper' ? 'on' : ''} onClick={() => setApp('helper')}>Helper app · {count((s) => s.app === 'helper')}</button>
              <button className={app === 'admin' ? 'on' : ''} onClick={() => setApp('admin')}>Admin web · {count((s) => s.app === 'admin')}</button>
            </span>
          </div>
          <div className="frow">
            <span className="k">Person</span>
            <span className="seg">
              <button className={person === 'all' ? 'on' : ''} onClick={() => setPerson('all')}>Everyone · {count(() => true)}</button>
              <button className={person === 'in' ? 'on' : ''} onClick={() => setPerson('in')}>Signed in · {count((s) => s.person.kind !== 'anonymous')}</button>
              <button className={person === 'anon' ? 'on' : ''} onClick={() => setPerson('anon')}>Anonymous · {count((s) => s.person.kind === 'anonymous')}</button>
            </span>
            <input className="inp" style={{ width: 80 }} placeholder="⚇ helper id" value={helper} onChange={(e) => setHelper(e.target.value)} />
          </div>
          <div className="frow">
            <span className="k">Only</span>
            <span className={`tog ${rec ? 'on' : ''}`} onClick={() => setRec(!rec)}>With a recording <i /></span>
            <span className={`tog ${bad ? 'on' : ''}`} onClick={() => setBad(!bad)}>With a 4xx or 5xx answer <i /></span>
            <span style={{ flex: 1 }} />
            <input className="inp" style={{ width: 180 }} placeholder="⌕ session id, helper id, path, release" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn" onClick={reset}>✕ Reset</button>
          </div>
          <div className="note">ⓘ Helper app sessions are joined to the backend's access log by session id. Counts beside the buttons are for the rows below; the tiles count the whole time range.</div>
        </div>

        <div className="muted" style={{ fontSize: 10.5, margin: '6px 0' }}>
          {rows.length ? `${Math.min(rows.length, 50)} of ${rows.length}` : 0} sessions between {dayTime(oldest)} and {dayTime(NOW)} (Berlin) · {withRec} with a recording
        </div>

        {level < 2 ? (
          <div className="building" style={{ padding: 30 }}>
            <div>
              <h2>Rows need c2 Telemetry</h2>
              <p>At c1 you see the tiles above: counts and rates. Switch clearance to c2 or higher to list sessions.</p>
            </div>
          </div>
        ) : (
          <>
            <table className="t">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Session</th>
                  <th>Replay</th>
                  <th>Person</th>
                  <th>App · release</th>
                  <th>Started (Berlin)</th>
                  <th>Length</th>
                  <th>Path</th>
                  <th>Errors</th>
                  <th className="num">Traces</th>
                </tr>
              </thead>
              <tbody>
                {pager.shown.map((s) => {
                  const e = errs(s);
                  const to = `sessions/replay/${s.id}`;
                  return (
                    <tr key={s.id} className="click" onClick={() => go(to)}>
                      <td>{s.crashed ? <><Dot tone="red" /> <span className="red">crashed</span></> : s.live ? <><Dot /> <span className="green">live</span></> : <span className="muted">ended</span>}</td>
                      <td><A to={to} className="mono">{s.id.slice(0, 8)}</A></td>
                      <td>{s.replay ? <A to={to}>▷ watch</A> : <span className="muted">—</span>}</td>
                      <td className="strong">{level >= 3 || s.person.kind !== 'helper' ? s.person.id : 'helper ••••'}</td>
                      <td><span className="appchip">{s.app === 'helper' ? 'Helper app' : 'Admin web'}</span><span className="mono">{s.release}</span></td>
                      <td className="mono">{dayTime(s.start)}</td>
                      <td className="mono">{mmss(s.lengthMs)}</td>
                      <td className="ellip" style={{ width: '38%', fontSize: 10.5 }}>{s.reqs.map((r) => r.path.split('?')[0]).join(' → ')}</td>
                      <td>{e.c5 ? <Badge tone="red">{e.c5} 5xx</Badge> : e.c4 ? <Badge tone="orange">{e.c4} 4xx</Badge> : <span className="muted">0</span>}</td>
                      <td className="num">{s.reqs.length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {pager.pager}
          </>
        )}
      </div>
      <div className="muted" style={{ fontSize: 10, marginTop: 6 }}>Older sessions than {Math.round((NOW - oldest) / MIN)} minutes are left out of the demo.</div>
    </div>
  );
}
