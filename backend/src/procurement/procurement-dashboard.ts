import { object, PROCUREMENT_SOURCE_SHA256, PROCUREMENT_SOURCE_ROWS } from './procurement-contract.js';

export function readDashboard(value: unknown) {
  const d = object(value,['contract','origin','source_sha256','purchases','analyses']);
  const p = object(d.purchases,['total','imported','registered']);
  const a = object(d.analyses,['total','imported','registered','available','unavailable','distinct_operations']);
  const count = (v: unknown): number => {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0)
      throw Error('PROC_INTEGRITY');
    return v;
  };
  for (const v of [...Object.values(p),...Object.values(a)]) count(v);
  if (d.contract !== 'procurement-dashboard/1.0'
    || d.origin !== 'synthetic'
    || d.source_sha256 !== PROCUREMENT_SOURCE_SHA256
    || p.imported !== PROCUREMENT_SOURCE_ROWS
    || p.total !== count(p.imported) + count(p.registered)
    || a.total !== count(a.imported) + count(a.registered)
    || a.total !== count(a.available) + count(a.unavailable)
    || count(a.distinct_operations) > Math.min(count(a.total),count(p.total))
    || (a.total === 0) !== (a.distinct_operations === 0)
    || (a.registered !== 0 && p.registered === 0))
    throw Error('PROC_INTEGRITY');
  return d;
}
