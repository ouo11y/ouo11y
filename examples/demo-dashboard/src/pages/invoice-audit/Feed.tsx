import { dayTime } from '../../synthetic/core';
import { sessionById } from '../../model/sessions';
import { causeClass, monthLabel, type Action } from '../../synthetic/audit';
import { A, exploreHref, href } from '../../router';
import { useClearance } from '../../ui';
import { helperHref } from '../business/parts';

export const storyHref = (helper: number, month: string) => `invoice-audit/helper/${helper}/${month}`;

const KIND: Record<string, string> = { visit: 'Visit', 'monthly visit': 'Monthly visit', 'invoice totals': 'Invoice totals', helper: 'Helper' };

/** The change feed: one row per action, its request, the helper-months it touched, every field. */
export function Feed({ actions }: { actions: Action[] }) {
  const level = useClearance();
  const staff = (s: string) => (level >= 3 ? s : 'admin ••••');
  const val = (v: string, money?: boolean) => (money && level < 4 ? '•••' : v || '∅');
  return (
    <div className="feed">
      {actions.map((a) => {
        const months = [...new Map(a.records.map((r) => [`${r.helper}/${r.month}`, r])).values()];
        return (
          <div className="row" key={a.id}>
            <div>
              <div className="when">{dayTime(a.at)}</div>
              <span className={`cause ${causeClass(a.cause)}`}>{a.cause}</span>
              {a.late && <span className="cause job" style={{ marginLeft: 4 }}>late</span>}
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="ti">{a.title}</div>
              <div className="who">
                {a.actor?.helper && <A to={helperHref(a.actor.helper)}>helper {a.actor.helper} (app)</A>}
                {a.actor?.staff && <span className="strong">{staff(a.actor.staff)} (admin web)</span>}
                {a.actor?.queue && <span className="muted">job {a.actor.queue}</span>}
                {a.method && (
                  <code>
                    {a.method} {a.path} <span className="green">{a.status}</span>
                  </code>
                )}
                {months.map((m) => (
                  <A key={`${m.helper}/${m.month}`} to={storyHref(m.helper, m.month)}>
                    helper {m.helper} · {monthLabel(m.month)}
                  </A>
                ))}
              </div>
              {a.records.map((r) => (
                <div className="diff" key={r.id}>
                  <span className="rec">
                    {r.op !== 'update' && <span className="muted">{r.op} </span>}
                    {KIND[r.kind]} {r.kind === 'invoice totals' ? '' : r.id} · helper {r.helper}, {monthLabel(r.month)}
                  </span>
                  {r.changes.map((c) => (
                    <span className="chg" key={c.k}>
                      <span className="k">{c.k}</span>
                      {r.op === 'create' ? (
                        <b>{val(c.to, c.money)}</b>
                      ) : (
                        <>
                          <s>{val(c.from, c.money)}</s> → <b>{val(c.to, c.money)}</b>
                        </>
                      )}
                    </span>
                  ))}
                </div>
              ))}
            </div>
            <div className="acts">
              {a.session && <A to={`sessions/replay/${a.session}`}>{sessionById(a.session)?.replay ? '▶ watch it happen' : 'session'}</A>}
              <a href={href(exploreHref('tempo', a.trace, { view: 'trace', name: a.method ? `${a.method} ${a.path}` : `job ${a.title.toLowerCase()}`, ms: String(40 + (a.id % 300)) }))}>trace</a>
            </div>
          </div>
        );
      })}
    </div>
  );
}
