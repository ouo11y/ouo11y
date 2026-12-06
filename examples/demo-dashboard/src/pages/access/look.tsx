import { useEffect, useRef, useState, type ReactNode } from 'react';
import { css, cx } from '@emotion/css';
import { FieldType, LoadingState, getDefaultTimeRange, toDataFrame, type GrafanaTheme2, type PanelData } from '@grafana/data';
import { PanelRenderer } from '@grafana/runtime';
import { Icon, Pagination, useStyles2 } from '@grafana/ui';

// The look of the People, Access & clearance, Settings and Sessions pages: Grafana's own theme, as
// the real app draws its pages (stat tiles with a coloured top edge, bordered sections with a 16 px
// title, tables with small uppercase headers). One wrapper styles everything inside it, so the
// pages keep plain markup: <Look>, <Sect>, <table className="t">, <Tiles>/<Tile>.

const getStyles = (theme: GrafanaTheme2) => {
  const c = theme.colors;
  const small = { fontSize: theme.typography.bodySmall.fontSize, lineHeight: theme.typography.bodySmall.lineHeight } as const;
  const mono = { fontFamily: theme.typography.fontFamilyMonospace, ...small } as const;
  return {
    // '&&' doubles the class, so these win over the shared styles.css rules of the same shape.
    root: css({ '&&': {
      display: 'flex',
      flexDirection: 'column',
      gap: theme.spacing(2),
      fontSize: theme.typography.body.fontSize,
      lineHeight: theme.typography.body.lineHeight,
      color: c.text.primary,
      'a': { color: c.text.link },
      '.mono': mono,
      '.muted': { color: c.text.secondary },
      '.strong': { color: c.text.maxContrast },
      '.red': { color: c.error.text },
      '.orange': { color: c.warning.text },
      '.green': { color: c.success.text },

      // Stat tiles
      '.jt-tiles': { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: theme.spacing(1.5) },
      '.jt-tile': {
        background: c.background.primary,
        border: `1px solid ${c.border.weak}`,
        borderTop: `3px solid ${c.border.medium}`,
        borderRadius: theme.shape.radius.default,
        padding: theme.spacing(1.25, 1.5),
        minWidth: 0,
      },
      '.jt-tile.blue': { borderTopColor: c.primary.main },
      '.jt-tile.green': { borderTopColor: c.success.main },
      '.jt-tile.orange': { borderTopColor: c.warning.main },
      '.jt-tile.red': { borderTopColor: c.error.main },
      '.jt-l': { ...small, color: c.text.secondary, textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: theme.spacing(0.75) },
      '.jt-v': { fontSize: 28, fontWeight: theme.typography.fontWeightMedium, lineHeight: '36px', color: c.text.primary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      '.jt-d': { ...small, color: c.text.secondary },
      '.jt-live': { width: 8, height: 8, borderRadius: '50%', background: c.success.main, display: 'inline-block' },

      // A line under the tiles: "ⓘ The demo holds …"
      '.jnote': { ...small, margin: 0, color: c.text.secondary, display: 'flex', alignItems: 'center', gap: theme.spacing(0.5) },

      // Sections
      '.jsec': { background: c.background.primary, border: `1px solid ${c.border.weak}`, borderRadius: theme.shape.radius.default, padding: theme.spacing(2), minWidth: 0 },
      '.jsec-h': { display: 'flex', alignItems: 'baseline', gap: theme.spacing(1), marginBottom: theme.spacing(1.5), flexWrap: 'wrap' },
      '.jsec-h h3': { margin: 0, fontSize: 16, fontWeight: theme.typography.fontWeightRegular, lineHeight: 1.1, color: c.text.primary },
      '.jsec-h .sub': { ...small, color: c.text.secondary },
      '.jsec-h .end': { marginLeft: 'auto' },
      '.jsec > p, .jsec > ul': { margin: theme.spacing(1, 0, 0) },
      '.two': { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: theme.spacing(2) },
      '.h6': { ...small, fontWeight: theme.typography.fontWeightMedium, color: c.text.secondary, margin: theme.spacing(0, 0, 0.5) },

      // Tables: the app's own (small uppercase headers) and Grafana's plain striped one
      'table.t': { width: '100%', borderCollapse: 'collapse' },
      'table.t th': { ...small, textAlign: 'left', fontWeight: theme.typography.fontWeightMedium, color: c.text.secondary, textTransform: 'uppercase', padding: theme.spacing(1, 1.5), borderBottom: `1px solid ${c.border.weak}`, whiteSpace: 'nowrap' },
      'table.t td': { padding: theme.spacing(1, 1.5), borderBottom: `1px solid ${c.border.weak}`, whiteSpace: 'nowrap' },
      'table.t.dense th, table.t.dense td': { padding: theme.spacing(0.75, 1) },
      'table.t td.mono': mono,
      'table.t td.small': small,
      'table.t th.num, table.t td.num': { textAlign: 'right' },
      'table.t td.wrap': { whiteSpace: 'normal' },
      'table.t td.ellip': { maxWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' },
      'table.t tr.click': { cursor: 'pointer' },
      'table.t tr.click:hover td': { background: c.action.hover },
      'table.t tr.sub td': { ...small, color: c.text.secondary, whiteSpace: 'normal', paddingTop: 0 },
      'table.plain': { width: '100%', borderCollapse: 'collapse' },
      'table.plain th, table.plain td': { padding: theme.spacing(0.5, 1), lineHeight: '30px', textAlign: 'left', verticalAlign: 'top' },
      'table.plain th': { fontWeight: theme.typography.fontWeightMedium },
      'table.plain tbody tr:nth-child(odd)': { background: c.emphasize(c.background.primary, 0.03) },
      'table.plain td.wrap': { lineHeight: theme.typography.body.lineHeight, paddingTop: 8, paddingBottom: 8 },
      'code': { ...mono, lineHeight: 1.15, background: c.background.primary, border: `1px solid ${c.border.medium}`, borderRadius: theme.shape.radius.default, padding: '2px 5px', whiteSpace: 'nowrap' },
      '.pill': { ...small, display: 'inline-block', background: c.background.secondary, border: `1px solid ${c.border.weak}`, borderRadius: theme.shape.radius.pill, padding: theme.spacing(0, 0.75), marginRight: theme.spacing(0.75), whiteSpace: 'nowrap' },
      '.zero': { ...small, color: c.text.secondary },
      '.empty': { color: c.text.secondary, padding: theme.spacing(3) },
      '.jpager': { ...small, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: theme.spacing(1), color: c.text.secondary, marginTop: theme.spacing(1) },
      '.jcount': { ...small, color: c.text.secondary, margin: theme.spacing(0, 0, 1) },

      // "Not wired" lines and footers
      '.pending': { color: c.text.secondary, display: 'flex', gap: theme.spacing(0.5), alignItems: 'flex-start', margin: theme.spacing(1, 0, 0) },
      '.pending b': { fontWeight: theme.typography.fontWeightMedium, color: c.text.primary },
      '.foot': { ...small, color: c.text.secondary, margin: 0 },
      '.needs': { border: `1px solid ${c.info.border}`, background: c.info.transparent, borderRadius: theme.shape.radius.default, padding: theme.spacing(1, 1.5), margin: theme.spacing(1, 0) },
      '.needs b': { fontWeight: theme.typography.fontWeightMedium, marginRight: theme.spacing(0.5) },
      'a.lockchip:hover': { textDecoration: 'none', filter: 'brightness(1.2)' },
      'ol.steps': { paddingLeft: theme.spacing(2.5), margin: theme.spacing(1, 0) },
      // The Sessions filter box: label, buttons, inputs per row
      '.sfilters': { background: c.background.secondary, border: `1px solid ${c.border.weak}`, borderRadius: theme.shape.radius.default, padding: theme.spacing(1.5), display: 'flex', flexDirection: 'column', gap: theme.spacing(1), marginBottom: theme.spacing(1) },
      '.sfrow': { display: 'flex', alignItems: 'center', gap: theme.spacing(1.5), flexWrap: 'wrap' },
      '.sk': { ...small, width: 56, fontWeight: theme.typography.fontWeightMedium, color: c.text.secondary, textTransform: 'uppercase' },
      '.stog': { display: 'inline-flex', alignItems: 'center', gap: theme.spacing(1), cursor: 'pointer' },
      '.sdot': { width: 8, height: 8, borderRadius: '50%', background: c.success.main, display: 'inline-block', marginRight: theme.spacing(0.75) },
      '.sdot.red': { background: c.error.main },
      '.frow2': { display: 'flex', alignItems: 'center', gap: theme.spacing(1.5), flexWrap: 'wrap', marginBottom: theme.spacing(1.5) },
    } }),
  };
};

/** The page wrapper: Grafana's theme for everything inside. */
export function Look({ children, className }: { children: ReactNode; className?: string }) {
  const s = useStyles2(getStyles);
  return <div className={cx('page', s.root, className)}>{children}</div>;
}

/** A section: the bordered box with a 16 px title, a small grey subtitle and something at the right. */
export function Sect({ title, sub, tag, end, children, className }: { title?: ReactNode; sub?: ReactNode; tag?: ReactNode; end?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <section className={cx('jsec', className)}>
      {(title || sub || tag || end) && (
        <div className="jsec-h">
          <h3>{title}</h3>
          {sub && <span className="sub">{sub}</span>}
          {tag}
          {end && <span className="end">{end}</span>}
        </div>
      )}
      {children}
    </section>
  );
}

/** "ⓘ text": a small grey line, as under the tiles. */
export const Note = ({ children }: { children: ReactNode }) => (
  <p className="jnote">
    <Icon name="info-circle" size="sm" />
    <span>{children}</span>
  </p>
);

/** A link that leaves the page (Explore, Sentry): the text and Grafana's external-link icon. */
export const Ext = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
    {children}
    <Icon name="external-link-alt" size="sm" />
  </a>
);

/** Pages through rows `size` at a time with Grafana's pager. */
export function usePages<T>(rows: T[], size: number) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(page, pages);
  const from = (p - 1) * size;
  const shown = rows.slice(from, from + size);
  const range = `${rows.length ? from + 1 : 0}–${Math.min(rows.length, from + size)} of ${rows.length.toLocaleString('en-US')}`;
  const pager =
    pages > 1 ? (
      <div className="jpager">
        <span>{range}</span>
        <Pagination currentPage={p} numberOfPages={pages} onNavigate={setPage} hideWhenSinglePage />
      </div>
    ) : null;
  return { shown, range, pager, reset: () => setPage(1) };
}

