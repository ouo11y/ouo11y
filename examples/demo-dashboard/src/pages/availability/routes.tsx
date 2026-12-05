import type { RouteDef } from '../../router';
import { sloById } from '../../synthetic/availability';
import { Incidents } from './Incidents';
import { Policy } from './Policy';
import { Slo } from './Slo';
import { Slos } from './Slos';

export const routes: RouteDef[] = [
  { pattern: 'availability', render: () => <Slos /> },
  { pattern: 'availability/slo/:id', crumb: (p) => sloById(p.id!)?.name ?? p.id!, render: (p) => <Slo id={p.id!} /> },
  { pattern: 'availability/incidents', crumb: () => 'Incidents & RTO', render: () => <Incidents /> },
  { pattern: 'availability/policy', crumb: () => 'Error-budget policy', render: () => <Policy /> },
];
