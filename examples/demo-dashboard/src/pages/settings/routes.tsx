import type { RouteDef } from '../../router';
import { ClearanceGroups } from './ClearanceGroups';
import { Settings } from './Settings';

export const routes: RouteDef[] = [
  { pattern: 'settings', render: () => <Settings /> },
  { pattern: 'settings/clearance-groups', crumb: () => 'Clearance groups', render: () => <ClearanceGroups /> },
];
