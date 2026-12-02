BEGIN;
SET LOCAL search_path=pg_catalog;
DO $guard$
DECLARE n oid; owner_id oid; runtime_id oid;
  interfaces text[] := ARRAY['procurement.v1_catalog()','procurement.v1_get(uuid,boolean)',
    'procurement.v1_create(jsonb)','procurement.v1_snapshot(uuid)',
    'procurement.v1_list(integer,timestamp with time zone,uuid)',
    'procurement.v1_unified_list(jsonb,integer,jsonb)','procurement.v1_unified_get(text,text)'];
BEGIN
  IF current_user <> 'detector_migrator' OR session_user <> current_user
    OR current_database() <> 'synthetic_detector_anomalias_compras_test'
    OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432
    OR current_setting('server_version_num')::integer NOT BETWEEN 180000 AND 189999 THEN
    RAISE EXCEPTION 'PROC_TARGET' USING ERRCODE='42501';
  END IF;
  SELECT oid INTO owner_id FROM pg_catalog.pg_roles WHERE rolname=current_user
    AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls);
  SELECT oid INTO runtime_id FROM pg_catalog.pg_roles WHERE rolname='detector_runtime'
    AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls);
  SELECT oid INTO n FROM pg_catalog.pg_namespace WHERE nspname='procurement' AND nspowner=owner_id;
  IF owner_id IS NULL OR runtime_id IS NULL OR n IS NULL
    OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='app' AND nspowner=owner_id)
    OR pg_catalog.pg_has_role(runtime_id,owner_id,'MEMBER') OR pg_catalog.pg_has_role(runtime_id,owner_id,'SET')
    OR NOT pg_catalog.has_schema_privilege(runtime_id,n,'USAGE')
    OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode((SELECT COALESCE(nspacl,pg_catalog.acldefault('n',nspowner))
      FROM pg_catalog.pg_namespace WHERE oid=n)) a WHERE a.privilege_type='CREATE' AND a.grantee<>owner_id)
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.oid<>owner_id AND NOT r.rolsuper
      AND (pg_catalog.has_schema_privilege(r.oid,n,'CREATE') OR pg_catalog.pg_has_role(r.oid,owner_id,'SET')))
    OR (SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace=n AND relkind='r')<>3
    OR (SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace=n AND relkind='r'
      AND relname=ANY(ARRAY['source_version','historical_line','operation']))<>3
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.relnamespace=n AND c.relkind IN ('r','p','v','m','f','S')
      AND (c.relowner<>owner_id OR c.relkind<>'r'
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a WHERE a.grantee<>owner_id)
        OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute col CROSS JOIN LATERAL pg_catalog.aclexplode(col.attacl) a
          WHERE col.attrelid=c.oid AND a.grantee<>owner_id)
        OR EXISTS(SELECT 1 FROM pg_catalog.unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) privilege
          WHERE pg_catalog.has_table_privilege(runtime_id,c.oid,privilege))
        OR EXISTS(SELECT 1 FROM pg_catalog.unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) privilege
          WHERE pg_catalog.has_any_column_privilege(runtime_id,c.oid,privilege))))
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n)<>12
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n AND oid::regprocedure::text=ANY(interfaces))<>7
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n AND oid::regprocedure::text=ANY(ARRAY[
      'procurement.immutable()','procurement.line_guard()','procurement.publish_guard()',
      'procurement.require_source()','procurement.receipt(procurement.operation)']))<>5
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.pronamespace=n AND
      (p.proowner<>owner_id OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] OR p.prokind<>'f'
        OR p.provolatile IS DISTINCT FROM (CASE WHEN p.proname IN ('immutable','line_guard','publish_guard','v1_create') THEN 'v' ELSE 's' END)::"char"
        OR NOT pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')
        OR p.prosecdef IS DISTINCT FROM (p.oid::regprocedure::text=ANY(interfaces))
        OR pg_catalog.has_function_privilege(runtime_id,p.oid,'EXECUTE') IS DISTINCT FROM (p.oid::regprocedure::text=ANY(interfaces))
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          WHERE a.grantee<>owner_id AND (a.grantee<>runtime_id OR a.is_grantable OR NOT(p.oid::regprocedure::text=ANY(interfaces)))))) THEN
    RAISE EXCEPTION 'PROC_PERMISSION' USING ERRCODE='42501';
  END IF;
