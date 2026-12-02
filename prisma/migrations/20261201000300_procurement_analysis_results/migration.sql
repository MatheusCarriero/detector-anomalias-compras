BEGIN;
SET LOCAL search_path=pg_catalog;
DO $guard$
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
END $guard$;

CREATE TABLE procurement.analysis_result (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  origin text NOT NULL CHECK(origin IN ('registered','imported')),
  operation_id text NOT NULL,
  source_sha256 text NOT NULL REFERENCES procurement.source_version(sha256),
  registered_id uuid REFERENCES procurement.operation(id),
  line_number integer,
  status text NOT NULL CHECK(status IN ('available','unavailable')),
  score double precision CHECK(score > '-Infinity'::float8 AND score < 'Infinity'::float8),
  indicator numeric CHECK(indicator>=0 AND indicator<=100),
  model_sha256 text CHECK(model_sha256 ~ '^[0-9a-f]{64}$'),
  response jsonb NOT NULL CHECK(jsonb_typeof(response)='object'),
  recorded_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
  FOREIGN KEY(source_sha256,line_number) REFERENCES procurement.historical_line(source_sha256,line_number),
  CHECK ((origin='registered' AND registered_id IS NOT NULL AND line_number IS NULL AND operation_id=registered_id::text)
    OR (origin='imported' AND registered_id IS NULL AND line_number BETWEEN 1 AND 47128
      AND line_number IS NOT NULL AND operation_id=source_sha256||':'||lpad(line_number::text,5,'0'))),
  CHECK ((status='available' AND score IS NOT NULL AND model_sha256 IS NOT NULL)
    OR (status='unavailable' AND score IS NULL AND indicator IS NULL AND model_sha256 IS NULL)),
  CHECK ((response->>'operation_id') IS NOT DISTINCT FROM operation_id
    AND (response->>'source_sha256') IS NOT DISTINCT FROM source_sha256
    AND (response->>'status') IS NOT DISTINCT FROM status
    AND (response->>'score')::float8 IS NOT DISTINCT FROM score
    AND (response#>>'{indicator,value}')::numeric IS NOT DISTINCT FROM indicator
    AND (response#>>'{model,sha256}') IS NOT DISTINCT FROM model_sha256)
);
CREATE INDEX procurement_analysis_history ON procurement.analysis_result(origin,operation_id,recorded_at DESC,id DESC);
CREATE TRIGGER procurement_analysis_immutable BEFORE UPDATE OR DELETE ON procurement.analysis_result
  FOR EACH ROW EXECUTE FUNCTION procurement.immutable();
CREATE TRIGGER procurement_analysis_no_truncate BEFORE TRUNCATE ON procurement.analysis_result
  FOR EACH STATEMENT EXECUTE FUNCTION procurement.immutable();

-- Only the trusted application supplies a scientifically validated response.
-- SQL validates storage integrity; it does not reproduce inference or attest its provenance.
CREATE FUNCTION procurement.v1_analysis_save(p_response jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $save$
DECLARE
  source text; kind text; target jsonb; purchase_date date; stamp timestamptz;
  result procurement.analysis_result; ind jsonb; model jsonb; v jsonb; k text; reasons jsonb; stats jsonb;
  score_value float8; indicator_value numeric; model_hash text;
  expected text[] := ARRAY['contract','action','status','source_sha256','operation_id','feature_names','values',
    'window','coverage','support','diagnostics','unavailability','model','score','indicator',
    'retrospective','origin','snapshot_at','history_count','history_sha256'];
BEGIN
  IF p_response IS NULL OR jsonb_typeof(p_response)<>'object' OR octet_length(p_response::text)>65536 THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  IF p_response->>'contract'='procurement-imported-analysis/1.0' THEN
    kind:='imported'; expected:=array_append(expected,'operation_origin');
    IF p_response->>'operation_origin' IS DISTINCT FROM 'imported' OR p_response->>'action' IS DISTINCT FROM 'analyze-imported' THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  ELSIF p_response->>'contract'='procurement-integrated/1.0' AND p_response->>'action'='analyze' THEN kind:='registered';
  ELSE RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_response))<>cardinality(expected) OR NOT(p_response ?& expected)
    OR p_response->>'origin' IS DISTINCT FROM 'synthetic' OR p_response->'retrospective' IS DISTINCT FROM 'true'::jsonb
    OR jsonb_typeof(p_response->'operation_id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_response->'status') IS DISTINCT FROM 'string'
    OR p_response->>'status' NOT IN ('available','unavailable')
    OR p_response->'feature_names' IS DISTINCT FROM '["price_to_item_median_90d","quantity_to_item_median_90d","item_price_relative_iqr_90d","supplier_item_lines_90d","business_unit_lines_90d"]'::jsonb
    OR jsonb_typeof(p_response->'history_count') IS DISTINCT FROM 'number'
    OR (p_response->>'history_count') !~ '^[0-9]+$' OR (p_response->>'history_count')::numeric>47128
    OR (kind='imported' AND (p_response->>'history_count')::numeric>=47128)
    OR jsonb_typeof(p_response->'history_sha256') IS DISTINCT FROM 'string'
    OR (p_response->>'history_sha256') !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(p_response->'snapshot_at') IS DISTINCT FROM 'string'
    OR (p_response->>'snapshot_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$' THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  stamp:=(p_response->>'snapshot_at')::timestamptz;
  IF to_char(stamp AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')<>p_response->>'snapshot_at'
    OR stamp>clock_timestamp() THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  source:=procurement.require_source();
  IF p_response->>'source_sha256' IS DISTINCT FROM source THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  target:=procurement.v1_unified_get(kind,p_response->>'operation_id');
  IF target IS NULL THEN RAISE EXCEPTION 'PROC_NOT_FOUND' USING ERRCODE='23503'; END IF;
  IF kind='imported' THEN
    purchase_date:=(target#>>'{original,order_date}')::date;
    IF purchase_date NOT BETWEEN DATE '2026-01-01' AND DATE '2026-06-30' THEN
      RAISE EXCEPTION 'PROC_IMPORTED_PERIOD_INELIGIBLE' USING ERRCODE='22023'; END IF;
  ELSE
    purchase_date:=(target#>>'{operation,order_date}')::date;
    IF (target#>>'{operation,recorded_at}')::timestamptz>stamp THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  END IF;
  IF p_response->'window' IS DISTINCT FROM jsonb_build_object('start',to_char(purchase_date-90,'YYYY-MM-DD'),
    'end',to_char(purchase_date,'YYYY-MM-DD'),'end_exclusive',true)
    OR p_response->'coverage' IS DISTINCT FROM jsonb_build_object('start_date','2023-01-01','end_date','2026-06-30',
      'complete',true,'status',CASE WHEN purchase_date-90<DATE '2023-01-01' THEN 'partial_window' ELSE 'complete' END) THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  FOREACH k IN ARRAY ARRAY['support','diagnostics','unavailability'] LOOP
    IF jsonb_typeof(p_response->k) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  END LOOP;
  IF NOT(p_response->'support' ?& ARRAY['window','item','supplier','supplier_item','business_unit'])
    OR (SELECT count(*) FROM jsonb_object_keys(p_response->'support'))<>5
    OR p_response#>'{support,window}' IS DISTINCT FROM p_response->'history_count' THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  FOR v IN SELECT value FROM jsonb_each(p_response->'support') LOOP
    IF jsonb_typeof(v)<>'number' OR v::text !~ '^[0-9]+$' OR v::numeric>(p_response->>'history_count')::numeric THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  END LOOP;
  IF (p_response#>>'{support,supplier_item}')::numeric>(p_response#>>'{support,item}')::numeric
    OR (p_response#>>'{support,supplier_item}')::numeric>(p_response#>>'{support,supplier}')::numeric THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  reasons:=p_response->'unavailability';
  IF NOT(reasons ?& ARRAY['price_to_item_median_90d','price_iqr_distance_90d','item_price_relative_iqr_90d',
    'quantity_to_item_median_90d','total_to_item_median_90d','price_to_supplier_item_median_90d',
    'supplier_lines_90d','supplier_item_lines_90d','business_unit_lines_90d'])
    OR (SELECT count(*) FROM jsonb_object_keys(reasons))<>9 THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  FOR v IN SELECT value FROM jsonb_each(reasons) LOOP
    IF v<>'null'::jsonb AND (jsonb_typeof(v)<>'string' OR v#>>'{}' NOT IN
      ('partial_window','insufficient_history','zero_iqr','zero_denominator','missing_history')) THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  END LOOP;
  IF p_response->>'status'='available' AND EXISTS(SELECT 1 FROM jsonb_array_elements_text(p_response->'feature_names') f(name)
    WHERE reasons->f.name<>'null'::jsonb) THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  IF p_response->>'status'='unavailable' AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(p_response->'feature_names') f(name)
    WHERE reasons->f.name<>'null'::jsonb) THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  IF NOT(p_response->'diagnostics' ?& ARRAY['item','supplier_item'])
    OR (SELECT count(*) FROM jsonb_object_keys(p_response->'diagnostics'))<>2
    OR jsonb_typeof(p_response#>'{diagnostics,item}') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_response#>'{diagnostics,supplier_item}') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  IF NOT(p_response#>'{diagnostics,item}' ?& ARRAY['unit_price','quantity','line_total'])
    OR (SELECT count(*) FROM jsonb_object_keys(p_response#>'{diagnostics,item}'))<>3
    OR NOT(p_response#>'{diagnostics,supplier_item}' ? 'unit_price')
    OR (SELECT count(*) FROM jsonb_object_keys(p_response#>'{diagnostics,supplier_item}'))<>1 THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  FOR stats IN SELECT value FROM jsonb_each(p_response#>'{diagnostics,item}')
    UNION ALL SELECT p_response#>'{diagnostics,supplier_item,unit_price}' LOOP
    IF stats='null'::jsonb THEN CONTINUE; END IF;
    IF jsonb_typeof(stats)<>'object' THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    IF NOT(stats ?& ARRAY['q1','median','q3','iqr','mad']) OR (SELECT count(*) FROM jsonb_object_keys(stats))<>5 THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    FOR v IN SELECT value FROM jsonb_each(stats) LOOP
      IF jsonb_typeof(v)<>'number' OR NOT(v::text::float8>=0 AND v::text::float8<'Infinity'::float8) THEN
        RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    END LOOP;
    IF (stats->>'q1')::numeric>(stats->>'median')::numeric OR (stats->>'median')::numeric>(stats->>'q3')::numeric THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  END LOOP;
  ind:=p_response->'indicator'; model:=p_response->'model';
  IF jsonb_typeof(ind) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  IF NOT(ind ?& ARRAY['label','value','scale','method','status','reason','interpretation','reference'])
    OR (SELECT count(*) FROM jsonb_object_keys(ind))<>8
    OR ind->>'method' IS DISTINCT FROM 'empirical_midrank_percentile' OR ind->>'scale' IS DISTINCT FROM '0-100'
    OR ind->>'label' IS DISTINCT FROM 'Indicador de risco estimado (0–100)'
    OR jsonb_typeof(ind->'interpretation') IS DISTINCT FROM 'string' OR length(ind->>'interpretation')>240 THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  IF p_response->>'status'='available' THEN
    IF jsonb_typeof(p_response->'score') IS DISTINCT FROM 'number' OR jsonb_typeof(model) IS DISTINCT FROM 'object'
      OR jsonb_typeof(p_response->'values') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    IF jsonb_array_length(p_response->'values')<>5 OR (p_response#>>'{support,item}')::numeric<20
      OR p_response#>>'{coverage,status}'<>'complete'
      OR p_response#>'{diagnostics,item,unit_price}'='null'::jsonb
      OR p_response#>'{diagnostics,item,quantity}'='null'::jsonb
      OR NOT(model ?& ARRAY['id','sha256','metadata_sha256','score_convention'])
      OR (SELECT count(*) FROM jsonb_object_keys(model))<>4
      OR model->>'id' IS DISTINCT FROM 'procurement_v2_isolation_forest_p5_9_v1'
      OR model->>'sha256' IS DISTINCT FROM 'fa9f21654626307cf139574707fccae543d9f18ea6f6fa272b8c3053b34bc56d'
      OR model->>'metadata_sha256' IS DISTINCT FROM '3a78f5014c24cbb3da3bf9e83955b6866b4d18d309fec50cf0efcb779f6a2ed1'
      OR model->>'score_convention' IS DISTINCT FROM '-score_samples' THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    FOR v IN SELECT value FROM jsonb_array_elements(p_response->'values') LOOP
      IF jsonb_typeof(v)<>'number' OR NOT(v::text::float8>'-Infinity'::float8 AND v::text::float8<'Infinity'::float8) THEN
        RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    END LOOP;
    score_value:=(p_response->>'score')::float8; model_hash:=model->>'sha256';
    IF NOT(score_value>'-Infinity'::float8 AND score_value<'Infinity'::float8) THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  ELSE
    IF p_response->'score' IS DISTINCT FROM 'null'::jsonb OR model IS DISTINCT FROM 'null'::jsonb
      OR p_response->'values' IS DISTINCT FROM 'null'::jsonb OR ind->>'status' IS DISTINCT FROM 'unavailable' THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  END IF;
  IF ind->>'status'='available' THEN
    IF p_response->>'status'<>'available' OR jsonb_typeof(ind->'value') IS DISTINCT FROM 'number'
      OR ind->'reason' IS DISTINCT FROM 'null'::jsonb OR jsonb_typeof(ind->'reference') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    indicator_value:=(ind->>'value')::numeric;
    IF indicator_value<0 OR indicator_value>100 THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
    IF ind#>>'{reference,calibration_id}' IS DISTINCT FROM 'procurement_v2_if_validation_2025_percentile_v1'
      OR ind#>>'{reference,source_sha256}' IS DISTINCT FROM source
      OR ind#>>'{reference,model_sha256}' IS DISTINCT FROM model_hash
      OR NOT(ind->'reference' ?& ARRAY['calibration_id','period_start','period_end_exclusive','sample_count',
        'blind_holdout','previously_explored','source_sha256','model_sha256'])
      OR (SELECT count(*) FROM jsonb_object_keys(ind->'reference'))<>8
      OR ind#>>'{reference,period_start}' IS DISTINCT FROM '2025-01-01'
      OR ind#>>'{reference,period_end_exclusive}' IS DISTINCT FROM '2026-01-01'
      OR ind#>'{reference,blind_holdout}' IS DISTINCT FROM 'false'::jsonb
      OR ind#>'{reference,previously_explored}' IS DISTINCT FROM 'true'::jsonb
      OR jsonb_typeof(ind#>'{reference,sample_count}') IS DISTINCT FROM 'number'
      OR (ind#>>'{reference,sample_count}') !~ '^[0-9]+$'
      OR (ind#>>'{reference,sample_count}')::numeric<>13386 THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  ELSIF ind->>'status'='unavailable' THEN
    IF ind->'value' IS DISTINCT FROM 'null'::jsonb OR ind->'reference' IS DISTINCT FROM 'null'::jsonb
      OR ind->>'reason' IS DISTINCT FROM (CASE WHEN p_response->>'status'='available' THEN 'reference_unavailable' ELSE 'analysis_unavailable' END) THEN
      RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  ELSE RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  INSERT INTO procurement.analysis_result(origin,operation_id,source_sha256,registered_id,line_number,status,score,indicator,model_sha256,response)
    VALUES(kind,p_response->>'operation_id',source,CASE WHEN kind='registered' THEN (p_response->>'operation_id')::uuid END,
      CASE WHEN kind='imported' THEN (target->>'line_number')::integer END,p_response->>'status',score_value,indicator_value,model_hash,p_response)
    RETURNING * INTO result;
  RETURN jsonb_build_object('contract','procurement-analysis-results/1.0','analysis_id',result.id,'origin',kind,
    'operation_id',result.operation_id,'source_sha256',source,'recorded_at',to_char(result.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'response',result.response);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_datetime_format OR datetime_field_overflow THEN
  RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
END $save$;

CREATE FUNCTION procurement.v1_analysis_list(p_origin text,p_id text,p_limit integer DEFAULT 20) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $list$
DECLARE source text; target jsonb; rows jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  source:=procurement.require_source(); target:=procurement.v1_unified_get(p_origin,p_id);
  IF target IS NULL THEN RETURN NULL; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('analysis_id',a.id,
    'recorded_at',to_char(a.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'response',a.response) ORDER BY a.recorded_at DESC,a.id DESC),'[]'::jsonb) INTO rows
    FROM (SELECT * FROM procurement.analysis_result WHERE origin=p_origin AND operation_id=p_id AND source_sha256=source
      ORDER BY recorded_at DESC,id DESC LIMIT p_limit) a;
  RETURN jsonb_build_object('contract','procurement-analysis-results/1.0','origin',p_origin,'operation_id',p_id,
    'source_sha256',source,'items',rows);
END $list$;
REVOKE ALL ON TABLE procurement.analysis_result FROM PUBLIC,detector_runtime;
REVOKE ALL ON FUNCTION procurement.v1_analysis_save(jsonb),procurement.v1_analysis_list(text,text,integer) FROM PUBLIC,detector_runtime;
DO $acl$
BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_proc p
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
    WHERE p.oid IN ('procurement.v1_analysis_save(jsonb)'::regprocedure,'procurement.v1_analysis_list(text,text,integer)'::regprocedure)
      AND a.grantee<>p.proowner) THEN RAISE EXCEPTION 'PROC_DEFAULT_ACL' USING ERRCODE='42501'; END IF;
END $acl$;
GRANT EXECUTE ON FUNCTION procurement.v1_analysis_save(jsonb),procurement.v1_analysis_list(text,text,integer) TO detector_runtime;
DO $postflight$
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
END $postflight$;
COMMIT;
