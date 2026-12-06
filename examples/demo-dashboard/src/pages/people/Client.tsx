import { useState } from 'react';
import { Badge, RadioButtonGroup } from '@grafana/ui';
import { NOW, day, dayTime, lastMonth, month, n0 } from '../../model/core';
import { clientById, eur, helperById, type Client as C } from '../../model/people';
import { A, exploreHref, go, href } from '../../router';
import { Building, PageHeader, useClearance } from '../../ui';
import { Gate, KeyValues, LockChip, NeedsLevel, Tile, Tiles, Toned } from '../access/clearance';
import { Ext, Look, Sect, usePages } from '../access/look';

const LAST_MONTH = month(lastMonth);
const THIS_MONTH = month(NOW);

// A client never uses an app: their page is their business record and the staff requests on it.
// "Why is this client still waiting, and was their invoice delivered?" Ids, states, dates and
// counts are c2; name and phone c3; budget hours and amounts c4; address and care notes c5.

const helperLink = (id: string) => (helperById(id) ? <A to={`people/helper/${id}`}>helper {id}</A> : <span>helper {id}</span>);

export function Client({ id }: { id: string }) {
  const level = useClearance();
  const c = clientById(id);
  if (!c) return <Building title={`client ${id}`} what="No client with this id in the demo's data. A helper's page links the clients they visit." />;
  const open = c.orders.find((o) => o.state.tone !== 'good');
  const active = c.helpers.filter((h) => h.thisSigned + h.thisPlanned > 0).length;
  const inv = c.invoices[0];
  return (
    <Look>
      <PageHeader title={`client ${id}`} sub="Why is this client still waiting, and was their invoice delivered? The record from the production replica; staff requests in the time range." />
      {level < 2 ? (
        <NeedsLevel level={2}>A client's page names them by id. Your clearance shows aggregates only.</NeedsLevel>
      ) : (
        <>
          <p className="jcount" style={{ margin: 0 }}>
            Person · client · <Gate level={3} what="Name and phone">{<span className="strong">{c.name} · {c.phone}</span>}</Gate>{' '}
            <Gate level={4} what="Budget and amounts">{<span>budget and amounts shown below</span>}</Gate>{' '}
            <Gate level={5} what="Address and care notes">{<span>· {c.address}</span>}</Gate>
          </p>
          {!c.known && <div className="needs"><b>Not in the demo's pool</b> This id is not one of the clients the demo's helpers visit: the record below is generated from the id alone.</div>}
          <Tiles>
            <Tile label="Status" value={c.status} tone="blue">client since {day(c.since)}</Tile>
            <Tile label="Open order" value={open ? open.state.text.split('· ')[1] ?? 'open' : 'none'} tone={open ? (open.state.tone === 'bad' ? 'red' : 'orange') : 'grey'}>
              {open ? `waiting for a helper since ${day(open.created)} · loop ${open.loops}` : 'every order has a helper'}
            </Tile>
            <Tile label={`Helpers in ${THIS_MONTH}`} value={active}>with a visit · {c.helpers.length} helper{c.helpers.length === 1 ? '' : 's'} on record</Tile>
            <Tile label={`Visits in ${LAST_MONTH}`} value={c.helpers.reduce((n, h) => n + h.lastSigned, 0)}>signed</Tile>
            <Tile label="Last invoice" value={inv ? day(inv.date) : '—'} tone={inv?.delivery.tone === 'bad' ? 'red' : 'grey'}>{inv ? inv.delivery.text : 'no invoice on record'}</Tile>
            <Tile label="Staff requests" value={c.touches.length}>{c.touches[0] ? `last ${dayTime(c.touches[0].at)}` : 'none in the last 24 hours'}</Tile>
          </Tiles>

          <div className="two">
            <Sect title="Record" sub="now" end={<span className="muted" style={{ fontSize: 12 }}>Postgres replica · read {dayTime(NOW).split(', ')[1]}</span>}>
              <KeyValues
                rows={[
                  ['Status', `${c.status} (as stored)`],
                  ['Order', open ? <Toned tone={open.state.tone}>{open.state.text}</Toned> : <span className="muted">no open order</span>],
                  [
                    'Budget hours',
                    c.budget.length === 0 ? (
                      <Toned tone="warn">no budget rows for {LAST_MONTH} or {THIS_MONTH}</Toned>
                    ) : (
                      <>
                        {c.budget.map((b) => `${month(b.month)}: set ${day(b.setAt)}`).join(' · ')}{' '}
                        <Gate level={4} what="Budget hours">{<span className="strong">({c.budget.map((b) => `${b.hours} h`).join(', ')})</span>}</Gate>
                      </>
                    ),
                  ],
                  ['Invoice channel', c.channel.email || c.channel.post ? [c.channel.email && 'email', c.channel.post && 'post'].filter(Boolean).join(' and ') : <Toned tone="bad">none</Toned>],
                  ['Address', <Gate key="a" level={5} what="The client's address">{c.address}</Gate>],
                  ['Care level', <Gate key="c" level={5} what="Health data">{c.care}</Gate>],
                ]}
              />
            </Sect>
            <Sect title="Matching" sub="orders, newest first" end={<A to="flows">Flow F5 Matching</A>}>
              <Orders c={c} />
            </Sect>
          </div>

          <div className="two">
            <Sect title="Helpers and visits" sub={`${LAST_MONTH} close and ${THIS_MONTH} so far`}>
              <Helpers c={c} />
            </Sect>
            <Sect title="Invoices and delivery" sub="newest first · amounts are c4" end={<A to="flows">Flow F3 Client invoicing</A>}>
              <Invoices c={c} level={level} />
            </Sect>
          </div>

          <Sect title="Staff activity on this record" sub={`${c.touches.length} Admin web requests on /v2/admin/clients/${id} · last 24 hours`}>
            <Touches c={c} level={level} />
          </Sect>
          <p className="foot">Name and phone are c3, budget hours and invoice amounts c4, address and care notes c5: each is audit-logged when shown.</p>
        </>
      )}
    </Look>
  );
}

