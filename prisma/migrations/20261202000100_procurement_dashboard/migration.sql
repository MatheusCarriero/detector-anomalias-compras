BEGIN;
SET LOCAL search_path=pg_catalog;
DO $guard$
DECLARE n oid; owner_id oid; runtime_id oid;
  interfaces text[] := ARRAY['procurement.v1_catalog()','procurement.v1_get(uuid,boolean)',
    'procurement.v1_create(jsonb)','procurement.v1_snapshot(uuid)',
    'procurement.v1_list(integer,timestamp with time zone,uuid)',
    'procurement.v1_unified_list(jsonb,integer,jsonb)','procurement.v1_unified_get(text,text)','procurement.v1_imported_snapshot(text)','procurement.v1_analysis_save(jsonb)','procurement.v1_analysis_list(text,text,integer)'];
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
    OR (SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace=n AND relkind='r')<>4
    OR (SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace=n AND relkind='r'
      AND relname=ANY(ARRAY['source_version','historical_line','operation','analysis_result']))<>4
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.relnamespace=n AND c.relkind IN ('r','p','v','m','f','S')
      AND (c.relowner<>owner_id OR c.relkind<>'r'
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a WHERE a.grantee<>owner_id)
        OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute col CROSS JOIN LATERAL pg_catalog.aclexplode(col.attacl) a
          WHERE col.attrelid=c.oid AND a.grantee<>owner_id)
        OR EXISTS(SELECT 1 FROM pg_catalog.unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) privilege
          WHERE pg_catalog.has_table_privilege(runtime_id,c.oid,privilege))
        OR EXISTS(SELECT 1 FROM pg_catalog.unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) privilege
          WHERE pg_catalog.has_any_column_privilege(runtime_id,c.oid,privilege))))
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n)<>15
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n AND oid::regprocedure::text=ANY(interfaces))<>10
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n AND oid::regprocedure::text=ANY(ARRAY[
      'procurement.immutable()','procurement.line_guard()','procurement.publish_guard()',
      'procurement.require_source()','procurement.receipt(procurement.operation)']))<>5
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.pronamespace=n AND
      (p.proowner<>owner_id OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] OR p.prokind<>'f'
        OR p.provolatile IS DISTINCT FROM (CASE WHEN p.proname IN ('immutable','line_guard','publish_guard','v1_create','v1_analysis_save') THEN 'v' ELSE 's' END)::"char"
        OR NOT pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')
        OR p.prosecdef IS DISTINCT FROM (p.oid::regprocedure::text=ANY(interfaces))
        OR pg_catalog.has_function_privilege(runtime_id,p.oid,'EXECUTE') IS DISTINCT FROM (p.oid::regprocedure::text=ANY(interfaces))
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          WHERE a.grantee<>owner_id AND (a.grantee<>runtime_id OR a.is_grantable OR NOT(p.oid::regprocedure::text=ANY(interfaces)))))) THEN
    RAISE EXCEPTION 'PROC_PERMISSION' USING ERRCODE='42501';
  END IF;
END $guard$;

-- Indicadores agregados da fonte publicada; nenhuma inferencia ou alteracao de dados.
CREATE FUNCTION procurement.v1_dashboard() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $dashboard$
DECLARE source text; imported_count bigint; registered_count bigint; result jsonb;
BEGIN
  source := procurement.require_source();
  SELECT count(*) INTO imported_count FROM procurement.historical_line WHERE source_sha256=source;
  SELECT count(*) INTO registered_count FROM procurement.operation WHERE source_sha256=source;
  SELECT jsonb_build_object(
    'total',count(*),
    'available',count(*) FILTER (WHERE status='available'),
    'unavailable',count(*) FILTER (WHERE status='unavailable'),
    'distinct_operations',count(DISTINCT (origin,operation_id)),
    'imported',count(*) FILTER (WHERE origin='imported'),
    'registered',count(*) FILTER (WHERE origin='registered')
  ) INTO result FROM procurement.analysis_result WHERE source_sha256=source;
  RETURN jsonb_build_object('contract','procurement-dashboard/1.0','source_sha256',source,
    'origin','synthetic','purchases',jsonb_build_object('total',imported_count+registered_count,
      'imported',imported_count,'registered',registered_count),'analyses',result);
