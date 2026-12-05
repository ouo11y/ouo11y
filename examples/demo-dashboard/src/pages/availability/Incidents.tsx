import { DAY, NOW, day } from '../../synthetic/core';
import { INCIDENTS, QUARTER, RECORD_FROM, inQuarter, quarterMinutes, quarters } from '../../synthetic/availability';
import { PageHeader, Panel } from '../../ui';
import { CategoryChart, Kpi, Kpis, TimeChart } from '../kit-apps';
import { IncidentTable, SubNav, when } from './parts';

export function Incidents() {
  const soFar = (NOW - QUARTER.from) / 60_000;
  const met = inQuarter.filter((r) => r.rtoMet);
  const missed = inQuarter.filter((r) => !r.rtoMet);
  const mins = inQuarter.map((r) => r.down).sort((a, b) => a - b);
  const mean = mins.length ? Math.round(mins.reduce((a, b) => a + b, 0) / mins.length) : null;
  const median = mins.length ? mins[Math.floor(mins.length / 2)]! : null;
  const counted = INCIDENTS.filter((r) => !r.holiday);
  const byDay = new Map<number, number>();
  for (const r of counted) {
    const k = Math.floor((r.start - RECORD_FROM) / DAY);
    byDay.set(k, (byDay.get(k) ?? 0) + r.down);
  }
  const points = Array.from({ length: Math.floor((NOW - RECORD_FROM) / DAY) + 1 }, (_, i) => ({ t: RECORD_FROM + i * DAY, v: byDay.get(i) ?? 0 }));
  const worst = [...counted].sort((a, b) => b.down - a.down)[0]!;
  return (
    <div className="page">
      <PageHeader
        time={false}
        right={<span className="tp">◷ since {day(RECORD_FROM)} · this quarter</span>}
        title="Incidents & RTO"
        sub="How often has Tendlo been down, how fast did it recover, and is recovery proven? Hard down = helpers could not use the API at all."
      />
      <SubNav at="incidents" />
      <Panel title={`This quarter, ${QUARTER.label}`} end={`${day(QUARTER.from)} to ${when(NOW)}`}>
        <Kpis>
          <Kpi label={`Hard down, ${QUARTER.label} so far`} value={`${quarterMinutes} min`} sub={<>{(100 * (1 - quarterMinutes / soFar)).toFixed(3)} % of the quarter so far · a 99.95 % quarter allows {QUARTER.allowed9995} min</>} />
          <Kpi label={`Hard-down windows, ${QUARTER.label}`} value={String(inQuarter.length)} sub={`${quarters[0]!.label}: ${quarters[0]!.windows} · planned ones included`} />
          <Kpi label="Time to recover" value={mean === null ? '–' : `${mean} min mean`} sub={median === null ? 'no window this quarter' : `median ${median} min · RTO goal 5 min`} />
          <Kpi label="RTO 5 min met" value={`${met.length} of ${inQuarter.length}`} sub={missed.length ? `missed: ${missed.map((r) => `${day(r.start)} (${r.down} min)`).join(', ')}` : 'none missed'} />
        </Kpis>
        <p className="muted small">
          Hard down = the API took no writes at all (Postgres, 5-minute resolution) or the probe found no ready API instance. Postgres sees whole 5-minute buckets
          only: a 2-minute outage reads as 5, a partial one (some writes still landing) not at all.
        </p>
      </Panel>
      <Panel title="Hard-down minutes per quarter vs budget" end="Postgres, holidays not counted">
        <CategoryChart
          height={170}
          bars={quarters.map((q) => ({ label: `${q.label}${q.part ? '*' : ''}`, v: q.minutes }))}
          lines={[{ v: 66, text: '99.95 % quarter (66 min)' }, { v: 132, text: '99.9 % quarter (132 min)' }]}
        />
        <p className="muted small">Dashed lines: a 99.95 % quarter allows 66 minutes, a 99.9 % quarter 132. * part of a quarter: the record starts {day(RECORD_FROM)}, and this quarter is still running.</p>
      </Panel>
      <Panel title="Timeline: hard-down minutes per day" end={`${day(RECORD_FROM)} to ${day(NOW)} · ${counted.reduce((n, r) => n + r.down, 0)} min in ${counted.length} windows`}>
        <TimeChart bars series={[{ name: 'hard-down minutes', color: 'var(--red)', points }]} fmt={(v) => `${v} min`} min={0} />
        <p className="muted small">Longest: {day(worst.start)}, {worst.down} min ({worst.cause}).</p>
      </Panel>
      <Panel title="Incidents" end={`${INCIDENTS.length} windows since ${day(RECORD_FROM)}`}>
        <IncidentTable />
        <p className="muted small">
          Zero writes: 5-minute buckets in which nothing was written to visits, signatures, reports or notifications while each of the four previous same weekdays had 10
          or more writes then (“usual” is the fewest of the four). Probe: bad minutes of the platform SLI. A row with both saw the same window twice.
        </p>
      </Panel>
      <Panel title="Recovery: RTO, RPO and backups" end="from the backup exporter">
        <Kpis>
          <Kpi label="Last full backup" value={when(NOW - 9 * 3_600_000)} sub="nightly, 01:00 · 14.2 GB" />
          <Kpi label="RPO (WAL archive lag)" value="38 s" sub="goal under 5 min" />
          <Kpi label="Last restore test" value={day(NOW - 6 * DAY)} sub="restored and checked in 21 min · weekly" />
        </Kpis>
      </Panel>
    </div>
  );
}
