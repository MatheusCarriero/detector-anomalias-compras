import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PROCUREMENT_MIGRATION, PROCUREMENT_UNIFIED_MIGRATION, procurementMigrations } from './procurement-migration.js';
import { P4_PROCUREMENT_MIGRATIONS, P4_PROCUREMENT_UNIFIED_MIGRATIONS } from '../purchases/purchase-provisioning.js';

const sql = readFileSync(new URL(`../../../prisma/migrations/${PROCUREMENT_UNIFIED_MIGRATION.name}/migration.sql`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const executable = sql.replace(/--[^\n]*/g, '');
// Structural offline tests do NOT execute PL/pgSQL or prove PostgreSQL behavior.
describe('unified history migration contract (offline)', () => {
  it('pins both exact encodings independently and preserves the previous profile', () => {
    expect(createHash('sha256').update(sql).digest('hex')).toBe(PROCUREMENT_UNIFIED_MIGRATION.hash);
    expect(createHash('sha256').update(sql.replaceAll('\n', '\r\n')).digest('hex')).toBe(PROCUREMENT_UNIFIED_MIGRATION.crlfHash);
    expect(procurementMigrations()).toEqual([PROCUREMENT_MIGRATION]);
    expect(procurementMigrations('unified-history-v1')).toEqual([PROCUREMENT_MIGRATION, PROCUREMENT_UNIFIED_MIGRATION]);
    expect(() => procurementMigrations('unknown' as never)).toThrow('PROC_PROFILE');
    expect(P4_PROCUREMENT_UNIFIED_MIGRATIONS.slice(0, 4)).toEqual(P4_PROCUREMENT_MIGRATIONS);
    expect(P4_PROCUREMENT_UNIFIED_MIGRATIONS).toHaveLength(5);
  });
  it('creates only two stable definers and revokes access before granting exactly two signatures', () => {
    expect(sql.trim().startsWith('BEGIN;')).toBe(true); expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql.match(/CREATE FUNCTION procurement\./g)).toHaveLength(2);
    expect(sql.match(/STABLE SECURITY DEFINER SET search_path=pg_catalog/g)).toHaveLength(2);
    expect(sql).toContain("p_filters jsonb DEFAULT '{}'::jsonb, p_limit integer DEFAULT 20, p_cursor jsonb DEFAULT NULL");
    expect(sql).toContain('procurement.v1_unified_get(p_origin text,p_id text)');
    expect(sql.indexOf('REVOKE ALL ON FUNCTION')).toBeLessThan(sql.indexOf('GRANT EXECUTE ON FUNCTION'));
    expect(sql).toContain('FROM PUBLIC,detector_runtime');
    expect(sql).toContain('PROC_DEFAULT_ACL');
    expect(executable.replace(/'(?:[^']|'')*'/g, '')).not.toMatch(/\b(CREATE TABLE|INSERT INTO|UPDATE\s+procurement\.|DELETE FROM|TRUNCATE|ALTER DEFAULT|ALTER TABLE|GRANT SELECT|OFFSET|EXECUTE\s+(?:format|\w+\s*\())\b/i);
    expect(sql).not.toContain('CREATE OR REPLACE');
  });
  it('guards identity, ownership, memberships, inherited and column permissions', () => {
    for (const fragment of ["current_user <> 'detector_migrator'", 'session_user <> current_user',
      "current_database() <> 'synthetic_detector_anomalias_compras_test'", "'127.0.0.1'", '5432', '180000 AND 189999',
      'rolbypassrls', 'nspowner=owner_id', "'MEMBER'", "'SET'", "'CREATE'", 'aclexplode', 'has_table_privilege',
      'has_any_column_privilege', 'prosecdef', 'a.is_grantable']) expect(sql).toContain(fragment);
  });
  it('uses only the published source, preserving source-line identity and every legitimate row', () => {
    expect(sql.match(/source:=procurement.require_source\(\)/g)).toHaveLength(2);
    expect(sql).toContain('UNION ALL'); expect(sql).toContain("lpad(h.line_number::text,5,'0')");
    expect(sql).toContain('h.source_sha256=source'); expect(sql).toContain('o.source_sha256=source');
    expect(sql).not.toMatch(/CREATE FUNCTION procurement\.v1_snapshot|\bfloat\b|double precision/i);
    expect(sql).toContain('h.unit_price::text'); expect(sql).toContain('o.original_request->>\'unit_price\'');
    expect(sql).toContain('procurement.receipt(o)');
  });
  it('validates filter shape and uses literal case-insensitive matching before pagination', () => {
    for (const field of ['origin', 'date_from', 'date_to', 'item', 'supplier_id', 'business_unit', 'search']) expect(sql).toContain(`'${field}'`);
    expect(sql).toContain('NOT BETWEEN 1 AND 200'); expect(sql).toContain('c.order_date>=from_date');
    expect(sql).toContain('c.order_date<=to_date'); expect(sql).toContain("strpos(lower(c.item),lower(filters->>'search'))");
    expect(sql.indexOf('filtered AS MATERIALIZED')).toBeLessThan(sql.indexOf('LIMIT p_limit+1'));
    expect(sql).toContain('from_date>to_date'); expect(sql).toContain('invalid_datetime_format OR datetime_field_overflow');
  });
  it('binds cursors to canonical filters/source and counts the entire filtered set', () => {
    expect(sql).toContain("p_cursor->'filters' IS DISTINCT FROM filters");
    expect(sql).toContain("p_cursor->>'source_sha256' IS DISTINCT FROM source");
    expect(sql).toContain('NOT boundary_valid'); expect(sql).toContain('p_limit NOT BETWEEN 1 AND 100');
    expect(sql).toContain('(f.order_date,f.origin,f.id)<(after_date,after_origin COLLATE "C",after_id COLLATE "C")');
    expect(sql).toContain('count(*) AS total'); expect(sql).toContain("count(*) FILTER(WHERE origin='imported')");
    expect(sql).toContain("count(*) FILTER(WHERE origin='registered') AS registered FROM filtered");
    expect(sql).toContain('ELSE NULL END');
  });
  it('does not invent imported recording dates or expose administrative fields', () => {
    const getter = sql.split('CREATE FUNCTION procurement.v1_unified_get')[1].split('REVOKE ALL')[0];
    expect(getter).toContain("'line_number',h.line_number,'occurrence',h.occurrence,'original',content");
    expect(getter).not.toMatch(/recorded_by|imported_by|original_request|gen_random_uuid|clock_timestamp/);
    expect(getter).toContain('IF NOT FOUND THEN RETURN NULL'); expect(getter).toContain("ERRCODE='22023'");
  });
});

describe('independent connected scenarios (structural only, no SQL execution)',()=>{
  const main=readFileSync(new URL('../../test/connected/procurement-unified/read-only.sql',import.meta.url),'utf8');
  const negative=readFileSync(new URL('../../test/connected/procurement-unified/source-unavailable.sql',import.meta.url),'utf8');
  it('requires the published population and independent registered identities',()=>{
    expect(main).toContain('expected_imported IS DISTINCT FROM 47128');
    expect(main).toContain('imported<>47128');
    expect(main).toContain("procurement.v1_list(100,(legacy_cursor->>'recorded_at')::timestamptz,(legacy_cursor->>'id')::uuid)");
    expect(main).toContain('total<>47128+cardinality(legacy_ids)');
    expect(main).toContain('SELECT unnest(legacy_ids) EXCEPT SELECT unnest(unified_ids)');
    expect(main).toContain('SELECT unnest(unified_ids) EXCEPT SELECT unnest(legacy_ids)');
    expect(main).toContain('count(DISTINCT x)');
    expect(main).toContain('NO_MATCH_FIXTURE');
    expect(main).toContain('ORDER_OR_DUPLICATE');expect(main).toContain("'DECIMAL'");
  });
  it('never approves the published scenario by skipping an unavailable source',()=>{
    expect(main).not.toContain('source_missing');
    expect(main).not.toContain('EXCEPTION WHEN object_not_in_prerequisite_state');
    expect(negative).toContain('SOURCE_IS_PUBLISHED_NEGATIVE_SCENARIO_NOT_APPLICABLE');
    expect(negative).toContain("SQLERRM<>'PROC_SOURCE_UNAVAILABLE'");
    for(const script of [main,negative]){
      expect(script).toContain('REPEATABLE READ READ ONLY');
      expect(script.replace(/--[^\n]*/g,'').trim().endsWith('ROLLBACK;')).toBe(true);
      expect(script.replace(/--[^\n]*/g,'')).not.toMatch(/\b(?:INSERT INTO|UPDATE procurement\.|DELETE FROM|TRUNCATE TABLE|GRANT EXECUTE)\b/i);
    }
  });
  it('aligns migration security with the deployment gate and checks every private helper',()=>{
    const gate=readFileSync(new URL('./procurement-permissions.ts',import.meta.url),'utf8');
    for(const fragment of ["p.prokind<>'f'",'p.provolatile IS DISTINCT FROM',"'immutable','line_guard','publish_guard','v1_create'",'has_function_privilege(current_user,p.oid', 'a.is_grantable']){
      expect(sql).toContain(fragment);expect(gate).toContain(fragment);
    }
    for(const signature of ['immutable()','line_guard()','publish_guard()','require_source()','receipt(procurement.operation)'])
      expect(main).toContain('procurement.'+signature);
    expect(main).toContain('has_any_column_privilege');
    expect(main).toContain('FUNCTION_SECURITY');
    expect(main).toContain('RUNTIME_OR_TABLE_SECURITY');
  });
});
