// The pieces of the business pages (Overview, Flows): sections, the order chain's cards, the
// banner, verdict and tone badges, and the loader of GET /shop.
import { css, cx } from '@emotion/css';
import type { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Icon, TextLink, useStyles2 } from '@grafana/ui';
import type { ReactNode } from 'react';

import { get, query } from '../api';
import { appUrl, go, href, msRange, useLoad } from '../hooks';
import { type ChainStep, type ShopNumbers, type Tone, type Verdict } from '../shop';

export function useShop(range: TimeRange) {
  const path = `/shop${query(msRange(range))}`;
  return useLoad(path, (signal) => get<ShopNumbers>(path, signal));
}

export function Section({ title, sub, link, children }: { title: string; sub?: ReactNode; link?: { label: string; page: string }; children: ReactNode }) {
  const s = useStyles2(shopStyles);
  return (
    <section className={s.section}>
      <div className={s.sectionHead}>
        <div>
          <span className={s.sectionTitle}>{title}</span>
          {sub && <span className={s.sectionSub}>{sub}</span>}
        </div>
        {link && <TextLink href={href(appUrl(link.page))}>{link.label}</TextLink>}
      </div>
      {children}
    </section>
  );
}

export function Dot({ tone }: { tone: Tone }) {
  const s = useStyles2(shopStyles);
  return <span className={cx(s.dot, s[tone])} aria-label={tone} />;
}

