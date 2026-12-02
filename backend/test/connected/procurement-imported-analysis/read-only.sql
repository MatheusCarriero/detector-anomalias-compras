-- Manual validation after the sixth migration, as detector_runtime only.
-- Does not execute inference, provision, import, or modify data.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='120s';
SET LOCAL lock_timeout='3s';
DO $test$
DECLARE
  source constant text := 'fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21';
  allowed constant text[] := ARRAY['procurement.v1_catalog()','procurement.v1_get(uuid,boolean)',
    'procurement.v1_create(jsonb)','procurement.v1_snapshot(uuid)',
    'procurement.v1_list(integer,timestamp with time zone,uuid)',
    'procurement.v1_unified_list(jsonb,integer,jsonb)','procurement.v1_unified_get(text,text)',
    'procurement.v1_imported_snapshot(text)'];
  private constant text[] := ARRAY['procurement.immutable()','procurement.line_guard()','procurement.publish_guard()',
    'procurement.require_source()','procurement.receipt(procurement.operation)'];
  raw_keys constant text[] := ARRAY['po_id','order_date','promised_delivery_date','actual_delivery_date','supplier_id','supplier_name',
    'supplier_country','category','item','business_unit','unit_price','quantity','line_total','payment_terms','on_contract','quality_rejected'];
  p jsonb; q jsonb; s jsonb; op jsonb; d jsonb; h jsonb; r jsonb; f jsonb; c jsonb; previous jsonb;
  t text; k text; requested text; old_id text; registered_id text;
  target_date date; start_date date; sample_date date;
  first_count bigint; checked integer:=0; refs integer; listed integer; pages integer; prior_line integer; ln integer;
  ids text[]; listed_ids text[]; reference_map jsonb; candidate_ids text[]:=ARRAY[]::text[];
