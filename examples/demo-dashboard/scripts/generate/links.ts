// Every person another page links to, so the People fixture has a record for each (JSON is finite:
// the ids are picked when the fixtures are written). Scans the other pages' fixtures and the
// generators still in src/synthetic/ for:
//   - link targets: people/helper/<id>, people/client/<id>, people/staff/<id>, people/anonymous/<replay>
//   - text naming a person: "helper 23376", "client:41234"
//   - fields naming one: helper, helperId, client, clientId (a number or digits)
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Linked } from './people';

/** The People, Access and Settings fixtures themselves are not scanned: they follow from this. */
const OWN = new Set(['people', 'access', 'settings']);

export async function collectLinks(): Promise<Linked> {
  const found: Linked = { helpers: new Set(), clients: new Set(), staff: new Set(), anonymous: new Set() };
  const seen = new Set<unknown>();
  const text = (s: string) => {
    for (const m of s.matchAll(/people\/(helper|client|staff|anonymous)\/([0-9A-Za-z-]+)/g)) {
      const [, kind, id] = m;
      if (kind === 'helper' && /^\d{3,6}$/.test(id!)) found.helpers.add(id!);
      if (kind === 'client' && /^\d{3,6}$/.test(id!)) found.clients.add(id!);
      if (kind === 'staff' && /^[a-z][a-z-]{1,29}$/.test(id!)) found.staff.add(id!);
      if (kind === 'anonymous' && /^[0-9a-f]{32}$/.test(id!)) found.anonymous.add(id!);
    }
    for (const m of s.matchAll(/\b(helper|client)[ :](\d{3,6})\b/g)) (m[1] === 'helper' ? found.helpers : found.clients).add(m[2]!);
  };
  const walk = (v: unknown) => {
    if (typeof v === 'string') return text(v);
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) return v.forEach(walk);
    for (const [k, x] of Object.entries(v)) {
      if (/^(helper|client)(Id)?$/i.test(k) && (typeof x === 'number' || (typeof x === 'string' && /^\d{3,6}$/.test(x)))) {
        (k.toLowerCase().startsWith('helper') ? found.helpers : found.clients).add(String(x));
      } else walk(x);
    }
  };
  const fixtures = fileURLToPath(new URL('../../fixtures/', import.meta.url));
  for (const f of readdirSync(fixtures).filter((f) => f.endsWith('.json') && !OWN.has(f.replace('.json', '')))) walk(JSON.parse(readFileSync(fixtures + f, 'utf8')));
  const synthetic = fileURLToPath(new URL('../../src/synthetic/', import.meta.url));
  for (const f of readdirSync(synthetic).filter((f) => f.endsWith('.ts') && !OWN.has(f.replace('.ts', '')))) walk({ ...(await import(`../../src/synthetic/${f}`)) });
  return found;
}
