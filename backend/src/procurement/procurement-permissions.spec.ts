import { PROCUREMENT_INTERFACES, PROCUREMENT_UNIFIED_INTERFACES, validateProcurementPermissions } from './procurement-permissions.js';

describe('Procurement deployment ACL gate (offline)', () => {
  it('uses a read-only catalog query with a fixed five-signature allowlist', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ safe: true }] });
    expect(await validateProcurementPermissions({ query })).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, values] = query.mock.calls[0];
    expect(values).toEqual([[...PROCUREMENT_INTERFACES], ['source_version','historical_line','operation']]);
    expect(PROCUREMENT_INTERFACES).toHaveLength(5);
    expect(sql.replace(/'[^']*'/g, '')).not.toMatch(/\b(GRANT|REVOKE|INSERT|UPDATE\s+\w+\s+SET|DELETE\s+FROM|ALTER)\b/);
    // Read-only fixtures cannot certify PostgreSQL ACL semantics, but this guard
    // must check effective column grants and inherited role/CREATE access too.
    for (const check of ['has_any_column_privilege', "'MAINTAIN'", "'MEMBER'", "'SET'", "'CREATE'", 'aclexplode', 'a.is_grantable']) {
      expect(sql).toContain(check);
    }
  });
  it.each([[], [{ safe: false }], [{ safe: null }], [{ safe: 'true' }], [{ safe: true }, { safe: true }]].map(rows => ({ rows })))
  ('fails closed for an absent, invalid or ambiguous catalog result %#', async ({ rows }) => {
    expect(await validateProcurementPermissions({ query: vi.fn().mockResolvedValue({ rows }) })).toBe(false);
  });
  it('propagates technical failures for the administrative caller to sanitize', async () => {
    await expect(validateProcurementPermissions({ query: vi.fn().mockRejectedValue(new Error('driver failure')) })).rejects.toThrow('driver failure');
  });
});

it('requires exactly twelve functions and seven signatures only for the explicit unified profile', async () => {
  const query=vi.fn().mockResolvedValue({rows:[{safe:true}]});
  expect(await validateProcurementPermissions({query},'unified-history-v1')).toBe(true);
  const [sql,values]=query.mock.calls[0];
  expect(values).toEqual([[...PROCUREMENT_UNIFIED_INTERFACES], ['source_version','historical_line','operation']]);
  expect(PROCUREMENT_UNIFIED_INTERFACES.slice(0,5)).toEqual(PROCUREMENT_INTERFACES);
  expect(PROCUREMENT_UNIFIED_INTERFACES).toHaveLength(7);
  expect(sql).toContain('p.pronamespace=n.oid)=12');
  expect(sql).toContain('ANY($1::text[]))=7');
  for(const guard of ['provolatile','prokind','proowner','prosecdef','proconfig','aclexplode','a.is_grantable','has_any_column_privilege','has_function_privilege',"'SET'","'MEMBER'"]) expect(sql).toContain(guard);
});
it('refuses an unknown permission profile before querying',async()=>{
  const query=vi.fn();
  expect(await validateProcurementPermissions({query},'unknown' as never)).toBe(false);
  expect(query).not.toHaveBeenCalled();
});
it('does not treat a failed real catalog predicate as permission approval in either profile',async()=>{
  for(const profile of ['integrated-v1','unified-history-v1'] as const){
    expect(await validateProcurementPermissions({query:vi.fn().mockResolvedValue({rows:[{safe:false}]})},profile)).toBe(false);
  }
});