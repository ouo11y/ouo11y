import { COMPANY, n0, pct } from '../../synthetic/core';
import { attention, bizAlerts, chain, closeBanner, platforms, policyOf, slos } from '../../model/overview';
import { A, exploreHref, go, href } from '../../router';
import { Badge, Dot, PageHeader, Panel, Section, usePager } from '../../ui';

const traceLink = exploreHref('tempo', '7c41e0d9a2f84b6c', { view: 'trace', name: 'POST /v2/auth/helper/session', ms: '11800' });

export function Overview() {
  const sloPager = usePager(slos, 5);
  const firing = bizAlerts.filter((a) => a.firing).sort((a, b) => b.now - a.now);
  const order = [1, 2, 3, 4, 5].map((n) => bizAlerts.find((a) => a.n === n)!).concat(firing.filter((a) => a.n > 5));
  const alertPager = usePager(order, 5);
  const { helper, admin, api } = platforms;

  return (
    <div className="page">
      <PageHeader
        logo
        title={COMPANY}
        sub="Is the money chain healthy, and are we within the error budget? Business flows first, then reliability, then the three platforms."
      />

      <div className="banner">
        <span className="dot">●</span>
        <b>Month close in {closeBanner.days} days</b>
        <span>{closeBanner.text}</span>
        <A to="flows/F2" className="end">Month close</A>
      </div>

      <Section title="Money chain" sub="match → visit + signature → month close → budget hours → invoices (cash in) / payroll (cash out)" end={<A to="flows">All nine flows</A>}>
        <div className="chain">
          {chain.map((c, i) => (
            <div className="cell" key={c.flow}>
              {i > 0 && <span className="arrow">→</span>}
              <div className="card">
                <div className="t">
                  <Dot tone={c.tone} />
                  <A to={`flows/${c.flow}`}>{c.flow} {c.title}</A>
                </div>
                <div className={`v ${c.tone}`}>{c.value}</div>
                <div className="d">
                  {c.lines.map((l) => (
                    <div key={l}>{l}</div>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Error budget · 28 days" end={<A to="availability">All SLOs and the policy</A>}>
        <Panel title="SLOs closest to the line" end="28-day window, not the page's time range">
          <table className="t">
            <thead>
              <tr>
                <th />
                <th>SLO</th>
                <th>Flow · target · now</th>
                <th>Budget left</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sloPager.shown.map((s) => {
                const p = policyOf(s.budgetLeft);
                return (
                  <tr key={s.id} className="click" onClick={() => go(`availability/slo/${s.id}`)}>
                    <td className="dotc"><Dot tone={p.tone} /></td>
                    <td><A to={`availability/slo/${s.id}`}>{s.name}</A></td>
                    <td>{s.flow} · target {s.target} % · now {s.now.toFixed(3)} %</td>
                    <td className={p.tone}>{s.budgetLeft} %</td>
                    <td><Badge tone={p.tone}>{p.label}</Badge></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {sloPager.pager}
        </Panel>
      </Section>

      <Section
        title={`Business alerts · ${firing.length} of ${bizAlerts.length} firing`}
        sub="Outcomes that should exist but do not, counted in the production database. Every endpoint can return 200 while these grow."
        end={<A to="business-alerts">All {bizAlerts.length} alerts</A>}
      >
        <Panel title="Biggest missing outcomes" end="each rule counts its own window">
          <table className="t">
            <thead>
              <tr>
                <th />
                <th>Missing outcome</th>
                <th>Feature · flow</th>
                <th>Now</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {alertPager.shown.map((a) => (
                <tr key={a.n} className="click" onClick={() => go(`business-alerts/${a.n}`)}>
                  <td className="dotc"><Dot tone={a.firing ? 'red' : 'green'} /></td>
                  <td><A to={`business-alerts/${a.n}`}>{a.name}</A></td>
                  <td>{a.feature} · {a.flow}</td>
                  <td className={a.firing ? 'red' : 'green'}>{n0(a.now)}</td>
                  <td><Badge tone={a.firing ? 'red' : 'green'}>{a.window}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
          {alertPager.pager}
        </Panel>
      </Section>

      <Section title="Platforms" sub="over the page's time range, last 24 hours">
        <div className="platforms">
          <Panel className="pf" title={<A to="helper-app">Helper app</A>} end={`ouo · ${n0(helper.sessions)} sessions`}>
            <div className="split">
              <div>
                <span className="lab">iOS · {helper.ios.release}</span>
                <div className="big orange">{pct(helper.ios.crashFree, 2)}</div>
                <span className="d">crash-free sessions</span>
                <span className="d">{pct(helper.ios.users, 2)} users · {pct(helper.ios.share)} of sessions</span>
              </div>
              <div>
                <span className="lab">Android · {helper.android.release}</span>
                <div className="big green">{pct(helper.android.crashFree, 2)}</div>
                <span className="d">crash-free sessions</span>
                <span className="d">{pct(helper.android.users, 2)} users · {pct(helper.android.share)} of sessions</span>
              </div>
            </div>
            <div style={{ marginTop: 8, display: 'flex', gap: 14, fontSize: 10 }}>
              <A to={`helper-app/releases/ios-${helper.ios.release}`}>iOS release {helper.ios.release}</A>
              <A to={`helper-app/releases/android-${helper.android.release}`}>Android release {helper.android.release}</A>
            </div>
          </Panel>
          <Panel className="pf" title={<A to="admin-web">Admin web</A>} end={<Badge>browser SDK</Badge>}>
            <div className="split">
              <div>
                <span className="lab">Web · staff</span>
                <div className="big" style={{ color: 'var(--blue)' }}>{admin.staffSessions}</div>
                <span className="d">staff sessions with activity</span>
              </div>
              <div>
                <span className="lab">Web · errors</span>
                <div className="big orange">{admin.errors}</div>
                <span className="d">errors in {admin.groups} groups</span>
              </div>
            </div>
            <span className="d" style={{ marginTop: 8 }}>
              Error-free sessions and LCP p75 come from the browser SDK's web vitals, joined to the backend's traces.
            </span>
          </Panel>
          <Panel className="pf" title={<A to="endpoints">Backend API</A>} end="Mimir">
            <div className="split">
              <div>
                <span className="lab">API · production</span>
                <div className="big">{api.requests}</div>
                <span className="d">requests · {api.perMin} per min</span>
              </div>
              <div>
                <span className="lab">API</span>
                <div className="big orange">{api.fiveXX}</div>
                <span className="d">
                  <a href={href(exploreHref('loki', '{service_name="tendlo-api"} | json | status >= 500'))}>HTTP 5xx</a>
                </span>
              </div>
            </div>
          </Panel>
        </div>
      </Section>

      <Section title="Needs attention" sub="open problems in the last 24 hours: failed jobs, fatal app errors, requests over 10 s, pay to check">
        <Panel>
          <table className="t">
            <thead>
              <tr>
                <th />
                <th>What</th>
                <th>Where</th>
                <th>Since</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {attention.map((a) => {
                const to = a.to === 'trace' ? traceLink : a.to;
                return (
                  <tr key={a.what} className="click" onClick={() => go(to)}>
                    <td className="dotc"><Dot tone="orange" /></td>
                    <td className="ellip" style={{ width: '58%' }}><A to={to}>{a.what}</A></td>
                    <td>{a.where}</td>
                    <td>{a.since}</td>
                    <td><Badge tone="orange">{a.tag}</Badge></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Panel>
      </Section>
    </div>
  );
}
