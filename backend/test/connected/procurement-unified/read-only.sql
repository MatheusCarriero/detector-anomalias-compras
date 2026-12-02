-- Manual, separately authorized PostgreSQL validation. Not loaded by test runners.
-- Run as detector_runtime on the exact local synthetic API database.
-- Requires the five migrations. Never provisions data, changes roles or runs inference.
-- REPEATABLE READ below is a test guarantee, NOT an API pagination guarantee.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='120s';
SET LOCAL lock_timeout='3s';
DO $test$
DECLARE
  p jsonb; c jsonb:=NULL; r jsonb; detail jsonb; first_row jsonb; prev jsonb; filters jsonb;
  total bigint; imported bigint:=0; registered bigint:=0; seen bigint:=0; pages integer:=0;
  expected_imported bigint; expected_registered bigint; t text; f text; invalid_filter jsonb;
  legacy_ids text[]:=ARRAY[]::text[]; unified_ids text[]:=ARRAY[]::text[]; legacy_cursor jsonb:=NULL; legacy_prev jsonb;
BEGIN
  IF current_user<>'detector_runtime' OR session_user<>current_user
    OR current_database()<>'synthetic_detector_anomalias_compras_test'
    OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432
    OR current_setting('server_version_num')::integer NOT BETWEEN 180000 AND 189999 THEN
    RAISE EXCEPTION 'UNIFIED_TEST_TARGET';
  END IF;
  IF pg_catalog.has_schema_privilege(current_user,'procurement','CREATE') THEN RAISE EXCEPTION 'UNEXPECTED_CREATE'; END IF;
  IF NOT pg_catalog.has_schema_privilege(current_user,'procurement','USAGE')
    OR pg_catalog.pg_has_role(current_user,'detector_migrator','MEMBER')
    OR pg_catalog.pg_has_role(current_user,'detector_migrator','SET')
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='procurement' AND nspowner='detector_migrator'::regrole)
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='procurement' AND c.relkind='r' AND (c.relowner<>n.nspowner
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner)
        OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute col CROSS JOIN LATERAL pg_catalog.aclexplode(col.attacl) a
          WHERE col.attrelid=c.oid AND a.grantee<>c.relowner))) THEN
    RAISE EXCEPTION 'RUNTIME_OR_TABLE_SECURITY';
  END IF;
  FOREACH t IN ARRAY ARRAY['procurement.source_version','procurement.historical_line','procurement.operation'] LOOP
    FOREACH f IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] LOOP
      IF pg_catalog.has_table_privilege(current_user,t,f) THEN RAISE EXCEPTION 'TABLE_PRIVILEGE'; END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='procurement')<>12 THEN RAISE EXCEPTION 'FUNCTION_COUNT'; END IF;
  FOREACH f IN ARRAY ARRAY['procurement.v1_catalog()','procurement.v1_get(uuid,boolean)','procurement.v1_create(jsonb)',
    'procurement.v1_snapshot(uuid)','procurement.v1_list(integer,timestamp with time zone,uuid)',
    'procurement.v1_unified_list(jsonb,integer,jsonb)','procurement.v1_unified_get(text,text)'] LOOP
    IF NOT pg_catalog.has_function_privilege(current_user,f,'EXECUTE') THEN RAISE EXCEPTION 'MISSING_INTERFACE'; END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['procurement.immutable()','procurement.line_guard()','procurement.publish_guard()',
    'procurement.require_source()','procurement.receipt(procurement.operation)'] LOOP
    IF pg_catalog.has_function_privilege(current_user,f,'EXECUTE') THEN RAISE EXCEPTION 'PRIVATE_HELPER_EXPOSED'; END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['procurement.source_version','procurement.historical_line','procurement.operation'] LOOP
    FOREACH f IN ARRAY ARRAY['SELECT','INSERT','UPDATE','REFERENCES'] LOOP
      IF pg_catalog.has_any_column_privilege(current_user,t,f) THEN RAISE EXCEPTION 'COLUMN_PRIVILEGE'; END IF;
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='procurement' AND (
      p.proowner<>'detector_migrator'::regrole OR p.prokind<>'f' OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
      OR p.provolatile IS DISTINCT FROM (CASE WHEN p.proname IN ('immutable','line_guard','publish_guard','v1_create') THEN 'v' ELSE 's' END)::"char"
      OR p.prosecdef IS DISTINCT FROM (p.proname IN ('v1_catalog','v1_get','v1_create','v1_snapshot','v1_list','v1_unified_list','v1_unified_get'))
      OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
        WHERE a.grantee<>p.proowner AND (a.grantee<>'detector_runtime'::regrole OR a.is_grantable
          OR p.proname NOT IN ('v1_catalog','v1_get','v1_create','v1_snapshot','v1_list','v1_unified_list','v1_unified_get')))))
    THEN RAISE EXCEPTION 'FUNCTION_SECURITY'; END IF;
  BEGIN
    PERFORM 1 FROM procurement.operation LIMIT 1;
    RAISE EXCEPTION 'DIRECT_SELECT_ALLOWED';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- Published-source approval must fail, not skip, if require_source raises 55000.
  p:=procurement.v1_unified_list();
  total:=(p->'counts'->>'total')::bigint;
  expected_imported:=(p->'counts'->>'imported')::bigint; expected_registered:=(p->'counts'->>'registered')::bigint;
  IF expected_imported IS DISTINCT FROM 47128 THEN RAISE EXCEPTION 'IMPORTED_CARDINALITY'; END IF;
  IF total<>expected_imported+expected_registered THEN RAISE EXCEPTION 'COUNTS'; END IF;
  IF jsonb_array_length(p->'items')>20 THEN RAISE EXCEPTION 'DEFAULT_LIMIT'; END IF;
  -- A stable full traversal proves cardinality and strict ordering (therefore no duplicate identity).
  LOOP
    p:=procurement.v1_unified_list('{}',100,c); pages:=pages+1;
    IF pages>10000 OR jsonb_array_length(p->'items')>100 OR (p->'counts'->>'total')::bigint<>total THEN RAISE EXCEPTION 'PAGINATION'; END IF;
    FOR r IN SELECT value FROM jsonb_array_elements(p->'items') LOOP
      IF prev IS NOT NULL AND NOT ((r->>'order_date',r->>'origin' COLLATE "C",r->>'id' COLLATE "C")
        <(prev->>'order_date',prev->>'origin' COLLATE "C",prev->>'id' COLLATE "C")) THEN RAISE EXCEPTION 'ORDER_OR_DUPLICATE'; END IF;
      IF jsonb_typeof(r->'unit_price')<>'string' OR jsonb_typeof(r->'line_total')<>'string'
        OR (r->>'unit_price')::numeric*(r->>'quantity')::numeric<>(r->>'line_total')::numeric THEN RAISE EXCEPTION 'DECIMAL'; END IF;
      IF first_row IS NULL THEN first_row:=r; END IF;
      prev:=r;seen:=seen+1;
      IF r->>'origin'='imported' THEN imported:=imported+1; ELSE registered:=registered+1; unified_ids:=array_append(unified_ids,r->>'id'); END IF;
    END LOOP;
    EXIT WHEN p->'next_cursor'='null'::jsonb;
    c:=p->'next_cursor';
  END LOOP;
  IF seen<>total OR imported<>expected_imported OR registered<>expected_registered THEN RAISE EXCEPTION 'OMISSIONS'; END IF;
  IF imported<>47128 THEN RAISE EXCEPTION 'IMPORTED_TRAVERSAL_CARDINALITY'; END IF;
  pages:=0;
  LOOP
    p:=procurement.v1_list(100,(legacy_cursor->>'recorded_at')::timestamptz,(legacy_cursor->>'id')::uuid);
    pages:=pages+1;
    IF pages>10000 OR jsonb_array_length(p->'items')>100 THEN RAISE EXCEPTION 'LEGACY_PAGINATION'; END IF;
    FOR r IN SELECT value FROM jsonb_array_elements(p->'items') LOOP
      IF legacy_prev IS NOT NULL AND NOT ((r->>'recorded_at',(r->>'id')::uuid)
        <(legacy_prev->>'recorded_at',(legacy_prev->>'id')::uuid)) THEN RAISE EXCEPTION 'LEGACY_ORDER'; END IF;
      legacy_ids:=array_append(legacy_ids,r->>'id'); legacy_prev:=r;
    END LOOP;
    EXIT WHEN p->'next_cursor'='null'::jsonb;
    IF p->'next_cursor' IS NULL OR p->'next_cursor'=legacy_cursor THEN RAISE EXCEPTION 'LEGACY_CURSOR'; END IF;
    legacy_cursor:=p->'next_cursor';
  END LOOP;
  IF cardinality(legacy_ids)<>registered OR total<>47128+cardinality(legacy_ids)
    OR (SELECT count(DISTINCT x) FROM unnest(legacy_ids) x)<>cardinality(legacy_ids)
    OR EXISTS(SELECT unnest(legacy_ids) EXCEPT SELECT unnest(unified_ids))
    OR EXISTS(SELECT unnest(unified_ids) EXCEPT SELECT unnest(legacy_ids)) THEN RAISE EXCEPTION 'INDEPENDENT_COUNTS_OR_IDENTITIES'; END IF;
  -- A 200-character sentinel exceeds every permitted supplier ID; verify its absence explicitly.
  p:=procurement.v1_unified_list(jsonb_build_object('search',repeat('~',200)),20,NULL);
  IF p->'counts' IS DISTINCT FROM '{"total":0,"imported":0,"registered":0}'::jsonb
    OR p->'items' IS DISTINCT FROM '[]'::jsonb OR p->'next_cursor' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'NO_MATCH_FIXTURE'; END IF;
  FOREACH t IN ARRAY ARRAY['imported','registered'] LOOP
    p:=procurement.v1_unified_list(jsonb_build_object('origin',t),20,NULL);
    IF (p->'counts'->>'total')::bigint<>(CASE WHEN t='imported' THEN imported ELSE registered END) THEN RAISE EXCEPTION 'ORIGIN_COUNTS'; END IF;
    r:=p->'items'->0;
    IF r IS NOT NULL THEN
      detail:=procurement.v1_unified_get(t,r->>'id');
      IF detail->>'id' IS DISTINCT FROM r->>'id' OR detail->>'origin' IS DISTINCT FROM t THEN RAISE EXCEPTION 'DETAIL_IDENTITY'; END IF;
      IF t='registered' THEN
        IF detail->'operation' IS DISTINCT FROM procurement.v1_get((r->>'id')::uuid,false) THEN RAISE EXCEPTION 'LEGACY_RECEIPT'; END IF;
        PERFORM procurement.v1_snapshot((r->>'id')::uuid);
      ELSE
        IF detail ? 'recorded_at' OR detail ? 'operation' OR NOT(detail ?& ARRAY['source_sha256','line_number','occurrence','original'])
          OR (detail->'original'->>'unit_price')::numeric<>(r->>'unit_price')::numeric THEN RAISE EXCEPTION 'IMPORTED_DETAIL'; END IF;
      END IF;
    END IF;
  END LOOP;
  PERFORM procurement.v1_catalog(); PERFORM procurement.v1_list(20,NULL,NULL);
  -- Exact combined filters and inclusive date boundaries.
  IF first_row IS NOT NULL THEN
    filters:=jsonb_build_object('origin',first_row->>'origin','date_from',first_row->>'order_date','date_to',first_row->>'order_date',
      'item',first_row->>'item','supplier_id',first_row->>'supplier_id','business_unit',first_row->>'business_unit',
      'search',lower(first_row->>'supplier_id'));
    p:=procurement.v1_unified_list(filters,100,NULL);
    IF (p->'counts'->>'total')::bigint<1 THEN RAISE EXCEPTION 'FILTERED_OUT_BOUNDARY'; END IF;
    FOR r IN SELECT value FROM jsonb_array_elements(p->'items') LOOP
      FOREACH t IN ARRAY ARRAY['origin','order_date','item','supplier_id','business_unit'] LOOP
        IF r->t IS DISTINCT FROM first_row->t THEN RAISE EXCEPTION 'COMBINED_FILTER'; END IF;
      END LOOP;
    END LOOP;
  END IF;
  FOREACH t IN ARRAY ARRAY['%','_',E'\\'] LOOP
    p:=procurement.v1_unified_list(jsonb_build_object('search',t),100,NULL);
    FOR r IN SELECT value FROM jsonb_array_elements(p->'items') LOOP
      IF strpos(lower(r->>'item'),lower(t))=0 AND strpos(lower(r->>'supplier_id'),lower(t))=0
        AND strpos(lower(r->>'business_unit'),lower(t))=0 THEN RAISE EXCEPTION 'WILDCARD_NOT_LITERAL'; END IF;
    END LOOP;
  END LOOP;
  FOR invalid_filter IN SELECT value FROM jsonb_array_elements(
    '[null,[],{"unknown":1},{"origin":null},{"origin":"other"},{"item":3},{"search":""},{"date_from":"2025-02-30"},{"date_from":"2026-01-01","date_to":"2025-01-01"}]'::jsonb) LOOP
    BEGIN
      PERFORM procurement.v1_unified_list(invalid_filter,20,NULL); RAISE EXCEPTION 'INVALID_FILTER_ACCEPTED';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;
  BEGIN PERFORM procurement.v1_unified_list('{}',101,NULL); RAISE EXCEPTION 'LIMIT_ACCEPTED'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM procurement.v1_unified_list('{}',NULL,NULL); RAISE EXCEPTION 'NULL_LIMIT_ACCEPTED'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM procurement.v1_unified_get('imported','PO-not-a-line-id'); RAISE EXCEPTION 'ID_ACCEPTED'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  p:=procurement.v1_unified_list('{}',1,NULL); c:=p->'next_cursor';
  IF c<>'null'::jsonb THEN
    BEGIN PERFORM procurement.v1_unified_list('{"origin":"registered"}',1,c); RAISE EXCEPTION 'CROSS_FILTER_CURSOR'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
    BEGIN PERFORM procurement.v1_unified_list('{}',1,c||'{"source_sha256":"wrong"}'); RAISE EXCEPTION 'CROSS_SOURCE_CURSOR'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  END IF;
  IF procurement.v1_unified_get('registered','00000000-0000-4000-8000-000000000000') IS NOT NULL THEN RAISE EXCEPTION 'ABSENT_FIXTURE_ID_NOT_ABSENT'; END IF;
  RAISE NOTICE 'Read-only unified history checks completed: % imported, % registered. No write or inference executed.',imported,registered;
END $test$;
ROLLBACK;
-- Additional controlled-fixture validation (separate authorization, never performed here):
-- duplicate po_id with distinct line_number/occurrence; equal dates across both origins;
-- price with fractional decimals; known absent UUID. The traversal above tests every
-- actual tie/decimal in the existing source, but absence of a fixture is not coverage.