export function Chain({ steps }: { steps: ChainStep[] }) {
  const s = useStyles2(shopStyles);
  return (
    <div className={s.chain} data-testid="order-chain">
      {steps.map((st, i) => (
        <div key={st.key} className={s.chainItem}>
          {i > 0 && <Icon name="arrow-right" className={s.arrow} />}
          <div className={s.card} onClick={() => go(appUrl(st.page))} role="link">
            <div className={s.cardTitle}>
              <Dot tone={st.tone} />
              <span className={s.link}>{st.title}</span>
            </div>
            <div className={cx(s.cardValue, !st.plain && st.tone === 'broken' && s.brokenText, !st.plain && st.tone === 'watch' && s.watchText)}>{st.value}</div>
            {st.lines.map((l) => (
              <div key={l} className={s.cardLine}>
                {l}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function Banner({ tone, title, children, link }: { tone: 'watch' | 'broken' | 'healthy'; title: string; children?: ReactNode; link?: ReactNode }) {
  const s = useStyles2(shopStyles);
  return (
    <div className={cx(s.banner, s[`banner_${tone}`])} data-testid="banner">
      <Dot tone={tone} />
      <strong>{title}</strong>
      <span className={s.bannerText}>{children}</span>
      {link && <span className={s.bannerLink}>{link}</span>}
    </div>
  );
}

const VERDICT_TONE: Record<Verdict, Tone | 'none'> = {
  'Feature freeze': 'broken',
  'Reliability first': 'watch',
  'Ship features': 'healthy',
  'Too few events': 'none',
};

export function VerdictBadge({ verdict }: { verdict: Verdict }) {
  const s = useStyles2(shopStyles);
  const t = VERDICT_TONE[verdict];
  return <span className={cx(s.badge, t !== 'none' && s[`badge_${t}`])}>{verdict}</span>;
}

export function ToneText({ tone, children }: { tone: Tone; children: ReactNode }) {
  const s = useStyles2(shopStyles);
  return <span className={cx(tone === 'broken' && s.brokenText, tone === 'watch' && s.watchText, tone === 'healthy' && s.healthyText)}>{children}</span>;
}

export function PlatformCard({ title, source, children }: { title: string; source: string; children: ReactNode }) {
  const s = useStyles2(shopStyles);
  return (
    <div className={s.platform}>
      <div className={s.platformHead}>
        <span className={s.cardTitle}>{title}</span>
        <span className={s.muted}>{source}</span>
      </div>
      {children}
    </div>
  );
}

export function Figure({ value, label, sub, tone }: { value: ReactNode; label: string; sub?: ReactNode; tone?: Tone }) {
  const s = useStyles2(shopStyles);
  return (
    <div className={s.figure}>
      <div className={cx(s.figureValue, tone === 'broken' && s.brokenText, tone === 'watch' && s.watchText, tone === 'healthy' && s.healthyText)}>{value}</div>
      <div className={s.figureLabel}>{label}</div>
      {sub && <div className={s.muted}>{sub}</div>}
    </div>
  );
}

export const shopStyles = (theme: GrafanaTheme2) => {
  const tones = { healthy: theme.colors.success.main, watch: theme.colors.warning.main, broken: theme.colors.error.main };
  return {
    section: css({ marginBottom: theme.spacing(4) }),
    sectionHead: css({ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: theme.spacing(2), marginBottom: theme.spacing(1.5) }),
    sectionTitle: css({ fontSize: theme.typography.h4.fontSize, fontWeight: theme.typography.fontWeightMedium, marginRight: theme.spacing(1) }),
    sectionSub: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    muted: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    dot: css({ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', marginRight: theme.spacing(1), flexShrink: 0 }),
    healthy: css({ background: tones.healthy }),
    watch: css({ background: tones.watch }),
    broken: css({ background: tones.broken }),
    brokenText: css({ color: theme.colors.error.text }),
    watchText: css({ color: theme.colors.warning.text }),
    healthyText: css({ color: theme.colors.success.text }),
    chain: css({ display: 'flex', alignItems: 'stretch', gap: 0, overflowX: 'auto' }),
    chainItem: css({ display: 'flex', alignItems: 'center', flex: '1 1 0', minWidth: 180 }),
    arrow: css({ color: theme.colors.text.secondary, margin: theme.spacing(0, 0.75), flexShrink: 0 }),
    card: css({
      flex: 1,
      alignSelf: 'stretch',
      border: `1px solid ${theme.colors.border.weak}`,
      borderRadius: theme.shape.radius.default,
      padding: theme.spacing(1.5, 2),
      cursor: 'pointer',
      '&:hover': { borderColor: theme.colors.border.strong, background: theme.colors.action.hover },
    }),
    cardTitle: css({ display: 'flex', alignItems: 'center', fontWeight: theme.typography.fontWeightMedium }),
    link: css({ color: theme.colors.text.link }),
    cardValue: css({ fontSize: theme.typography.h3.fontSize, whiteSpace: 'nowrap', fontWeight: theme.typography.fontWeightMedium, margin: theme.spacing(1, 0, 0.5) }),
    cardLine: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    banner: css({
      display: 'flex',
      alignItems: 'center',
      gap: theme.spacing(1),
      padding: theme.spacing(1.5, 2),
      borderRadius: theme.shape.radius.default,
      border: `1px solid ${theme.colors.border.medium}`,
      marginBottom: theme.spacing(3),
      flexWrap: 'wrap',
    }),
    banner_watch: css({ borderColor: tones.watch, background: theme.colors.warning.transparent }),
    banner_broken: css({ borderColor: tones.broken, background: theme.colors.error.transparent }),
    banner_healthy: css({ borderColor: tones.healthy, background: theme.colors.success.transparent }),
    bannerText: css({ color: theme.colors.text.secondary, flex: 1 }),
    bannerLink: css({ marginLeft: 'auto' }),
    badge: css({
      display: 'inline-block',
      padding: theme.spacing(0.25, 1),
      borderRadius: theme.shape.radius.default,
      fontSize: theme.typography.bodySmall.fontSize,
      background: theme.colors.background.secondary,
      color: theme.colors.text.secondary,
      whiteSpace: 'nowrap',
    }),
    badge_broken: css({ background: theme.colors.error.transparent, color: theme.colors.error.text }),
    badge_watch: css({ background: theme.colors.warning.transparent, color: theme.colors.warning.text }),
    badge_healthy: css({ background: theme.colors.success.transparent, color: theme.colors.success.text }),
    panel: css({ border: `1px solid ${theme.colors.border.weak}`, borderRadius: theme.shape.radius.default, padding: theme.spacing(1.5, 2) }),
    panelHead: css({ display: 'flex', justifyContent: 'space-between', marginBottom: theme.spacing(1) }),
    platforms: css({ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: theme.spacing(2) }),
    platform: css({ border: `1px solid ${theme.colors.border.weak}`, borderRadius: theme.shape.radius.default, padding: theme.spacing(1.5, 2) }),
    platformHead: css({ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: theme.spacing(1.5) }),
    figures: css({ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: theme.spacing(2) }),
    figure: css({}),
    figureValue: css({ fontSize: theme.typography.h3.fontSize, fontWeight: theme.typography.fontWeightMedium }),
    figureLabel: css({ fontSize: theme.typography.bodySmall.fontSize }),
    note: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize, marginTop: theme.spacing(1) }),
  };
};