function Orders({ c }: { c: C }) {
  if (c.orders.length === 0) return <div className="empty">No order on record.</div>;
  return (
    <table className="t">
      <thead>
        <tr>
          <th>Order</th>
          <th>Created</th>
          <th className="num">Loops</th>
          <th className="num">Invited</th>
          <th>Result</th>
        </tr>
      </thead>
      <tbody>
        {c.orders.map((o) => (
          <tr key={o.id}>
            <td className="mono">{o.id}{o.auto && <span className="muted"> auto</span>}</td>
            <td className="mono">{day(o.created)}</td>
            <td className="num mono">{o.loops}</td>
            <td className="num mono">{o.invited}</td>
            <td><Toned tone={o.state.tone}>{o.state.text}</Toned>{o.helper && <> · {helperLink(o.helper)}</>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Helpers({ c }: { c: C }) {
  if (c.helpers.length === 0) return <div className="empty">No helper assigned and no visit since {LAST_MONTH} 1.</div>;
  return (
    <table className="t">
      <thead>
        <tr>
          <th>Helper</th>
          <th>Since</th>
          <th>{LAST_MONTH}</th>
          <th>{THIS_MONTH} so far</th>
          <th>Last visit</th>
        </tr>
      </thead>
      <tbody>
        {c.helpers.map((h) => (
          <tr key={h.helper}>
            <td>{helperLink(h.helper)}</td>
            <td className="mono">{day(h.since)}</td>
            <td className="wrap"><Toned tone={h.close.tone}>{h.close.text}</Toned></td>
            <td>{[h.thisSigned && `${h.thisSigned} signed`, h.thisPlanned && `${h.thisPlanned} planned`].filter(Boolean).join(' · ') || '—'}</td>
            <td className="mono">{day(h.lastVisit)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Invoices({ c, level }: { c: C; level: number }) {
  return (
    <table className="t">
      <thead>
        <tr>
          <th>Invoice</th>
          <th>Date</th>
          <th>State</th>
          <th className="num">Amount</th>
          <th>Delivery</th>
        </tr>
      </thead>
      <tbody>
        {c.invoices.map((r) => (
          <tr key={r.id}>
            <td className="mono">{r.id}</td>
            <td className="mono">{day(r.date)}</td>
            <td>{r.status}{r.paid && <span className="muted"> · paid</span>}</td>
            <td className="num mono">{level >= 4 ? eur(r.amount) : <span className="muted">c4</span>}</td>
            <td className="wrap"><Toned tone={r.delivery.tone}>{r.delivery.text}</Toned></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Touches({ c, level }: { c: C; level: number }) {
  const [method, setMethod] = useState('');
  const methods = [...new Set(c.touches.map((t) => t.method))];
  const shown = method ? c.touches.filter((t) => t.method === method) : c.touches;
  const { shown: page, pager } = usePages(shown, 15);
  if (c.touches.length === 0) return <div className="empty">No staff request on this client in the last 24 hours.</div>;
  return (
    <>
      {methods.length > 1 && (
        <div className="frow2">
          <RadioButtonGroup size="sm" value={method} onChange={setMethod} options={[{ label: `All ${c.touches.length}`, value: '' }, ...methods.map((m) => ({ label: `${m} ${c.touches.filter((t) => t.method === m).length}`, value: m }))]} />
        </div>
      )}
      <table className="t">
        <thead>
          <tr>
            <th>When (Berlin)</th>
            <th>Staff</th>
            <th>Request</th>
            <th>Status</th>
            <th>Trace</th>
          </tr>
        </thead>
        <tbody>
          {page.map((t, i) => {
            const trace = exploreHref('tempo', t.trace, { view: 'trace', name: `${t.method} ${t.path}` });
            return (
              <tr key={i} className="click" onClick={() => go(trace)}>
                <td className="mono">{dayTime(t.at)}</td>
                <td>{level >= 3 ? <A to={`people/staff/${t.staff}`}>staff {t.staff}</A> : <LockChip level={3} what="staff id" />}</td>
                <td className="small ellip" style={{ width: '45%' }}><span className="mono">{t.method}</span> {t.path}</td>
                <td><Badge color={t.status >= 500 ? 'red' : t.status >= 400 ? 'orange' : 'green'} text={String(t.status)} /></td>
                <td><Ext href={href(trace)}>{t.trace.slice(0, 8)}</Ext></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {pager}
      <p className="jcount" style={{ margin: '8px 0 0' }}>{n0(c.touches.length)} requests</p>
    </>
  );
}
