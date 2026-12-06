import { COMPANY, n0 } from '../../model/core';
import { ALERTS } from '../../model/alerts';
import { ROUTES, apiOf } from '../../model/features';
import { FLOWS, flowState, type FlowState } from '../../model/flows';
import { A, go } from '../../router';
import { BPanel, Badge, Dot, Page, Spark, Tile, Tiles, alertHref, flowHref, routeTracesHref, type Tone } from './parts';

const toneOf = (s: FlowState): Tone => (s.health === 'broken' ? 'red' : s.health === 'watch' ? 'orange' : s.health === 'healthy' ? 'green' : 'grey');

export function Flows() {
  const rows = FLOWS.map((f) => ({ f, s: flowState(f.id) }));
  const broken = rows.filter((r) => r.s.health === 'broken');
  const watch = rows.filter((r) => r.s.health === 'watch');
  const firing = ALERTS.filter((a) => a.state === 'firing').length;
  const api = apiOf(ROUTES.filter((r) => r.flow));
  const slow = api.slowest;

  return (
    <Page title="Flows" sub={`${COMPANY}'s nine critical business flows in money-chain order: is each one turning work into money, and where is it losing it?`}>
      <Tiles>
        <Tile label="Flows broken" value={`${broken.length} of ${FLOWS.length}`} vtone="red">{broken.map((r) => r.f.id).join(' · ')}</Tile>
        <Tile label="Flows to watch" value={watch.length} vtone={watch.length ? 'orange' : undefined}>{watch.map((r) => r.f.id).join(' · ') || 'none'}</Tile>
        <Tile label="Business alerts firing" value={firing}><A to="business-alerts">of {ALERTS.length} rules →</A></Tile>
        <Tile label="Backend calls in the flows" value={n0(api.calls)}>last 24 hours · {((api.c4 / api.calls) * 100).toFixed(1)} % 4xx</Tile>
        <Tile label="5xx in the flows" value={api.c5} vtone={api.c5 ? 'orange' : undefined}>
          {slow && <>slowest p95 {(slow.p95 / 1000).toFixed(1)} s: <A to={routeTracesHref(slow)}>{slow.key}</A></>}
        </Tile>
      </Tiles>

      <BPanel title="Flows" sub="business numbers: the last full month unless the row says so · traffic: last 24 hours">
        <table className="bt">
          <thead>
            <tr>
              <th style={{ width: 18 }} />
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
                <td className="dotc"><Dot tone={toneOf(s)} /></td>
                <td style={{ width: '30%' }}>
                  <A to={flowHref(f.id)}>{f.id} {f.title}</A>
                  <span className="s muted">{f.question}</span>
                </td>
                <td className="s" style={{ width: '14%' }}>{f.path}</td>
                <td style={{ width: '16%' }}>
                  <b>{f.now.v}</b> <span className="s" style={{ display: 'inline' }}>{f.now.unit}</span>
                  <span className="s">{f.now.sub}</span>
                </td>
                <td>
                  <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                    <A to={`features?flow=${f.id}`}>{s.features.length} features</A>
                    {s.broken > 0 && <Badge tone="red">{s.broken} broken</Badge>}
                    {s.watch > 0 && <Badge tone="orange">{s.watch} watch</Badge>}
                  </span>
                  {s.firing.length === 1 ? (
                    <span className="s"><A to={alertHref(s.firing[0]!.n)} className="red plain">● {s.firing[0]!.name}</A></span>
                  ) : s.firing.length > 1 ? (
                    <span className="s"><A to={alertHref(s.firing[0]!.n)} className="red plain">● {s.firing.length} alerts firing</A></span>
                  ) : (
                    <span className="s muted">no alert firing</span>
                  )}
                </td>
                <td className="num">
                  {n0(s.api.calls)}
                  {s.api.calls > 0 && s.api.c4 / s.api.calls > 0.05 && <span className="s orange">{((s.api.c4 / s.api.calls) * 100).toFixed(1)} % 4xx</span>}
                </td>
                <td>{s.api.calls > 0 && <Spark values={s.api.perDay} />}</td>
                <td>{f.sixMonths ? <Spark values={f.sixMonths.map((v) => v - Math.min(...f.sixMonths!) * 0.6)} /> : <span className="s muted">no monthly series</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="legend">
          <span><Dot tone="red" small /> a feature in the flow has a broken outcome or a business alert fires</span>
          <span><Dot tone="orange" small /> watch</span>
          <span><Dot tone="green" small /> healthy</span>
          <span><Dot tone="grey" small /> no business alert reads the flow yet</span>
        </div>
      </BPanel>
      <div className="foot">Business numbers: the production database (read-only replica), cached 5 minutes. Traffic: the backend's request metrics in Mimir. Every number on this page is synthetic.</div>
    </Page>
  );
}
