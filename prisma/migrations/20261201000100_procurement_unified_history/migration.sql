BEGIN;
SET LOCAL search_path=pg_catalog;
DO $guard$
DECLARE n oid; owner_id oid; runtime_id oid;
  interfaces text[] := ARRAY['procurement.v1_catalog()','procurement.v1_get(uuid,boolean)',
    'procurement.v1_create(jsonb)','procurement.v1_snapshot(uuid)',
    'procurement.v1_list(integer,timestamp with time zone,uuid)'];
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
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n)<>10
    OR (SELECT count(*) FROM pg_catalog.pg_proc WHERE pronamespace=n AND oid::regprocedure::text=ANY(interfaces))<>5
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

-- Identity: imported = source SHA-256 + ':' + five-digit source line; registered = UUID.
-- Cursor is transparent, not a credential. Its canonical filters must match the request.
-- Each call has a statement snapshot; independent calls do not share a frozen snapshot.
CREATE FUNCTION procurement.v1_unified_list(
  p_filters jsonb DEFAULT '{}'::jsonb, p_limit integer DEFAULT 20, p_cursor jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $list$
DECLARE
  source text; filters jsonb; k text; d date; from_date date; to_date date;
  after_date date; after_origin text; after_id text; result jsonb; boundary_valid boolean;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR jsonb_typeof(p_filters) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_filters) x(k)
    WHERE x.k<>ALL(ARRAY['origin','date_from','date_to','item','supplier_id','business_unit','search'])) THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
  END IF;
  filters:=jsonb_build_object('origin','all','date_from',NULL,'date_to',NULL,
    'item',NULL,'supplier_id',NULL,'business_unit',NULL,'search',NULL)||p_filters;
  IF jsonb_typeof(filters->'origin') IS DISTINCT FROM 'string' OR filters->>'origin' NOT IN ('all','imported','registered') THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
  END IF;
  FOREACH k IN ARRAY ARRAY['date_from','date_to','item','supplier_id','business_unit','search'] LOOP
    IF filters->k='null'::jsonb THEN CONTINUE; END IF;
    IF jsonb_typeof(filters->k) IS DISTINCT FROM 'string' OR length(filters->>k) NOT BETWEEN 1 AND 200
      OR btrim(filters->>k)<>filters->>k OR (filters->>k) ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
    END IF;
  END LOOP;
  IF filters->>'supplier_id' IS NOT NULL AND (filters->>'supplier_id') !~ '^SUP-[0-9]{3}$' THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
  END IF;
  BEGIN
    FOREACH k IN ARRAY ARRAY['date_from','date_to'] LOOP
      IF filters->>k IS NULL THEN CONTINUE; END IF;
      IF (filters->>k) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'invalid date' USING ERRCODE='22007'; END IF;
      d:=(filters->>k)::date;
      IF to_char(d,'YYYY-MM-DD')<>filters->>k THEN RAISE EXCEPTION 'invalid date' USING ERRCODE='22007'; END IF;
    END LOOP;
    from_date:=(filters->>'date_from')::date; to_date:=(filters->>'date_to')::date;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
  END;
  IF from_date>to_date THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  source:=procurement.require_source();
  IF p_cursor IS NOT NULL THEN
    IF jsonb_typeof(p_cursor) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(p_cursor))<>6
      OR NOT(p_cursor ?& ARRAY['contract','source_sha256','filters','order_date','origin','id'])
      OR p_cursor->>'contract' IS DISTINCT FROM 'procurement-unified-history/1.0'
      OR p_cursor->>'source_sha256' IS DISTINCT FROM source OR p_cursor->'filters' IS DISTINCT FROM filters
      OR jsonb_typeof(p_cursor->'order_date') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_cursor->'origin') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_cursor->'id') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
    END IF;
    after_origin:=p_cursor->>'origin'; after_id:=p_cursor->>'id';
    IF after_origin NOT IN ('imported','registered')
      OR (after_origin='imported' AND after_id !~ ('^'||source||':[0-9]{5}$'))
      OR (after_origin='registered' AND after_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
    END IF;
    IF after_origin='imported' THEN
      IF right(after_id,5)::integer NOT BETWEEN 1 AND 47128 THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    END IF;
    BEGIN
      IF p_cursor->>'order_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'invalid date' USING ERRCODE='22007'; END IF;
      after_date:=(p_cursor->>'order_date')::date;
      IF after_date NOT BETWEEN DATE '2023-01-01' AND DATE '2026-06-30' THEN RAISE EXCEPTION 'invalid date' USING ERRCODE='22007'; END IF;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
    END;
  END IF;
  WITH combined AS (
    SELECT 'imported'::text COLLATE "C" AS origin, (h.source_sha256||':'||lpad(h.line_number::text,5,'0')) COLLATE "C" AS id,
      h.order_date,h.item,h.supplier_id,h.business_unit,h.quantity,h.unit_price::text AS unit_price,h.line_total::text AS line_total
    FROM procurement.historical_line h WHERE h.source_sha256=source
    UNION ALL
    SELECT 'registered'::text COLLATE "C",o.id::text COLLATE "C",o.order_date,o.item,o.supplier_id,o.business_unit,
      o.quantity,o.original_request->>'unit_price',o.line_total::text
    FROM procurement.operation o WHERE o.source_sha256=source
  ), filtered AS MATERIALIZED (
    SELECT c.* FROM combined c
    WHERE (filters->>'origin'='all' OR c.origin=filters->>'origin')
      AND (from_date IS NULL OR c.order_date>=from_date) AND (to_date IS NULL OR c.order_date<=to_date)
      AND (filters->>'item' IS NULL OR c.item=filters->>'item')
      AND (filters->>'supplier_id' IS NULL OR c.supplier_id=filters->>'supplier_id')
      AND (filters->>'business_unit' IS NULL OR c.business_unit=filters->>'business_unit')
      -- strpos performs literal substring matching: %, _ and backslash are not wildcards.
      AND (filters->>'search' IS NULL OR strpos(lower(c.item),lower(filters->>'search'))>0
        OR strpos(lower(c.supplier_id),lower(filters->>'search'))>0 OR strpos(lower(c.business_unit),lower(filters->>'search'))>0)
  ), candidates AS (
    SELECT f.* FROM filtered f
    WHERE p_cursor IS NULL OR (f.order_date,f.origin,f.id)<(after_date,after_origin COLLATE "C",after_id COLLATE "C")
    ORDER BY f.order_date DESC,f.origin COLLATE "C" DESC,f.id COLLATE "C" DESC LIMIT p_limit+1
  ), selected AS (
    SELECT c.* FROM candidates c ORDER BY c.order_date DESC,c.origin COLLATE "C" DESC,c.id COLLATE "C" DESC LIMIT p_limit
  ), totals AS (
    SELECT count(*) AS total,count(*) FILTER(WHERE origin='imported') AS imported,
      count(*) FILTER(WHERE origin='registered') AS registered FROM filtered
  )
  SELECT jsonb_build_object('contract','procurement-unified-history/1.0','source_sha256',source,
    'source_origin','synthetic','monetary_unit','unspecified_source_unit','filters',filters,
    'counts',jsonb_build_object('total',t.total,'imported',t.imported,'registered',t.registered),
    'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('origin',s.origin,'id',s.id,
      'order_date',to_char(s.order_date,'YYYY-MM-DD'),'item',s.item,'supplier_id',s.supplier_id,
      'business_unit',s.business_unit,'quantity',s.quantity,'unit_price',s.unit_price,'line_total',s.line_total)
      ORDER BY s.order_date DESC,s.origin COLLATE "C" DESC,s.id COLLATE "C" DESC) FROM selected s),'[]'::jsonb),
    'next_cursor',CASE WHEN (SELECT count(*) FROM candidates)>p_limit THEN
      (SELECT jsonb_build_object('contract','procurement-unified-history/1.0','source_sha256',source,'filters',filters,
        'order_date',to_char(s.order_date,'YYYY-MM-DD'),'origin',s.origin,'id',s.id) FROM selected s
        ORDER BY s.order_date ASC,s.origin COLLATE "C" ASC,s.id COLLATE "C" ASC LIMIT 1) ELSE NULL END),
    p_cursor IS NULL OR EXISTS(SELECT 1 FROM filtered f WHERE f.order_date=after_date AND f.origin=after_origin AND f.id=after_id)
    INTO result,boundary_valid FROM totals t;
  IF NOT boundary_valid THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  RETURN result;