BEGIN
  IF current_user<>'detector_runtime' OR session_user<>current_user
    OR current_database()<>'synthetic_detector_anomalias_compras_test'
    OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432
    OR current_setting('server_version_num')::integer NOT BETWEEN 180000 AND 189999
    OR current_setting('transaction_read_only')<>'on' THEN RAISE EXCEPTION 'IMPORTED_TEST_TARGET'; END IF;
  IF NOT pg_catalog.has_schema_privilege(current_user,'procurement','USAGE')
    OR pg_catalog.has_schema_privilege(current_user,'procurement','CREATE')
    OR pg_catalog.pg_has_role(current_user,'detector_migrator','MEMBER')
    OR pg_catalog.pg_has_role(current_user,'detector_migrator','SET')
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
    OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='procurement' AND nspowner='detector_migrator'::regrole)
    THEN RAISE EXCEPTION 'IMPORTED_RUNTIME_SECURITY'; END IF;
  IF (SELECT count(*) FROM pg_catalog.pg_class cl JOIN pg_catalog.pg_namespace n ON n.oid=cl.relnamespace WHERE n.nspname='procurement' AND cl.relkind='r')<>3
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_class cl JOIN pg_catalog.pg_namespace n ON n.oid=cl.relnamespace
      WHERE n.nspname='procurement' AND cl.relkind='r' AND (cl.relowner<>n.nspowner
        OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(cl.relacl,pg_catalog.acldefault('r',cl.relowner))) a WHERE a.grantee<>cl.relowner)
        OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute col CROSS JOIN LATERAL pg_catalog.aclexplode(col.attacl) a WHERE col.attrelid=cl.oid AND a.grantee<>cl.relowner)))
    THEN RAISE EXCEPTION 'IMPORTED_TABLE_SECURITY'; END IF;
  FOREACH t IN ARRAY ARRAY['procurement.source_version','procurement.historical_line','procurement.operation'] LOOP
    FOREACH k IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] LOOP
      IF pg_catalog.has_table_privilege(current_user,t,k) THEN RAISE EXCEPTION 'IMPORTED_TABLE_PRIVILEGE'; END IF;
    END LOOP;
    FOREACH k IN ARRAY ARRAY['SELECT','INSERT','UPDATE','REFERENCES'] LOOP
      IF pg_catalog.has_any_column_privilege(current_user,t,k) THEN RAISE EXCEPTION 'IMPORTED_COLUMN_PRIVILEGE'; END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM pg_catalog.pg_proc pp JOIN pg_catalog.pg_namespace n ON n.oid=pp.pronamespace WHERE n.nspname='procurement')<>13
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_proc pp JOIN pg_catalog.pg_namespace n ON n.oid=pp.pronamespace WHERE n.nspname='procurement' AND (
      pp.proowner<>n.nspowner OR pp.prokind<>'f' OR pp.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']
      OR pp.provolatile IS DISTINCT FROM (CASE WHEN pp.proname IN ('immutable','line_guard','publish_guard','v1_create') THEN 'v' ELSE 's' END)::"char"
      OR NOT(pp.oid::regprocedure::text=ANY(allowed||private))
      OR pp.prosecdef IS DISTINCT FROM (pp.oid::regprocedure::text=ANY(allowed))
      OR pg_catalog.has_function_privilege(current_user,pp.oid,'EXECUTE') IS DISTINCT FROM (pp.oid::regprocedure::text=ANY(allowed))
      OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(COALESCE(pp.proacl,pg_catalog.acldefault('f',pp.proowner))) a WHERE a.grantee<>pp.proowner
        AND (a.grantee<>'detector_runtime'::regrole OR a.is_grantable OR NOT(pp.oid::regprocedure::text=ANY(allowed))))))
    THEN RAISE EXCEPTION 'IMPORTED_FUNCTION_SECURITY'; END IF;
  FOREACH t IN ARRAY allowed LOOP
    IF NOT pg_catalog.has_function_privilege(current_user,t,'EXECUTE') THEN RAISE EXCEPTION 'MISSING_INTERFACE'; END IF;
  END LOOP;
  FOREACH t IN ARRAY private LOOP
    IF pg_catalog.has_function_privilege(current_user,t,'EXECUTE') THEN RAISE EXCEPTION 'PRIVATE_HELPER_EXPOSED'; END IF;
  END LOOP;
  BEGIN
    PERFORM 1 FROM procurement.historical_line LIMIT 1;
    RAISE EXCEPTION 'DIRECT_SELECT_ALLOWED';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  p:=procurement.v1_unified_list();
  IF p->>'source_sha256' IS DISTINCT FROM source OR (p->'counts'->>'imported')::bigint IS DISTINCT FROM 47128
    OR (p->'counts'->>'total')::bigint IS DISTINCT FROM 47133 OR (p->'counts'->>'registered')::bigint IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'IMPORTED_POPULATION_CHANGED'; END IF;
  -- Verify that earlier records remain accessible, but cannot be analyzed.
  p:=procurement.v1_unified_list(jsonb_build_object('origin','imported','date_to','2025-12-31'),1,NULL);
  old_id:=p->'items'->0->>'id';
  IF old_id IS NULL OR procurement.v1_unified_get('imported',old_id) IS NULL THEN RAISE EXCEPTION 'OLD_RECORD_MISSING'; END IF;
  BEGIN
    PERFORM procurement.v1_imported_snapshot(old_id); RAISE EXCEPTION 'OLD_PERIOD_ACCEPTED';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM<>'PROC_IMPORTED_PERIOD_INELIGIBLE' THEN RAISE; END IF;
  END;
  p:=procurement.v1_unified_list('{"origin":"registered"}'::jsonb,1,NULL);
  registered_id:=p->'items'->0->>'id';
  IF registered_id IS NULL OR procurement.v1_snapshot(registered_id::uuid) IS NULL THEN RAISE EXCEPTION 'REGISTERED_REGRESSION'; END IF;
  FOREACH requested IN ARRAY ARRAY[NULL::text,'',source||':00000',source||':47129',source||':1',upper(source)||':47128',repeat('0',64)||':47128',source||':47128 ',registered_id] LOOP
    BEGIN
      PERFORM procurement.v1_imported_snapshot(requested); RAISE EXCEPTION 'INVALID_ID_ACCEPTED';
    EXCEPTION WHEN invalid_parameter_value THEN IF SQLERRM<>'PROC_INVALID' THEN RAISE; END IF;
    END;
  END LOOP;
  -- Three sample dates cover the first and last allowed date, plus an intermediate date.
  FOREACH sample_date IN ARRAY ARRAY[DATE '2026-01-01',DATE '2026-03-11',DATE '2026-06-30'] LOOP
    p:=procurement.v1_unified_list(jsonb_build_object('origin','imported','date_from',sample_date::text,'date_to',sample_date::text),1,NULL);
    requested:=p->'items'->0->>'id';
    IF requested IS NULL THEN RAISE EXCEPTION 'SAMPLE_DATE_NO_DATA: %',sample_date; END IF;
    candidate_ids:=array_append(candidate_ids,requested);
  END LOOP;
  FOREACH requested IN ARRAY candidate_ids LOOP
    s:=procurement.v1_imported_snapshot(requested);
    IF jsonb_typeof(s) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(s))<>10
      OR NOT(s ?& ARRAY['contract','origin','source_sha256','source_count','published','operation','history','history_count','window','snapshot_at'])
      OR s->>'contract' IS DISTINCT FROM 'procurement-imported-snapshot/1.0' OR s->>'origin' IS DISTINCT FROM 'imported'
      OR s->>'source_sha256' IS DISTINCT FROM source OR s->'source_count' IS DISTINCT FROM '47128'::jsonb OR s->'published' IS DISTINCT FROM 'true'::jsonb
      OR s->>'snapshot_at' IS DISTINCT FROM to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      THEN RAISE EXCEPTION 'SNAPSHOT_ENVELOPE'; END IF;
    op:=s->'operation'; d:=procurement.v1_unified_get('imported',requested);
    IF jsonb_typeof(op) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(op))<>4
      OR op IS DISTINCT FROM jsonb_build_object('id',d->'id','line_number',d->'line_number','occurrence',d->'occurrence','original',d->'original')
      THEN RAISE EXCEPTION 'TARGET_IDENTITY_OR_ORIGINAL'; END IF;
    target_date:=(op->'original'->>'order_date')::date; start_date:=target_date-90;
    IF s->'window' IS DISTINCT FROM jsonb_build_object('start',start_date::text,'end',target_date::text)
      OR jsonb_typeof(s->'history') IS DISTINCT FROM 'array' OR s->'history_count' IS DISTINCT FROM to_jsonb(jsonb_array_length(s->'history'))
      THEN RAISE EXCEPTION 'WINDOW_OR_COUNT'; END IF;
    refs:=jsonb_array_length(s->'history'); prior_line:=0; ids:=ARRAY[]::text[]; reference_map:='{}'::jsonb;
    FOR h IN SELECT value FROM jsonb_array_elements(s->'history') LOOP
      IF jsonb_typeof(h) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(h))<>3 OR NOT(h ?& ARRAY['line_number','occurrence','original'])
        OR jsonb_typeof(h->'line_number') IS DISTINCT FROM 'number' OR jsonb_typeof(h->'occurrence') IS DISTINCT FROM 'number'
        OR jsonb_typeof(h->'original') IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(h->'original'))<>16
        OR NOT((h->'original') ?& raw_keys) OR EXISTS(SELECT 1 FROM jsonb_each(h->'original') e WHERE jsonb_typeof(e.value)<>'string')
        THEN RAISE EXCEPTION 'REFERENCE_SCHEMA'; END IF;
      ln:=(h->>'line_number')::integer; t:=source||':'||lpad(ln::text,5,'0');
      IF ln<=prior_line OR ln>47128 OR (h->>'occurrence')::integer<1 OR t=requested
        OR (h->'original'->>'order_date')::date<start_date OR (h->'original'->>'order_date')::date>=target_date THEN RAISE EXCEPTION 'REFERENCE_ORDER_OR_LEAKAGE'; END IF;
      prior_line:=ln; ids:=array_append(ids,t); reference_map:=reference_map||jsonb_build_object(t,h->'original');
    END LOOP;
    -- Independently traverse the unified history filtered by the same inclusive dates.
    f:=jsonb_build_object('origin','imported','date_from',start_date::text,'date_to',(target_date-1)::text);
    c:=NULL; listed:=0; pages:=0; listed_ids:=ARRAY[]::text[]; first_count:=NULL;
    LOOP
      q:=procurement.v1_unified_list(f,100,c); pages:=pages+1;
      IF pages>472 THEN RAISE EXCEPTION 'PAGINATION_LIMIT'; END IF;
      IF first_count IS NULL THEN first_count:=(q->'counts'->>'total')::bigint; END IF;
      IF (q->'counts'->>'total')::bigint IS DISTINCT FROM refs OR (q->'counts'->>'imported')::bigint IS DISTINCT FROM refs
        OR (q->'counts'->>'registered')::bigint IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'REFERENCE_POPULATION_MISMATCH'; END IF;
      FOR r IN SELECT value FROM jsonb_array_elements(q->'items') LOOP
        t:=r->>'id'; h:=reference_map->t;
        IF r->>'origin' IS DISTINCT FROM 'imported' OR h IS NULL OR t=ANY(listed_ids) THEN RAISE EXCEPTION 'REFERENCE_MEMBERSHIP'; END IF;
        FOREACH k IN ARRAY ARRAY['order_date','item','supplier_id','business_unit'] LOOP
          IF r->>k IS DISTINCT FROM h->>k THEN RAISE EXCEPTION 'REFERENCE_FIELDS'; END IF;
        END LOOP;
        FOREACH k IN ARRAY ARRAY['quantity','unit_price','line_total'] LOOP
          IF (r->>k)::numeric IS DISTINCT FROM (h->>k)::numeric THEN RAISE EXCEPTION 'REFERENCE_DECIMAL'; END IF;
        END LOOP;
        listed_ids:=array_append(listed_ids,t); listed:=listed+1;
      END LOOP;
      previous:=c; c:=q->'next_cursor'; EXIT WHEN c='null'::jsonb;
      IF c IS NULL OR c IS NOT DISTINCT FROM previous THEN RAISE EXCEPTION 'REFERENCE_CURSOR'; END IF;
    END LOOP;
    IF listed<>refs OR EXISTS(SELECT unnest(ids) EXCEPT SELECT unnest(listed_ids)) OR EXISTS(SELECT unnest(listed_ids) EXCEPT SELECT unnest(ids)) THEN RAISE EXCEPTION 'REFERENCE_SET_MISMATCH'; END IF;
    -- Compare every original field for both ends of the reference window's line ordering.
    IF refs>0 THEN
      FOREACH t IN ARRAY ARRAY[ids[1],ids[refs]] LOOP
        d:=procurement.v1_unified_get('imported',t);
        IF d->'original' IS DISTINCT FROM reference_map->t THEN RAISE EXCEPTION 'REFERENCE_ORIGINAL_MISMATCH'; END IF;
      END LOOP;
    END IF;
    checked:=checked+1; RAISE NOTICE 'Imported snapshot %: % references, % pages, interval [%, %).',requested,refs,pages,start_date,target_date;
  END LOOP;
  IF checked<>3 THEN RAISE EXCEPTION 'SAMPLE_COUNT'; END IF;
  p:=procurement.v1_unified_list();
  IF p->'counts' IS DISTINCT FROM '{"total":47133,"imported":47128,"registered":5}'::jsonb THEN RAISE EXCEPTION 'FINAL_POPULATION'; END IF;
  RAISE NOTICE 'Imported snapshot checks completed: 3 samples, 47128 imported, 5 registered. No write or inference executed.';
END $test$;
ROLLBACK;
