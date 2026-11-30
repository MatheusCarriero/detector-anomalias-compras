import { PROCUREMENT_INTERFACES, validateProcurementPermissions } from './procurement-permissions.js';

describe('Procurement deployment ACL gate (offline)', () => {
  it('uses a read-only catalog query with a fixed five-signature allowlist', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ safe: true }] });
    expect(await validateProcurementPermissions({ query })).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, values] = query.mock.calls[0];
    expect(values).toEqual([[...PROCUREMENT_INTERFACES]]);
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
