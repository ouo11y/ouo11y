import type { RouteDef } from '../../router';
import { Edge } from './Edge';
import { Infrastructure } from './Infrastructure';
import { Server } from './Server';

export const routes: RouteDef[] = [
  { pattern: 'infrastructure', render: () => <Infrastructure /> },
  { pattern: 'infrastructure/servers/:host', crumb: (p) => p.host!, render: (p) => <Server key={p.host} host={p.host!} /> },
  { pattern: 'infrastructure/edge', crumb: () => 'Nginx edge', render: () => <Edge /> },
];