END $dashboard$;
REVOKE ALL ON FUNCTION procurement.v1_dashboard() FROM PUBLIC,detector_runtime;
DO $acl$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_proc p
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
    WHERE p.oid='procurement.v1_dashboard()'::regprocedure AND a.grantee<>p.proowner) THEN
    RAISE EXCEPTION 'PROC_DEFAULT_ACL' USING ERRCODE='42501';
  END IF;
END $acl$;
GRANT EXECUTE ON FUNCTION procurement.v1_dashboard() TO detector_runtime;

DO $postflight$
DECLARE n oid; owner_id oid; runtime_id oid;
  interfaces text[] := ARRAY['procurement.v1_catalog()','procurement.v1_get(uuid,boolean)',
    'procurement.v1_create(jsonb)','procurement.v1_snapshot(uuid)',
    'procurement.v1_list(integer,timestamp with time zone,uuid)',
    'procurement.v1_unified_list(jsonb,integer,jsonb)','procurement.v1_unified_get(text,text)','procurement.v1_imported_snapshot(text)','procurement.v1_analysis_save(jsonb)','procurement.v1_analysis_list(text,text,integer)','procurement.v1_dashboard()'];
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
    OR (SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace=n AND relkind='r')<>4
    OR (SELECT count(*) FROM pg_catalog.pg_class WHERE relnamespace=n AND relkind='r'
      AND relname=ANY(ARRAY['source_version','historical_line','operation','analysis_result']))<>4
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.relnamespace=n AND c.relkind IN ('r','p','v','m','f','S')
      AND (c.relowner<>owner_id OR c.relkind<>'r'
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a WHERE a.grantee<>owner_id)
        OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute col CROSS JOIN LATERAL pg_catalog.aclexplode(col.attacl) a
          WHERE col.attrelid=c.oid AND a.grantee<>owner_id)
        OR EXISTS(SELECT 1 FROM pg_catalog.unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) privilege
          WHERE pg_catalog.has_table_privilege(runtime_id,c.oid,privilege))
        OR EXISTS(SELECT 1 FROM pg_catalog.unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) privilege
          WHERE pg_catalog.has_any_column_privilege(runtime_id,c.oid,privilege))))
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n)<>16
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n AND oid::regprocedure::text=ANY(interfaces))<>11
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n AND oid::regprocedure::text=ANY(ARRAY[
      'procurement.immutable()','procurement.line_guard()','procurement.publish_guard()',
      'procurement.require_source()','procurement.receipt(procurement.operation)']))<>5
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.pronamespace=n AND
      (p.proowner<>owner_id OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog'] OR p.prokind<>'f'
        OR p.provolatile IS DISTINCT FROM (CASE WHEN p.proname IN ('immutable','line_guard','publish_guard','v1_create','v1_analysis_save') THEN 'v' ELSE 's' END)::"char"
        OR NOT pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE')
        OR p.prosecdef IS DISTINCT FROM (p.oid::regprocedure::text=ANY(interfaces))
        OR pg_catalog.has_function_privilege(runtime_id,p.oid,'EXECUTE') IS DISTINCT FROM (p.oid::regprocedure::text=ANY(interfaces))
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          WHERE a.grantee<>owner_id AND (a.grantee<>runtime_id OR a.is_grantable OR NOT(p.oid::regprocedure::text=ANY(interfaces)))))) THEN
    RAISE EXCEPTION 'PROC_PERMISSION' USING ERRCODE='42501';
  END IF;
END $postflight$;
COMMIT;
