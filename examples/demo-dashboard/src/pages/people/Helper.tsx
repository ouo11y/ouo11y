import { NOW, day, dayHm, dayTime, n0 } from '../../synthetic/core';
import { LAST_MONTH, THIS_MONTH, eur, helperById, type Helper as H } from '../../synthetic/people';
import { A, exploreHref } from '../../router';
import { Building, PageHeader, Panel, useClearance, usePager } from '../../ui';
import { Gate, KeyValues, LockChip, NeedsLevel, Tile, Tiles, Toned } from '../access/clearance';
import { Bars, CountList, ErrorsTable, SessionsTable, hourBars } from './parts';

// A helper: usage, devices and networks from the access log, sessions joined by replay id, errors
// from Sentry, and the business record (clients, visits, month close, invoice). Ids and states c2;
// name, networks and devices c3; invoice amounts c4; phone and address c5.

export function Helper({ id }: { id: string }) {
  const level = useClearance();
  const h = helperById(id);
  if (!h) return <Building title={`helper ${id}`} what="No helper with this id was active in the demo's newest hour. The People page lists the ones that were." />;
  const active = h.days.filter((d) => d.n > 0).length;
  const span = 'last 24 hours';
  return (
    <div className="page">
      <PageHeader title={`helper ${id}`} sub="What happened to this helper? Usage, sessions and errors by id (c2); networks and devices in detail need c3." />
      {level < 2 ? (
        <NeedsLevel level={2}>A helper's page names them by id. Your clearance shows the counts on the People page only.</NeedsLevel>
      ) : (
        <>
          <p className="muted" style={{ margin: '0 0 8px', fontSize: 11 }}>
            Person · helper · <Gate level={3} what="The helper's name">{<span className="strong">{h.name}</span>}</Gate> · <Gate level={5} what="Phone and address">{`${h.phone} · ${h.address}`}</Gate>
          </p>
          <Tiles>
            <Tile label="Last seen" value={dayHm(h.lastSeen)} tone="blue">first seen {dayTime(h.firstSeen)}</Tile>
            <Tile label="Requests" value={n0(h.requests)}>active on {active} of {h.days.length} days</Tile>
            <Tile label="Sessions" value={h.sessions.length}>replay ids the app sent</Tile>
            <Tile label="Networks" value={h.ips.length}>{level >= 3 ? h.ips.map((c) => <div key={c.value}>{c.value} ({n0(c.n)})</div>) : <LockChip level={3} what="IP addresses" />}</Tile>
            <Tile label="App version" value={h.versions[0]!.value}>{h.versions.slice(1).map((v) => `${v.value} (${n0(v.n)})`).join(' · ') || (h.userAgents[0]!.value.startsWith('okhttp') ? 'Android' : 'iOS')}</Tile>
          </Tiles>

          <div className="two">
            <Panel title="Requests per day" sub={`${span}, Berlin`}>
              <Bars bars={h.days.map((d) => ({ label: d.label, n: d.n }))} />
            </Panel>
            <Panel title="Requests by hour of day" sub={`${span}, Berlin`}>
              <Bars bars={hourBars(h.byHour)} />
            </Panel>
          </div>

          <Panel title="Sessions" sub="newest first · click a row for its replay, timeline, traces and logs" end={<A to={exploreHref('sentry', `project:tendlo-helper-app user.id:${id} has:replay`)}>Replays in Sentry ↗</A>}>
            <SessionsTable sessions={h.sessions} />
          </Panel>

          <div className="two">
            <Panel title="Business" sub="now, from the production replica" end={`Postgres replica · read ${dayTime(NOW).split(', ')[1]}`}>
              <Business h={h} />
            </Panel>
            <Panel title="Month close per client" sub={`${LAST_MONTH} close and ${THIS_MONTH} so far`}>
              <MonthClose h={h} />
            </Panel>
          </div>

          <Panel title="Errors in the Helper app" sub={`Sentry error events with this user id · ${span}`}>
            <ErrorsTable errors={h.errors} user={id} project="tendlo-helper-app" />
          </Panel>

          {level >= 3 ? (
            <Panel title="Networks and devices" sub="c3 · requests per IP address and user agent in the time range">
              <div className="two" style={{ marginTop: 0 }}>
                <CountList title="IP addresses" counts={h.ips} />
                <CountList title="User agents" counts={h.userAgents} />
              </div>
            </Panel>
          ) : (
            <Panel title="Networks and devices"><LockChip level={3} what="IP addresses and user agents" /></Panel>
          )}
          <p className="foot">Invoice amounts are c4, also on the <A to="invoice-audit">Money audit</A> · phone and address are c5, every view is audit-logged.</p>
        </>
      )}
    </div>
  );
}

function Business({ h }: { h: H }) {
  const sum = (k: 'lastSigned' | 'thisSigned' | 'thisPlanned') => h.clients.reduce((n, c) => n + c[k], 0);
  const withVisits = h.clients.filter((c) => c.lastSigned > 0);
  const open = withVisits.filter((c) => c.close.tone !== 'good').length;
  return (
    <KeyValues
      rows={[
        ['Clients', `${h.clients.filter((c) => c.thisSigned + c.thisPlanned > 0).length} with visits in ${THIS_MONTH} · ${h.clients.length} on record`],
        [`Visits ${LAST_MONTH}`, `${sum('lastSigned')} signed · ${h.invoice.hours} h`],
        [`Visits ${THIS_MONTH}`, `${sum('thisSigned')} signed · ${sum('thisPlanned')} planned`],
        [
          `Month close (${LAST_MONTH})`,
          withVisits.length === 0 ? <span className="muted">nothing to close</span> : <Toned tone={open ? 'warn' : 'good'}>{open ? `${open} of ${withVisits.length} clients open` : `all ${withVisits.length} confirmed`}</Toned>,
        ],
        [
          'Helper invoice',
          <>
            {LAST_MONTH}: {h.invoice.status} · <Gate level={4} what={`helper ${h.id}'s invoice amount`}>{<span className="strong">{eur(h.invoice.amount)}</span>}</Gate>
          </>,
        ],
        ['Onboarding', h.onboarding.done ? `completed ${day(h.onboarding.at)}` : <Toned tone="warn">in progress since {day(h.onboarding.at)}</Toned>],
      ]}
    />
  );
}

function MonthClose({ h }: { h: H }) {
  const { shown, pager } = usePager(h.clients, 8);
  if (h.clients.length === 0) return <div className="empty">No client assigned and no visit since {LAST_MONTH} 1.</div>;
  return (
    <>
      <table className="t">
        <thead>
          <tr>
            <th>Client</th>
            <th>{LAST_MONTH}</th>
            <th>{THIS_MONTH} so far</th>
            <th>Last visit</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((c) => (
            <tr key={c.client}>
              <td><A to={`people/client/${c.client}`}>client {c.client}</A></td>
              <td className="wrap"><Toned tone={c.close.tone}>{c.close.text}</Toned></td>
              <td>{[c.thisSigned && `${c.thisSigned} signed`, c.thisPlanned && `${c.thisPlanned} planned`].filter(Boolean).join(' · ') || '—'}</td>
              <td className="mono">{day(c.lastVisit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {pager}
    </>
  );
}