END $list$;

CREATE FUNCTION procurement.v1_unified_get(p_origin text,p_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $get$
DECLARE source text; h procurement.historical_line; o procurement.operation; content jsonb; k text;
BEGIN
  IF p_origin IS NULL OR p_origin NOT IN ('imported','registered') OR p_id IS NULL OR length(p_id)>70 THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
  END IF;
  source:=procurement.require_source();
  IF p_origin='imported' THEN
    IF p_id !~ ('^'||source||':[0-9]{5}$') THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    IF right(p_id,5)::integer NOT BETWEEN 1 AND 47128 THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    SELECT * INTO h FROM procurement.historical_line WHERE source_sha256=source AND line_number=right(p_id,5)::integer;
    IF NOT FOUND THEN RETURN NULL; END IF;
    content:='{}'::jsonb;
    FOREACH k IN ARRAY ARRAY['po_id','order_date','promised_delivery_date','actual_delivery_date','supplier_id','supplier_name',
      'supplier_country','category','item','business_unit','unit_price','quantity','line_total','payment_terms','on_contract','quality_rejected'] LOOP
      content:=content||jsonb_build_object(k,h.original->k);
    END LOOP;
    RETURN jsonb_build_object('contract','procurement-unified-history/1.0','source_sha256',source,
      'source_origin','synthetic','monetary_unit','unspecified_source_unit','origin',p_origin,'id',p_id,
      'line_number',h.line_number,'occurrence',h.occurrence,'original',content);
  END IF;
  IF p_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
  END IF;
  SELECT * INTO o FROM procurement.operation WHERE source_sha256=source AND id=p_id::uuid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('contract','procurement-unified-history/1.0','source_sha256',source,
    'source_origin','synthetic','monetary_unit','unspecified_source_unit','origin',p_origin,'id',p_id,
    'operation',procurement.receipt(o));
END $get$;

REVOKE ALL ON FUNCTION procurement.v1_unified_list(jsonb,integer,jsonb),procurement.v1_unified_get(text,text) FROM PUBLIC,detector_runtime;
-- Refuse unexpected owner defaults; never change global default privileges.
DO $acl$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_proc p
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
    WHERE p.oid IN ('procurement.v1_unified_list(jsonb,integer,jsonb)'::regprocedure,'procurement.v1_unified_get(text,text)'::regprocedure)
      AND a.grantee<>p.proowner) THEN
    RAISE EXCEPTION 'PROC_DEFAULT_ACL' USING ERRCODE='42501';
  END IF;
END $acl$;
GRANT EXECUTE ON FUNCTION procurement.v1_unified_list(jsonb,integer,jsonb),procurement.v1_unified_get(text,text) TO detector_runtime;
COMMIT;
