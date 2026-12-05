import type { RouteDef } from '../../router';
import { Database } from './Database';
import { HelpersById } from './HelpersById';
import { PayView } from './PayView';
import { Signatures } from './Signatures';
import { TablesByFlow } from './TablesByFlow';

export const routes: RouteDef[] = [
  { pattern: 'database', render: () => <Database /> },
  { pattern: 'database/signatures', crumb: () => 'Query signatures', render: () => <Signatures /> },
  { pattern: 'database/queries/helpers-by-id', crumb: () => 'Query helpers by id', render: () => <HelpersById /> },
  { pattern: 'database/tables/helper_pay_mv', crumb: () => 'helper_pay_mv', render: () => <PayView /> },
  { pattern: 'database/flows', crumb: () => 'Tables by flow', render: () => <TablesByFlow /> },
];
