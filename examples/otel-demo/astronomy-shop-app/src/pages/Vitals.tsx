// Vitals across sessions: web vitals (browser.web_vital, rated by the web SDK) and mobile
// vitals (app start, TTID, slow and frozen frames, stalls; docs/specs/mobile-vitals.md).
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { PluginPage } from '@grafana/runtime';
import { useStyles2, useTheme2 } from '@grafana/ui';

import { type Dist, type VitalsAnswer, type WebVital, get, query } from '../api';
import { ErrorAlert, FilterSelect, Loading, Tile, Toolbar, Truncated, styles, useFacets } from '../components/common';
import { duration } from '../format';
import { msRange, useLoad, useTimeRange } from '../hooks';

/** CLS has no unit; the other web vitals are milliseconds. */
export const vitalValue = (name: string, v: number) => (name === 'cls' ? v.toFixed(3) : duration(v));

export function VitalsPage({ params }: { params: URLSearchParams }) {
  const s = useStyles2(styles);
  const [range, setRange] = useTimeRange(params);
  const project = params.get('project') ?? '';
  const service = params.get('service') ?? '';
  const facets = useFacets(range);
  const path = `/vitals${query({ ...msRange(range), project, service })}`;
  const { data, error, loading } = useLoad(path, (signal) => get<VitalsAnswer>(path, signal));
  const m = data?.mobile;
  const hasMobile = !!m && (m.app_start.length > 0 || m.ttid_ms.count > 0 || m.frames.total > 0 || m.stalls.count > 0);

  return (
    <PluginPage subTitle="Is the shop fast for shoppers? Web vitals of the web shop (Google's good, needs improvement, poor) and app start, screen display and jank of the mobile app.">
      <Toolbar range={range} onRange={setRange}>
        <FilterSelect label="Project" param="project" value={project} options={facets.projects} />
        <FilterSelect label="Service" param="service" value={service} options={facets.services} />
      </Toolbar>
      <ErrorAlert title="Vitals could not be read" error={error} />
      <Truncated show={data?.truncated} what="the summary (newest 5000 records of each kind)" />
      {loading && !data && <Loading what="vitals" />}
      {data && (
        <>
          <div className={s.section} data-testid="web-vitals">
            <h3>Web vitals</h3>
            {data.web.length === 0 ? (
              <p className={s.muted}>No web vital in this range.</p>
            ) : (
              <>
                <div className={s.tiles}>
                  {data.web.map((v) => (
                    <WebTile key={v.name} v={v} />
                  ))}
                </div>
                <WebTable rows={data.web_by_service} />
              </>
            )}
          </div>
          <div className={s.section} data-testid="mobile-vitals">
            <h3>Mobile vitals</h3>
            {!hasMobile || !m ? (
              <p className={s.muted}>No mobile vital in this range.</p>
            ) : (
              <>
                <div className={s.tiles}>
                  {m.app_start.map((a) => (
                    <Tile key={a.name} label={`App start, ${a.name} (p75)`} value={duration(a.dist.p75)} sub={`p50 ${duration(a.dist.p50)} · ${a.dist.count} starts`} />
                  ))}
                  {m.ttid_ms.count > 0 && (
                    <Tile label="Time to initial display (p75)" value={duration(m.ttid_ms.p75)} sub={`p50 ${duration(m.ttid_ms.p50)} · ${m.ttid_ms.count} screens`} />
                  )}
                  {m.frames.total > 0 && (
                    <Tile
                      label="Slow frames"
                      value={`${(m.frames.slow_ratio * 100).toFixed(1)}%`}
                      sub={`${(m.frames.frozen_ratio * 100).toFixed(2)}% frozen · ${m.frames.total} frames`}
                      tone={m.frames.slow_ratio > 0.1 ? 'warning' : 'success'}
                    />
                  )}
                  <Tile label="Stalls" value={m.stalls.count} sub={`${duration(m.stalls.total_ms)} in all, longest ${duration(m.stalls.longest_ms)}`} tone={m.stalls.count ? 'warning' : 'success'} />
                </div>
                {m.screens.length > 0 && (
                  <table className={s.table}>
                    <thead>
                      <tr>
                        <th>Screen</th>
                        <DistHead />
                      </tr>
                    </thead>
                    <tbody>
                      {m.screens.map((x) => (
                        <tr key={x.name}>
                          <td>{x.name}</td>
                          <DistCells d={x.dist} fmt={duration} />
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
          </div>
        </>
      )}
    </PluginPage>
  );
}

function WebTile({ v }: { v: WebVital }) {
  const s = useStyles2(styles);
  return (
    <div className={s.tile}>
      <div className={s.tileLabel}>{v.name.toUpperCase()} (p75)</div>
      <div className={s.tileValue}>{vitalValue(v.name, v.dist.p75)}</div>
      <RatingBar v={v} />
      <div className={s.tileLabel}>
        {v.dist.count} samples · {Math.round((v.good / Math.max(v.dist.count, 1)) * 100)}% good
      </div>
    </div>
  );
}

/** Good, needs improvement and poor shares as one bar. */
function RatingBar({ v }: { v: WebVital }) {
  const theme = useTheme2();
  const r = useStyles2(ratingStyles);
  const total = v.good + v.needs_improvement + v.poor;
  if (total === 0) {
    return null;
  }
  return (
    <div className={r.bar} title={`${v.good} good, ${v.needs_improvement} need improvement, ${v.poor} poor`}>
      <div style={{ width: `${(v.good / total) * 100}%`, background: theme.colors.success.main }} />
      <div style={{ width: `${(v.needs_improvement / total) * 100}%`, background: theme.colors.warning.main }} />
      <div style={{ width: `${(v.poor / total) * 100}%`, background: theme.colors.error.main }} />
    </div>
  );
}

function WebTable({ rows }: { rows: WebVital[] }) {
  const s = useStyles2(styles);
  return (
    <table className={s.table}>
      <thead>
        <tr>
          <th>Service</th>
          <th>Vital</th>
          <DistHead />
          <th>Ratings</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((v) => (
          <tr key={`${v.service}/${v.name}`}>
            <td>{v.service}</td>
            <td>{v.name.toUpperCase()}</td>
            <DistCells d={v.dist} fmt={(x) => vitalValue(v.name, x)} />
            <td style={{ minWidth: 120 }}>
              <RatingBar v={v} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DistHead() {
  return (
    <>
      <th className="num">Samples</th>
      <th className="num">p50</th>
      <th className="num">p75</th>
      <th className="num">p90</th>
      <th className="num">Max</th>
    </>
  );
}

function DistCells({ d, fmt }: { d: Dist; fmt: (v: number) => string }) {
  return (
    <>
      <td className="num">{d.count}</td>
      <td className="num">{fmt(d.p50)}</td>
      <td className="num">{fmt(d.p75)}</td>
      <td className="num">{fmt(d.p90)}</td>
      <td className="num">{fmt(d.max)}</td>
    </>
  );
}

const ratingStyles = (theme: GrafanaTheme2) => ({
  bar: css({ display: 'flex', height: 6, borderRadius: 3, overflow: 'hidden', margin: theme.spacing(0.5, 0) }),
});
