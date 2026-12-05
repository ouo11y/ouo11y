import { useState } from 'react';
import { LEVEL_TEXT, REALM_FILE, holdersAt } from '../../synthetic/access';
import { go, type Route } from '../../router';
import { PageHeader, Panel, useClearance } from '../../ui';
import { LevelBadge, Pending, levelName, requestHref } from './clearance';

// Request escalation: how to get a higher level. Every lock chip opens this page with the level and
// what was locked. A static demo: the form shows a confirmation and sends nothing.

export function Request({ route }: { route: Route }) {
  const have = useClearance();
  const q = route.query;
  const asked = Number((q.get('level') ?? '').replace('c', ''));
  const level = asked >= 2 && asked <= 5 ? asked : Math.min(5, have + 1);
  const what = q.get('what') ?? '';
  const l = LEVEL_TEXT[level - 1]!;
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('30');
  const [sent, setSent] = useState<string | null>(null);
  return (
    <div className="page">
      <PageHeader title="Request escalation" time={false} sub="Ask for a higher clearance. One path today: a reviewed PR that adds the level's group to you." />
      <Panel title="What you asked to see">
        <div className="bigline">
          {what || 'a higher level'} <LevelBadge level={level} lock />
        </div>
        <div className="frow2">
          <span className="muted">Level to ask for:</span>
          <span className="seg">
            {[2, 3, 4, 5].map((n) => (
              <button key={n} className={n === level ? 'on' : ''} onClick={() => { setSent(null); go(requestHref(n, what || undefined)); }}>c{n} {levelName(n)}</button>
            ))}
          </span>
        </div>
        {have >= level ? (
          <div className="ok-box"><b>You already hold c{level} (you are c{have}).</b> If a page still shows a lock, your ID token predates the change: sign out and in again.</div>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            You are <LevelBadge level={have} />. {levelName(level)} needs <code>clearance-c{level}</code> in your identity-provider groups.
          </p>
        )}
      </Panel>
      <div className="two">
        <Panel title="Path 1 · Request with approval (PR)" sub="built: the only path today">
          <table className="t">
            <tbody>
              <tr><th>Level</th><td><LevelBadge level={level} /></td></tr>
              <tr><th>Unlocks</th><td className="wrap">{l.unlocks}</td></tr>
              <tr><th>Held by now</th><td>{holdersAt(level)} at c{level} · {[2, 3, 4, 5].filter((n) => n >= level).reduce((n, x) => n + holdersAt(x), 0)} with c{level} or higher</td></tr>
              <tr><th>Approvers</th><td className="wrap">{l.howTo.replace(/^a PR to users-tendlo.yaml, /, '')}</td></tr>
              <tr><th>Duration</th><td>until a PR removes it, or the expiry you ask for</td></tr>
              <tr><th>Reason</th><td className="wrap">in the request: what you need to see and why{what ? ` (“${what}”)` : ''}</td></tr>
            </tbody>
          </table>
          <ol className="steps">
            <li>In <code>{REALM_FILE}</code>, add <code>clearance-c{level}</code> to your <code>groups:</code> line (a level includes the ones below it).</li>
            <li>Open the PR with the reason. An approver reviews it.</li>
            <li>On merge, the identity provider is re-applied.</li>
            <li>Sign out and in again: your new ID token carries the group; the pill in the header shows the new level.</li>
          </ol>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              setSent(`c${level} for ${days} days`);
            }}
          >
            <label htmlFor="reason">Or ask here: why do you need c{level}?</label>
            <textarea id="reason" placeholder={what ? `To see ${what} while …` : 'What you need to see and why'} value={reason} onChange={(e) => setReason(e.target.value)} />
            <label htmlFor="days">For how long</label>
            <select id="days" value={days} onChange={(e) => setDays(e.target.value)}>
              <option value="1">1 day</option>
              <option value="7">7 days</option>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
            </select>{' '}
            <button className="btn primary" type="submit" disabled={!reason.trim() || have >= level}>Open the request</button>
          </form>
          {sent && (
            <div className="ok-box">
              <b>Request drafted: {sent}.</b> In the real app this opens the PR for the approvers. This is a static demo: nothing was sent, and your level stays c{have}. Use the clearance switch in the header to try another level.
            </div>
          )}
        </Panel>
        <Panel title="Path 2 · Break-glass (on call)">
          <Pending what="Break-glass">Source: an on-call workflow with level, expiry and reason that posts to the team channel and opens a review issue, and removes the level at expiry. Not built: the Grafana break-glass admin login has no ID token and is c1, so it unlocks nothing here.</Pending>
        </Panel>
      </div>
    </div>
  );
}
