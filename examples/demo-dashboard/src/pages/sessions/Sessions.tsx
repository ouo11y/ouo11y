import { useMemo, useState } from 'react';
import { Badge, Button, Icon, Input, RadioButtonGroup, Switch } from '@grafana/ui';
import { dayTime, mmss, n0, NOW, MIN } from '../../model/core';
import { SESSIONS, errs, tiles, type Sess } from '../../model/sessions';
import { A, go } from '../../router';
import { PageHeader, useClearance } from '../../ui';
import { NeedsLevel, Tile, Tiles } from '../access/clearance';
import { Look, Note, Sect, usePages } from '../access/look';

type AppF = 'all' | 'helper' | 'admin';
type PersonF = 'all' | 'in' | 'anon';

/** The person's page, when there is one: helper and staff pages, the anonymous phone's page. */
const personTo = (s: Sess) => {
  const id = s.person.id.split(' ')[1];
  if (s.person.kind === 'helper') return `people/helper/${id}`;
  if (s.person.kind === 'staff') return `people/staff/${id}`;
  return s.replay ? `people/anonymous/${s.id}` : undefined;
};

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
  const pager = usePages(rows, 50);
  const reset = () => {
    setApp('all'); setPerson('all'); setHelper(''); setRec(false); setBad(false); setQ(''); pager.reset();
  };
  const withRec = base.filter((s) => s.replay).length;
  const oldest = base[base.length - 1]!.start;

  return (
    <Look>
      <PageHeader
        title="Sessions"
        sub="Which sessions went wrong, and what did the person see? One row per Helper app or Admin web session, joined to the backend's requests, traces and logs. Click a row to watch it. Rows need c2."
      />

      <Tiles>
        <Tile label="Live now" live value={tiles.live} tone="green">Helper app {tiles.live - 1} · Admin web 1 · activity in the last 15 min</Tile>
        <Tile label="Helper app sessions" value={n0(tiles.helper.total)} tone="blue">iOS {n0(tiles.helper.ios)} · Android {n0(tiles.helper.android)} · median {tiles.helper.median} · p90 {tiles.helper.p90}</Tile>
        <Tile label="Admin web sessions" value={tiles.admin} tone="blue">staff sessions with any activity</Tile>
        <Tile label="Ended with errors" value={`${tiles.endedWithErrors.pct} %`} tone="orange">{tiles.endedWithErrors.n} of {n0(tiles.endedWithErrors.of)} ended Helper app sessions</Tile>
        <Tile label="Crashed" value={tiles.crashed} tone="red">{tiles.crashed} fatal errors · <A to="helper-app/errors/sig-layout">commonest crash</A></Tile>
        <Tile label="Network failures" value={tiles.network.sessions} tone="orange">sessions · {tiles.network.failed} failed requests on the phone · <A to="helper-app">Helper app errors</A></Tile>
        <Tile label="Failed logins" value={tiles.failedLogins.n} tone="orange">POST /v2/auth/helper/session → 401 · {tiles.failedLogins.never} sessions never signed in</Tile>
        <Tile label="Signature rejected" value={tiles.signatureRejected} tone="red"><A to="endpoints/route?r=POST%20%2Fv2%2Fvisits%2F%7Bid%7D%2Fsignature">POST /v2/visits/{'{id}'}/signature → 400</A></Tile>
      </Tiles>
      <Note>Helper app and Admin web send to the ouo collector; replays are stored in Muninn, requests in Tempo and Loki.</Note>

      <Sect title="Sessions" sub="newest first · click a row for its replay, timeline, traces and logs">
        <div className="sfilters">
          <div className="sfrow">
            <span className="sk">App</span>
            <RadioButtonGroup<AppF>
              value={app}
              onChange={(v) => { setApp(v); pager.reset(); }}
              options={[
                { label: `All apps · ${count(() => true)}`, value: 'all' },
                { label: `Helper app · ${count((s) => s.app === 'helper')}`, value: 'helper' },
                { label: `Admin web · ${count((s) => s.app === 'admin')}`, value: 'admin' },
              ]}
            />
          </div>
          <div className="sfrow">
            <span className="sk">Person</span>
            <RadioButtonGroup<PersonF>
              value={person}
              onChange={(v) => { setPerson(v); pager.reset(); }}
              options={[
                { label: `Everyone · ${count(() => true)}`, value: 'all' },
                { label: `Signed in · ${count((s) => s.person.kind !== 'anonymous')}`, value: 'in' },
                { label: `Anonymous · ${count((s) => s.person.kind === 'anonymous')}`, value: 'anon' },
              ]}
            />
            <Input width={18} prefix={<Icon name="user" />} placeholder="helper id" value={helper} onChange={(e) => { setHelper(e.currentTarget.value); pager.reset(); }} />
          </div>
          <div className="sfrow">
            <span className="sk">Only</span>
            <label className="stog"><Switch value={rec} onChange={() => { setRec(!rec); pager.reset(); }} /> With a recording</label>
            <label className="stog"><Switch value={bad} onChange={() => { setBad(!bad); pager.reset(); }} /> With a 4xx or 5xx answer</label>
            <span style={{ flex: 1 }} />
            <Input width={36} prefix={<Icon name="search" />} placeholder="session id, helper id, path, release" value={q} onChange={(e) => { setQ(e.currentTarget.value); pager.reset(); }} />
            <Button variant="secondary" fill="outline" icon="times" onClick={reset}>Reset</Button>
          </div>
        </div>
        <Note>Helper app sessions are joined to the backend's access log by session id. Counts beside the buttons are for the rows below; the tiles count the whole time range.</Note>

        <p className="jcount" style={{ margin: '12px 0 8px' }}>
          {rows.length ? pager.range : 0} sessions between {dayTime(oldest)} and {dayTime(NOW)} (Berlin) · {withRec} with a recording
        </p>

        {level < 2 ? (
          <NeedsLevel level={2}>Rows are telemetry. At c1 you see the tiles above: counts and rates.</NeedsLevel>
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
                  const who = personTo(s);
                  const name = level >= 3 || s.person.kind !== 'helper' ? s.person.id : 'helper ••••';
                  return (
                    <tr key={s.id} className="click" onClick={() => go(to)}>
                      <td>{s.crashed ? <span className="red"><span className="sdot red" />crashed</span> : s.live ? <span className="green"><span className="sdot" />live</span> : <span className="muted">ended</span>}</td>
                      <td><A to={to} className="mono">{s.id.slice(0, 8)}</A></td>
                      <td>{s.replay ? <A to={to}><Icon name="play" size="sm" /> watch</A> : <span className="muted">—</span>}</td>
                      <td>{who && (level >= 3 || s.person.kind !== 'helper') ? <A to={who}>{name}</A> : name}</td>
                      <td><span className="pill">{s.app === 'helper' ? 'Helper app' : 'Admin web'}</span><span className="mono">{s.release}</span></td>
                      <td className="mono">{dayTime(s.start)}</td>
                      <td className="mono">{mmss(s.lengthMs)}</td>
                      <td className="small ellip" style={{ width: '34%' }}>{s.reqs.map((r) => r.path.split('?')[0]).join(' → ')}</td>
                      <td>{e.c5 ? <Badge color="red" text={`${e.c5} 5xx`} /> : e.c4 ? <Badge color="orange" text={`${e.c4} 4xx`} /> : <span className="zero">0</span>}</td>
                      <td className="mono num">{s.reqs.length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {pager.pager}
          </>
        )}
      </Sect>
      <p className="foot">Sessions older than {Math.round((NOW - oldest) / MIN)} minutes are left out of the demo.</p>
    </Look>
  );
}
