import type { RouteDef } from '../../router';
import { Access } from './Access';
import { Request } from './Request';

export const routes: RouteDef[] = [
  { pattern: 'access', render: () => <Access /> },
  { pattern: 'access/request', crumb: () => 'Request escalation', render: (_, r) => <Request route={r} /> },
];