/** Grafana's own bar chart (the barchart panel), as the real app draws requests per day and hour. */
export function Bars({ labels, values, name = 'Requests', height = 140 }: { labels: string[]; values: number[]; name?: string; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const data: PanelData = {
    state: LoadingState.Done,
    timeRange: getDefaultTimeRange(),
    series: [toDataFrame({ fields: [{ name: 'x', type: FieldType.string, values: labels }, { name, type: FieldType.number, values }] })],
  };
  return (
    <div ref={ref} style={{ height }}>
      {width > 0 && (
        <PanelRenderer
          pluginId="barchart"
          title=""
          width={width}
          height={height}
          data={data}
          options={{ orientation: 'vertical', xTickLabelRotation: 0, xTickLabelSpacing: 0, showValue: 'never', stacking: 'none', groupWidth: 0.7, barWidth: 0.97, barRadius: 0, fullHighlight: false, tooltip: { mode: 'single', sort: 'none' }, legend: { showLegend: false, displayMode: 'list', placement: 'bottom', calcs: [] } }}
          fieldConfig={{ defaults: { color: { mode: 'fixed', fixedColor: '#3d71d9' }, custom: { fillOpacity: 100, lineWidth: 0, gradientMode: 'none', axisBorderShow: false } }, overrides: [] }}
        />
      )}
    </div>
  );
}
