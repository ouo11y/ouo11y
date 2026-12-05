import { COMPANY, n0 } from '../../synthetic/core';
import { ALERTS } from '../../synthetic/alerts';
import { ROUTES, apiOf } from '../../synthetic/features';
import { FLOWS, flowState, type FlowState } from '../../synthetic/flows';
import { A, go } from '../../router';
import { Badge, Dot, PageHeader, type Tone } from '../../ui';
import { BPanel, Spark, Stat, Stats, alertHref, flowHref } from './parts';

const toneOf = (s: FlowState): Tone => (s.health === 'broken' ? 'red' : s.health === 'watch' ? 'orange' : s.health === 'healthy' ? 'green' : 'grey');

export function Flows() {
  const rows = FLOWS.map((f) => ({ f, s: flowState(f.id) }));
  const broken = rows.filter((r) => r.s.health === 'broken');
  const watch = rows.filter((r) => r.s.health === 'watch');
  const firing = ALERTS.filter((a) => a.state === 'firing').length;
  const api = apiOf(ROUTES.filter((r) => r.flow));
  const slow = api.slowest;

  return (
    <div className="page">
      <PageHeader title="Flows" sub={`${COMPANY}'s nine critical business flows in money-chain order: is each one turning work into money, and where is it losing it?`} />
      <Stats>
        <Stat label="Flows broken" value={`${broken.length} of ${FLOWS.length}`} vtone="red">{broken.map((r) => r.f.id).join(' · ')}</Stat>
        <Stat label="Flows to watch" value={watch.length} vtone={watch.length ? 'orange' : undefined}>{watch.map((r) => r.f.id).join(' · ') || 'none'}</Stat>
        <Stat label="Business alerts firing" value={firing}><A to="business-alerts">of {ALERTS.length} rules →</A></Stat>
        <Stat label="Backend calls in the flows" value={n0(api.calls)}>last 24 hours · {((api.c4 / api.calls) * 100).toFixed(1)} % 4xx</Stat>
        <Stat label="5xx in the flows" value={api.c5} vtone={api.c5 ? 'orange' : undefined}>{slow && <>slowest p95 {(slow.p95 / 1000).toFixed(1)} s: {slow.key}</>}</Stat>
      </Stats>

      <BPanel title="Flows" sub="business numbers: the last full month unless the row says so · traffic: last 24 hours">
        <table className="t tall">
          <thead>
            <tr>
              <th />
              <th>Flow</th>
              <th>Path</th>
              <th>Now</th>
              <th>Features · alerts</th>
              <th className="num">Calls</th>
              <th>Per day</th>
              <th>6 months</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ f, s }) => (
              <tr key={f.id} className="click" onClick={() => go(flowHref(f.id))}>
                <td className="dotc" style={{ paddingTop: 9 }}><Dot tone={toneOf(s)} /></td>
                <td style={{ width: '24%' }}>
                  <A to={flowHref(f.id)}>{f.id} {f.title}</A>
                  <span className="s2" style={{ fontSize: 11 }}>{f.question}</span>
                </td>
                <td style={{ width: '15%', fontSize: 11 }}>{f.path}</td>
                <td style={{ width: '17%' }}>
                  <b className="strong" style={{ fontWeight: 500 }}>{f.now.v}</b> <span className="muted">{f.now.unit}</span>
                  <span className="s2">{f.now.sub}</span>
                </td>
                <td>
                  <A to={`features?flow=${f.id}`}>{s.features.length} features</A>
                  <div style={{ display: 'flex', gap: 4, margin: '3px 0' }}>
                    {s.broken > 0 && <Badge tone="red">{s.broken} broken</Badge>}
                    {s.watch > 0 && <Badge tone="orange">{s.watch} watch</Badge>}
                  </div>
                  {s.firing.length === 1 ? (
                    <A to={alertHref(s.firing[0]!.n)} className="bad">● {s.firing[0]!.name}</A>
                  ) : s.firing.length > 1 ? (
                    <A to={alertHref(s.firing[0]!.n)} className="bad">● {s.firing.length} alerts firing</A>
                  ) : (
                    <span className="muted" style={{ fontSize: 10.5 }}>no alert firing</span>
                  )}
                </td>
                <td className="num">
                  {n0(s.api.calls)}
                  {s.api.calls > 0 && s.api.c4 / s.api.calls > 0.05 && <span className="s2 orange">{((s.api.c4 / s.api.calls) * 100).toFixed(1)} % 4xx</span>}
                </td>
                <td>{s.api.calls > 0 && <Spark values={s.api.perDay} wide />}</td>
                <td>{f.sixMonths ? <Spark values={f.sixMonths.map((v) => v - Math.min(...f.sixMonths!) * 0.6)} wide /> : <span className="muted" style={{ fontSize: 10.5 }}>no monthly series</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="legend">
          <span><Dot tone="red" /> a feature in the flow has a broken outcome or a business alert fires</span>
          <span><Dot tone="orange" /> watch</span>
          <span><Dot tone="green" /> healthy</span>
          <span><Dot tone="grey" /> no business alert reads the flow yet</span>
        </div>
      </BPanel>
      <div className="foot">
        Business numbers: the production database (read-only replica), cached 5 minutes. Traffic: the backend's request metrics in Mimir. Every number on this page is synthetic.
      </div>
    </div>
  );
}