END $guard$;

-- One statement snapshot; imported source lines alone form the historical context.
CREATE FUNCTION procurement.v1_imported_snapshot(p_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $snapshot$
DECLARE
  source text; target procurement.historical_line; operation_original jsonb; rows jsonb;
  original_keys text[] := ARRAY['po_id','order_date','promised_delivery_date','actual_delivery_date',
    'supplier_id','supplier_name','supplier_country','category','item','business_unit',
    'unit_price','quantity','line_total','payment_terms','on_contract','quality_rejected'];
BEGIN
  IF p_id IS NULL OR length(p_id)<>70
    OR p_id !~ '^fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21:[0-9]{5}$' THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
  END IF;
  IF right(p_id,5)::integer NOT BETWEEN 1 AND 47128 THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
  END IF;
  source:=procurement.require_source();
  SELECT * INTO target FROM procurement.historical_line
    WHERE source_sha256=source AND line_number=right(p_id,5)::integer;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF target.order_date NOT BETWEEN DATE '2026-01-01' AND DATE '2026-06-30' THEN
    RAISE EXCEPTION 'PROC_IMPORTED_PERIOD_INELIGIBLE' USING ERRCODE='22023';
  END IF;
  -- The immutable source's line_guard validates the sixteen original strings.
  -- Project the allowlist explicitly, including for every historical reference.
  SELECT jsonb_object_agg(k,target.original->k) INTO operation_original
    FROM pg_catalog.unnest(original_keys) AS keys(k);
  SELECT COALESCE(jsonb_agg(jsonb_build_object('line_number',h.line_number,
    'occurrence',h.occurrence,'original',(SELECT jsonb_object_agg(k,h.original->k)
      FROM pg_catalog.unnest(original_keys) AS keys(k))) ORDER BY h.line_number),'[]'::jsonb)
    INTO rows FROM procurement.historical_line h
    WHERE h.source_sha256=source AND h.line_number<>target.line_number
      AND h.order_date>=target.order_date-90 AND h.order_date<target.order_date;
  RETURN jsonb_build_object('contract','procurement-imported-snapshot/1.0','origin','imported',
    'source_sha256',source,'source_count',47128,'published',true,
    'operation',jsonb_build_object('id',p_id,'line_number',target.line_number,
      'occurrence',target.occurrence,'original',operation_original),
    'history',rows,'history_count',jsonb_array_length(rows),
    'window',jsonb_build_object('start',to_char(target.order_date-90,'YYYY-MM-DD'),
      'end',to_char(target.order_date,'YYYY-MM-DD')),
    'snapshot_at',to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END $snapshot$;

REVOKE ALL ON FUNCTION procurement.v1_imported_snapshot(text) FROM PUBLIC,detector_runtime;
DO $acl$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_proc p
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
    WHERE p.oid='procurement.v1_imported_snapshot(text)'::regprocedure AND a.grantee<>p.proowner) THEN
    RAISE EXCEPTION 'PROC_DEFAULT_ACL' USING ERRCODE='42501';
  END IF;
END $acl$;
GRANT EXECUTE ON FUNCTION procurement.v1_imported_snapshot(text) TO detector_runtime;
DO $postflight$
DECLARE n oid; owner_id oid; runtime_id oid;
  interfaces text[] := ARRAY['procurement.v1_catalog()','procurement.v1_get(uuid,boolean)',
    'procurement.v1_create(jsonb)','procurement.v1_snapshot(uuid)',
    'procurement.v1_list(integer,timestamp with time zone,uuid)',
    'procurement.v1_unified_list(jsonb,integer,jsonb)','procurement.v1_unified_get(text,text)','procurement.v1_imported_snapshot(text)'];
BEGIN
  IF current_user <> 'detector_migrator' OR session_user <> current_user
    OR current_database() <> 'synthetic_detector_anomalias_compras_test'
    OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432
    OR current_setting('server_version_num')::integer NOT BETWEEN 180000 AND 189999 THEN
    RAISE EXCEPTION 'PROC_TARGET' USING ERRCODE='42501';
  END IF;
  SELECT oid INTO owner_id FROM pg_catalog.pg_roles WHERE rolname=current_user
    AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls);
  SELECT oid INTO runtime_id FROM pg_catalog.pg_roles WHERE rolname='detector_runtime'
    AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls);
  SELECT oid INTO n FROM pg_catalog.pg_namespace WHERE nspname='procurement' AND nspowner=owner_id;
  IF owner_id IS NULL OR runtime_id IS NULL OR n IS NULL
    OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='app' AND nspowner=owner_id)
    OR pg_catalog.pg_has_role(runtime_id,owner_id,'MEMBER') OR pg_catalog.pg_has_role(runtime_id,owner_id,'SET')
    OR NOT pg_catalog.has_schema_privilege(runtime_id,n,'USAGE')
    OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode((SELECT COALESCE(nspacl,pg_catalog.acldefault('n',nspowner))
      FROM pg_catalog.pg_namespace WHERE oid=n)) a WHERE a.privilege_type='CREATE' AND a.grantee<>owner_id)
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.oid<>owner_id AND NOT r.rolsuper
      AND (pg_catalog.has_schema_privilege(r.oid,n,'CREATE') OR pg_catalog.pg_has_role(r.oid,owner_id,'SET')))
    OR (SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace=n AND relkind='r')<>3
    OR (SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace=n AND relkind='r'
      AND relname=ANY(ARRAY['source_version','historical_line','operation']))<>3
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.relnamespace=n AND c.relkind IN ('r','p','v','m','f','S')
      AND (c.relowner<>owner_id OR c.relkind<>'r'
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a WHERE a.grantee<>owner_id)
        OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute col CROSS JOIN LATERAL pg_catalog.aclexplode(col.attacl) a
          WHERE col.attrelid=c.oid AND a.grantee<>owner_id)
        OR EXISTS(SELECT 1 FROM pg_catalog.unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) privilege
          WHERE pg_catalog.has_table_privilege(runtime_id,c.oid,privilege))
        OR EXISTS(SELECT 1 FROM pg_catalog.unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) privilege
          WHERE pg_catalog.has_any_column_privilege(runtime_id,c.oid,privilege))))
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n)<>13
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n AND oid::regprocedure::text=ANY(interfaces))<>8
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n AND oid::regprocedure::text=ANY(ARRAY[
      'procurement.immutable()','procurement.line_guard()','procurement.publish_guard()',
      'procurement.require_source()','procurement.receipt(procurement.operation)']))<>5
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.pronamespace=n AND
      (p.proowner<>owner_id OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] OR p.prokind<>'f'
        OR p.provolatile IS DISTINCT FROM (CASE WHEN p.proname IN ('immutable','line_guard','publish_guard','v1_create') THEN 'v' ELSE 's' END)::"char"
        OR NOT pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')
        OR p.prosecdef IS DISTINCT FROM (p.oid::regprocedure::text=ANY(interfaces))
        OR pg_catalog.has_function_privilege(runtime_id,p.oid,'EXECUTE') IS DISTINCT FROM (p.oid::regprocedure::text=ANY(interfaces))
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          WHERE a.grantee<>owner_id AND (a.grantee<>runtime_id OR a.is_grantable OR NOT(p.oid::regprocedure::text=ANY(interfaces)))))) THEN
    RAISE EXCEPTION 'PROC_PERMISSION' USING ERRCODE='42501';
  END IF;
END $postflight$;
COMMIT;
