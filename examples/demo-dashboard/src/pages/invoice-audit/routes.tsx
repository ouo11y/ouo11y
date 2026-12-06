import type { RouteDef } from '../../router';
import { monthLabel } from '../../model/audit';
import { Audit } from './Audit';
import { Story } from './Story';

// The Money audit: five tabs, and one helper-month's invoice story.
export const routes: RouteDef[] = [
  { pattern: 'invoice-audit', render: (_, r) => <Audit tab="changes" query={r.query} /> },
  { pattern: 'invoice-audit/export', crumb: () => 'Export & payroll', render: () => <Audit tab="export" /> },
  { pattern: 'invoice-audit/jobs', crumb: () => 'Jobs & recalculations', render: () => <Audit tab="jobs" /> },
  { pattern: 'invoice-audit/visits', crumb: () => 'Visits', render: () => <Audit tab="visits" /> },
  { pattern: 'invoice-audit/admins', crumb: () => 'Admins', render: () => <Audit tab="admins" /> },
  {
    pattern: 'invoice-audit/helper/:id/:month',
    crumb: (p) => `Helper ${p.id} · ${/^\d{2}_\d{4}$/.test(p.month!) ? monthLabel(p.month!) : p.month}`,
    render: (p) => <Story helper={p.id!} month={p.month!} />,
  },
];
