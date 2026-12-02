import type { ProcurementProfile } from './procurement-migration.js';
// Shared, read-only deployment check. Importing this module never opens a connection.
export const PROCUREMENT_INTERFACES = Object.freeze([
  'procurement.v1_catalog()', 'procurement.v1_get(uuid,boolean)', 'procurement.v1_create(jsonb)',
  'procurement.v1_snapshot(uuid)', 'procurement.v1_list(integer,timestamp with time zone,uuid)',
]);
export const PROCUREMENT_UNIFIED_INTERFACES = Object.freeze([...PROCUREMENT_INTERFACES,
  'procurement.v1_unified_list(jsonb,integer,jsonb)', 'procurement.v1_unified_get(text,text)',
]);
export const PROCUREMENT_IMPORTED_ANALYSIS_INTERFACES = Object.freeze([...PROCUREMENT_UNIFIED_INTERFACES,
  'procurement.v1_imported_snapshot(text)',
]);
export const PROCUREMENT_ANALYSIS_RESULTS_INTERFACES = Object.freeze([...PROCUREMENT_IMPORTED_ANALYSIS_INTERFACES,
  'procurement.v1_analysis_save(jsonb)', 'procurement.v1_analysis_list(text,text,integer)',
]);
export const PROCUREMENT_DASHBOARD_INTERFACES = Object.freeze([...PROCUREMENT_ANALYSIS_RESULTS_INTERFACES, 'procurement.v1_dashboard()']);
interface CatalogClient { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }
export async function validateProcurementPermissions(client: CatalogClient, profile: ProcurementProfile = 'integrated-v1'): Promise<boolean> {
  if (profile !== 'integrated-v1' && profile !== 'unified-history-v1' && profile !== 'imported-analysis-v1' && profile !== 'analysis-results-v1' && profile !== 'dashboard-v1') return false;
  const tables = (profile === 'analysis-results-v1' || profile === 'dashboard-v1') ? ['source_version','historical_line','operation','analysis_result'] : ['source_version','historical_line','operation'];
  const interfaces = profile === 'dashboard-v1' ? PROCUREMENT_DASHBOARD_INTERFACES : profile === 'analysis-results-v1' ? PROCUREMENT_ANALYSIS_RESULTS_INTERFACES : profile === 'imported-analysis-v1' ? PROCUREMENT_IMPORTED_ANALYSIS_INTERFACES
    : profile === 'integrated-v1' ? PROCUREMENT_INTERFACES : PROCUREMENT_UNIFIED_INTERFACES;
  const functionCount = profile === 'dashboard-v1' ? 16 : profile === 'analysis-results-v1' ? 15 : profile === 'imported-analysis-v1' ? 13 : profile === 'integrated-v1' ? 10 : 12;
  const { rows } = await client.query(`/* procurement:permissions */ SELECT
    n.nspowner='detector_migrator'::regrole
    AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
    AND pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE')
    AND NOT pg_catalog.has_schema_privilege(r.oid,n.oid,'CREATE')
    AND NOT pg_catalog.pg_has_role(r.oid,n.nspowner,'MEMBER')
    AND NOT pg_catalog.pg_has_role(r.oid,n.nspowner,'SET')
    AND NOT EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(n.nspacl,pg_catalog.acldefault('n',n.nspowner))) a
      WHERE a.privilege_type='CREATE' AND a.grantee<>n.nspowner)
    AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles other WHERE other.oid<>n.nspowner AND NOT other.rolsuper
      AND (pg_catalog.has_schema_privilege(other.oid,n.oid,'CREATE') OR pg_catalog.pg_has_role(other.oid,n.nspowner,'SET')))
    AND (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relnamespace=n.oid AND c.relkind='r')=${tables.length}
    AND (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relnamespace=n.oid AND c.relkind='r'
      AND c.relname=ANY($2::text[]))=${tables.length}
    AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.relnamespace=n.oid AND c.relkind IN ('r','p','v','m','f','S')
      AND (c.relowner<>n.nspowner OR c.relkind<>'r'
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner)
        OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute col CROSS JOIN LATERAL pg_catalog.aclexplode(col.attacl) a
          WHERE col.attrelid=c.oid AND a.grantee<>c.relowner)
        OR EXISTS(
        SELECT 1 FROM pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a
        WHERE a.grantee<>c.relowner) OR EXISTS(
        SELECT 1 FROM pg_catalog.unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) privilege
        WHERE pg_catalog.has_table_privilege(r.oid,c.oid,privilege)) OR EXISTS(
        SELECT 1 FROM pg_catalog.unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) privilege
        WHERE pg_catalog.has_any_column_privilege(r.oid,c.oid,privilege))))
    AND (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace=n.oid)=${functionCount}
    AND (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace=n.oid AND p.oid::regprocedure::text=ANY($1::text[]))=${interfaces.length}
    AND (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.pronamespace=n.oid AND p.oid::regprocedure::text=ANY(ARRAY[
      'procurement.immutable()','procurement.line_guard()','procurement.publish_guard()',
      'procurement.require_source()','procurement.receipt(procurement.operation)']))=5
    AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.pronamespace=n.oid AND
      (p.proowner<>n.nspowner OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] OR p.prokind<>'f'
        OR p.provolatile IS DISTINCT FROM (CASE WHEN p.proname IN ('immutable','line_guard','publish_guard','v1_create','v1_analysis_save') THEN 'v' ELSE 's' END)::"char"
        OR NOT pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')
        OR pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE') IS DISTINCT FROM (p.oid::regprocedure::text=ANY($1::text[]))
        OR p.prosecdef IS DISTINCT FROM (p.oid::regprocedure::text=ANY($1::text[]))
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          WHERE a.grantee<>p.proowner AND (a.grantee<>r.oid OR a.is_grantable OR NOT (p.oid::regprocedure::text=ANY($1::text[])))))) AS safe
    FROM pg_catalog.pg_namespace n CROSS JOIN pg_catalog.pg_roles r
    WHERE n.nspname='procurement' AND r.rolname='detector_runtime'`, [[...interfaces], tables]);
  return rows.length === 1 && rows[0].safe === true;
}
