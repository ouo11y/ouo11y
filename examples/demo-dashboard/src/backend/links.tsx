import { A } from '../router';
import { endpointTo, findEndpoint } from '../synthetic/endpoints';
import { DB } from '../synthetic/database';

/** "GET /v2/…" opens its endpoint page, "job …" the Jobs page; anything else stays text. */
export function Caller({ name }: { name: string }) {
  const e = findEndpoint(name);
  if (e) return <A to={endpointTo(e)} className="mono">{name}</A>;
  if (name.startsWith('job ')) return <A to="jobs" className="mono">{name}</A>;
  return <span className="mono muted">{name}</span>;
}

export const DB_TABS = [
  { label: 'Overview', to: 'database' },
  { label: 'Query signatures', to: 'database/signatures' },
  { label: 'Query helpers by id', to: 'database/queries/helpers-by-id' },
  { label: 'Table helper_pay_mv', to: 'database/tables/helper_pay_mv' },
  { label: 'Tables by flow', to: 'database/flows' },
];

export const DB_SUB = `The production cluster (${DB.cluster}): the OTel postgresql receiver and tendlo-api's statement timings (Mimir), its db spans (Tempo), and the replica's catalog.`;
