import { useState } from 'react';
import { Alert, Button, Field, RadioButtonGroup, Select, TextArea } from '@grafana/ui';
import { LEVEL_TEXT, REALM_FILE, holdersAt } from '../../model/access';
import { go, type Route } from '../../router';
import { PageHeader, useClearance } from '../../ui';
import { KeyValues, LevelBadge, Pending, levelName, requestHref } from './clearance';
import { Look, Sect } from './look';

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
    <Look>
      <PageHeader title="Request escalation" time={false} sub="Ask for a higher clearance. One path today: a reviewed PR that adds the level's group to you." />
      <Sect title="What you asked to see">
        <p style={{ margin: '0 0 12px', fontSize: 16, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {what || 'a higher level'} <LevelBadge level={level} lock />
        </p>
        <div className="frow2">
          <span className="muted">Level to ask for:</span>
          <RadioButtonGroup size="sm" value={level} onChange={(n) => { setSent(null); go(requestHref(n, what || undefined)); }} options={[2, 3, 4, 5].map((n) => ({ label: `c${n} ${levelName(n)}`, value: n }))} />
        </div>
        {have >= level ? (
          <Alert severity="success" title={`You already hold c${level} (you are c${have}).`}>If a page still shows a lock, your ID token predates the change: sign out and in again.</Alert>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            You are <LevelBadge level={have} />. {levelName(level)} needs <code>clearance-c{level}</code> in your identity-provider groups.
          </p>
        )}
      </Sect>
      <div className="two">
        <Sect title="Path 1 · Request with approval (PR)" sub="built: the only path today">
          <KeyValues
            rows={[
              ['Level', <LevelBadge key="l" level={level} />],
              ['Unlocks', l.unlocks],
              ['Held by now', `${holdersAt(level)} at c${level} · ${[2, 3, 4, 5].filter((n) => n >= level).reduce((n, x) => n + holdersAt(x), 0)} with c${level} or higher`],
              ['Approvers', l.howTo.replace(/^a PR to users-tendlo.yaml, /, '')],
              ['Duration', 'until a PR removes it, or the expiry you ask for'],
              ['Reason', `in the request: what you need to see and why${what ? ` (“${what}”)` : ''}`],
            ]}
          />
          <ol className="steps">
            <li>In <code>{REALM_FILE}</code>, add <code>clearance-c{level}</code> to your <code>groups:</code> line (a level includes the ones below it).</li>
            <li>Open the PR with the reason. An approver reviews it.</li>
            <li>On merge, the identity provider is re-applied.</li>
            <li>Sign out and in again: your new ID token carries the group; the pill in the header shows the new level.</li>
          </ol>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setSent(`c${level} for ${days} days`);
            }}
          >
            <Field label={`Or ask here: why do you need c${level}?`}>
              <TextArea id="reason" rows={3} placeholder={what ? `To see ${what} while …` : 'What you need to see and why'} value={reason} onChange={(e) => setReason(e.currentTarget.value)} />
            </Field>
            <Field label="For how long">
              <Select width={20} value={days} onChange={(v) => setDays(v.value!)} options={['1', '7', '30', '90'].map((d) => ({ label: `${d} day${d === '1' ? '' : 's'}`, value: d }))} />
            </Field>
            <Button type="submit" disabled={!reason.trim() || have >= level}>Open the request</Button>
          </form>
          {sent && (
            <Alert severity="success" title={`Request drafted: ${sent}.`} style={{ marginTop: 16 }}>
              In the real app this opens the PR for the approvers. This is a static demo: nothing was sent, and your level stays c{have}. Use the clearance pill in the header to try another level.
            </Alert>
          )}
        </Sect>
        <Sect title="Path 2 · Break-glass (on call)">
          <Pending what="Break-glass">Source: an on-call workflow with level, expiry and reason that posts to the team channel and opens a review issue, and removes the level at expiry. Not built: the Grafana break-glass admin login has no ID token and is c1, so it unlocks nothing here.</Pending>
        </Sect>
      </div>
    </Look>
  );
}
