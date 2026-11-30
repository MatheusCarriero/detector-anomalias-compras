BEGIN;
SET LOCAL search_path=pg_catalog;
DO $$ BEGIN
  IF current_user <> 'detector_migrator' OR session_user <> current_user
    OR current_database() <> 'synthetic_detector_anomalias_compras_test'
    OR current_setting('server_version_num')::integer NOT BETWEEN 180000 AND 189999
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='app' AND nspowner=current_user::regrole)
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='detector_runtime'
      AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication))
    OR pg_catalog.pg_has_role('detector_runtime',current_user,'MEMBER') THEN
    RAISE EXCEPTION 'PROC_TARGET' USING ERRCODE='42501';
  END IF;
END $$;
CREATE SCHEMA procurement AUTHORIZATION detector_migrator;
REVOKE ALL ON SCHEMA procurement FROM PUBLIC, detector_runtime;
GRANT USAGE ON SCHEMA procurement TO detector_runtime;

CREATE TABLE procurement.source_version (
  sha256 text PRIMARY KEY CHECK (sha256='fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21'),
  row_count integer NOT NULL CHECK (row_count=47128),
  start_date date NOT NULL CHECK(start_date=DATE '2023-01-01'),
  end_date date NOT NULL CHECK(end_date=DATE '2026-06-30'),
  origin text NOT NULL CHECK(origin='synthetic'),
  monetary_unit text NOT NULL CHECK(monetary_unit='unspecified_source_unit'),
  published boolean NOT NULL DEFAULT false,
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  imported_by name NOT NULL DEFAULT session_user,
  published_at timestamptz,
  CHECK (published=(published_at IS NOT NULL))
);
CREATE TABLE procurement.historical_line (
  source_sha256 text NOT NULL REFERENCES procurement.source_version(sha256),
  line_number integer NOT NULL CHECK(line_number BETWEEN 1 AND 47128),
  occurrence integer NOT NULL CHECK(occurrence>0),
  po_id text NOT NULL CHECK(length(po_id) BETWEEN 1 AND 200),
  order_date date NOT NULL CHECK(order_date BETWEEN DATE '2023-01-01' AND DATE '2026-06-30'),
  item text NOT NULL CHECK(length(item) BETWEEN 1 AND 200),
  supplier_id text NOT NULL CHECK(supplier_id ~ '^SUP-[0-9]{3}$'),
  business_unit text NOT NULL CHECK(length(business_unit) BETWEEN 1 AND 200),
  unit_price numeric NOT NULL CHECK(unit_price>0 AND unit_price<1e15),
  quantity bigint NOT NULL CHECK(quantity>0 AND quantity<=1000000),
  line_total numeric NOT NULL CHECK(line_total=unit_price*quantity),
  original jsonb NOT NULL,
  PRIMARY KEY(source_sha256,line_number),
  UNIQUE(source_sha256,po_id,order_date,occurrence)
);
CREATE INDEX procurement_history_date ON procurement.historical_line(source_sha256,order_date,line_number);
CREATE INDEX procurement_history_item ON procurement.historical_line(source_sha256,item,order_date);
CREATE INDEX procurement_history_supplier ON procurement.historical_line(source_sha256,supplier_id,item,order_date);
CREATE TABLE procurement.operation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key uuid NOT NULL UNIQUE,
  source_sha256 text NOT NULL REFERENCES procurement.source_version(sha256),
  original_request jsonb NOT NULL,
  order_date date NOT NULL CHECK(order_date BETWEEN DATE '2023-01-01' AND DATE '2026-06-30'),
  item text NOT NULL, supplier_id text NOT NULL, business_unit text NOT NULL,
  quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 1000000),
  unit_price numeric NOT NULL CHECK(unit_price>0 AND unit_price<1e9),
  line_total numeric NOT NULL CHECK(line_total=quantity*unit_price),
  recorded_at timestamptz(3) NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
  recorded_by name NOT NULL DEFAULT session_user
);
CREATE INDEX procurement_operations_history ON procurement.operation(recorded_at DESC,id DESC);

CREATE FUNCTION procurement.immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'PROC_IMMUTABLE' USING ERRCODE='23514'; END $$;
CREATE TRIGGER procurement_operation_immutable BEFORE UPDATE OR DELETE ON procurement.operation
  FOR EACH ROW EXECUTE FUNCTION procurement.immutable();
CREATE TRIGGER procurement_line_immutable BEFORE UPDATE OR DELETE ON procurement.historical_line
  FOR EACH ROW EXECUTE FUNCTION procurement.immutable();
CREATE TRIGGER procurement_source_no_delete BEFORE DELETE ON procurement.source_version
  FOR EACH ROW EXECUTE FUNCTION procurement.immutable();

CREATE FUNCTION procurement.line_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE k text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM procurement.source_version WHERE sha256=NEW.source_sha256 AND NOT published FOR UPDATE) THEN
    RAISE EXCEPTION 'PROC_SOURCE_CLOSED' USING ERRCODE='23514';
  END IF;
  IF jsonb_typeof(NEW.original)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(NEW.original))<>16 THEN
    RAISE EXCEPTION 'PROC_SOURCE_CONTENT' USING ERRCODE='23514';
  END IF;
  FOREACH k IN ARRAY ARRAY['po_id','order_date','promised_delivery_date','actual_delivery_date','supplier_id','supplier_name',
    'supplier_country','category','item','business_unit','unit_price','quantity','line_total','payment_terms','on_contract','quality_rejected'] LOOP
    IF NOT (NEW.original ? k) OR jsonb_typeof(NEW.original->k)<>'string' THEN
      RAISE EXCEPTION 'PROC_SOURCE_CONTENT' USING ERRCODE='23514';
    END IF;
  END LOOP;
  IF NEW.original->>'po_id'<>NEW.po_id OR NEW.original->>'order_date'<>to_char(NEW.order_date,'YYYY-MM-DD')
    OR NEW.original->>'item'<>NEW.item OR NEW.original->>'supplier_id'<>NEW.supplier_id
    OR NEW.original->>'business_unit'<>NEW.business_unit
    OR (NEW.original->>'quantity')::numeric<>NEW.quantity
    OR (NEW.original->>'unit_price')::numeric<>NEW.unit_price
    OR (NEW.original->>'line_total')::numeric<>NEW.line_total THEN
    RAISE EXCEPTION 'PROC_SOURCE_CONTENT' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER procurement_line_guard BEFORE INSERT ON procurement.historical_line FOR EACH ROW EXECUTE FUNCTION procurement.line_guard();

CREATE FUNCTION procurement.publish_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.published OR NEW.published_at IS NOT NULL THEN RAISE EXCEPTION 'PROC_SOURCE_INCOMPLETE' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.published OR NOT NEW.published OR (to_jsonb(NEW)-'published'-'published_at')<>(to_jsonb(OLD)-'published'-'published_at')
    OR NEW.published_at IS NULL THEN RAISE EXCEPTION 'PROC_SOURCE_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF (SELECT count(*) FROM procurement.historical_line WHERE source_sha256=NEW.sha256)<>47128
    OR (SELECT min(order_date) FROM procurement.historical_line WHERE source_sha256=NEW.sha256)<>NEW.start_date
    OR (SELECT max(order_date) FROM procurement.historical_line WHERE source_sha256=NEW.sha256)<>NEW.end_date
    OR EXISTS (SELECT 1 FROM (SELECT occurrence,row_number() OVER(PARTITION BY po_id,order_date ORDER BY line_number) AS expected
      FROM procurement.historical_line WHERE source_sha256=NEW.sha256) r WHERE r.occurrence<>r.expected) THEN
    RAISE EXCEPTION 'PROC_SOURCE_INCOMPLETE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER procurement_publish_guard BEFORE INSERT OR UPDATE ON procurement.source_version FOR EACH ROW EXECUTE FUNCTION procurement.publish_guard();

CREATE FUNCTION procurement.require_source() RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE result text;
BEGIN
  SELECT sha256 INTO result FROM procurement.source_version WHERE published;
  IF result IS NULL THEN RAISE EXCEPTION 'PROC_SOURCE_UNAVAILABLE' USING ERRCODE='55000'; END IF;
  RETURN result;
END $$;
CREATE FUNCTION procurement.receipt(o procurement.operation) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('id',o.id,'idempotency_key',o.idempotency_key,'order_date',to_char(o.order_date,'YYYY-MM-DD'),
    'item',o.item,'supplier_id',o.supplier_id,'business_unit',o.business_unit,'quantity',o.quantity,
    'unit_price',o.original_request->>'unit_price','line_total',o.line_total::text,
    'recorded_at',to_char(o.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
$$;
CREATE FUNCTION procurement.v1_catalog() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source text:=procurement.require_source(); result jsonb;
BEGIN
  SELECT jsonb_build_object('contract','procurement-integrated/1.0','source_sha256',source,'published',true,
    'origin','synthetic','monetary_unit','unspecified_source_unit','start_date','2023-01-01','end_date','2026-06-30',
    'items',(SELECT jsonb_agg(jsonb_build_object('item',i.item,'suppliers',i.suppliers) ORDER BY i.item) FROM
      (SELECT s.item,jsonb_agg(jsonb_build_object('supplier_id',s.supplier_id,'supplier_name',s.supplier_name) ORDER BY s.supplier_id) suppliers
        FROM (SELECT item,supplier_id,min(original->>'supplier_name') supplier_name FROM procurement.historical_line
          WHERE source_sha256=source GROUP BY item,supplier_id) s GROUP BY s.item) i),
    'business_units',(SELECT jsonb_agg(b.business_unit ORDER BY b.business_unit) FROM
      (SELECT DISTINCT business_unit FROM procurement.historical_line WHERE source_sha256=source) b)) INTO result;
  RETURN result;
END $$;
CREATE FUNCTION procurement.v1_get(requested uuid, by_key boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o procurement.operation;
BEGIN
  PERFORM procurement.require_source();
  SELECT * INTO o FROM procurement.operation WHERE (NOT by_key AND id=requested) OR (by_key AND idempotency_key=requested);
  RETURN CASE WHEN o.id IS NULL THEN NULL ELSE procurement.receipt(o) END;
END $$;
CREATE FUNCTION procurement.v1_create(body jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source text:=procurement.require_source(); o procurement.operation; key uuid; d date; q integer; price numeric; field text;
BEGIN
  IF jsonb_typeof(body) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(body))<>8
    OR (body->>'contract') IS DISTINCT FROM 'procurement-integrated/1.0'
    OR NOT (body ?& ARRAY['contract','idempotency_key','order_date','item','supplier_id','business_unit','quantity','unit_price'])
    OR jsonb_typeof(body->'quantity')<>'number' OR (body->>'quantity') !~ '^[1-9][0-9]{0,6}$'
    OR jsonb_typeof(body->'unit_price')<>'string' OR (body->>'unit_price') !~ '^(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?$'
    OR (body->>'idempotency_key') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    OR (body->>'order_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023';
  END IF;
  FOREACH field IN ARRAY ARRAY['contract','idempotency_key','order_date','item','supplier_id','business_unit','unit_price'] LOOP
    IF jsonb_typeof(body->field) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  END LOOP;
  key:=(body->>'idempotency_key')::uuid; d:=(body->>'order_date')::date; q:=(body->>'quantity')::integer; price:=(body->>'unit_price')::numeric;
  IF d NOT BETWEEN DATE '2023-01-01' AND DATE '2026-06-30' OR q>1000000 OR price<=0 THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(key::text,1789));
  SELECT * INTO o FROM procurement.operation WHERE idempotency_key=key;
  IF o.id IS NOT NULL THEN
    IF o.original_request<>body THEN RAISE EXCEPTION 'PROC_CONFLICT' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('outcome','replay','operation',procurement.receipt(o));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM procurement.historical_line WHERE source_sha256=source AND item=body->>'item' AND supplier_id=body->>'supplier_id')
    OR NOT EXISTS (SELECT 1 FROM procurement.historical_line WHERE source_sha256=source AND business_unit=body->>'business_unit') THEN
    RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  INSERT INTO procurement.operation(idempotency_key,source_sha256,original_request,order_date,item,supplier_id,business_unit,quantity,unit_price,line_total)
    VALUES(key,source,body,d,body->>'item',body->>'supplier_id',body->>'business_unit',q,price,price*q) RETURNING * INTO o;
  RETURN jsonb_build_object('outcome','created','operation',procurement.receipt(o));
END $$;
CREATE FUNCTION procurement.v1_snapshot(requested uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source text:=procurement.require_source(); o procurement.operation; rows jsonb;
BEGIN
  SELECT * INTO o FROM procurement.operation WHERE id=requested;
  IF o.id IS NULL THEN RETURN NULL; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('line_number',h.line_number,'occurrence',h.occurrence,'original',h.original) ORDER BY h.line_number),'[]'::jsonb)
    INTO rows FROM procurement.historical_line h WHERE h.source_sha256=source AND h.order_date>=o.order_date-90 AND h.order_date<o.order_date;
  -- STABLE function uses one statement snapshot; source and operations are immutable.
  -- Registered new operations NEVER enter the original dataset reference population.
  RETURN jsonb_build_object('source_sha256',source,'source_count',47128,'published',true,'operation',procurement.receipt(o),
    'history',rows,'history_count',jsonb_array_length(rows),'window',jsonb_build_object('start',to_char(o.order_date-90,'YYYY-MM-DD'),'end',to_char(o.order_date,'YYYY-MM-DD')),
    'snapshot_at',to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END $$;
CREATE FUNCTION procurement.v1_list(lim integer, after_at timestamptz, after_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE rows jsonb; more boolean; lastrow jsonb;
BEGIN
  PERFORM procurement.require_source();
  IF lim IS NULL OR lim NOT BETWEEN 1 AND 100 OR (after_at IS NULL)<>(after_id IS NULL) THEN RAISE EXCEPTION 'PROC_INVALID' USING ERRCODE='22023'; END IF;
  SELECT COALESCE(jsonb_agg(procurement.receipt(o) ORDER BY o.recorded_at DESC,o.id DESC),'[]'::jsonb) INTO rows
    FROM (SELECT * FROM procurement.operation WHERE after_at IS NULL OR (recorded_at,id)<(after_at,after_id)
      ORDER BY recorded_at DESC,id DESC LIMIT lim+1) o;
  more:=jsonb_array_length(rows)>lim;
  IF more THEN rows:=rows-lim; END IF;
  lastrow:=rows->(jsonb_array_length(rows)-1);
  RETURN jsonb_build_object('items',rows,'next_cursor',CASE WHEN more THEN jsonb_build_object('recorded_at',lastrow->>'recorded_at','id',lastrow->>'id') ELSE NULL END);
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA procurement FROM PUBLIC,detector_runtime;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA procurement FROM PUBLIC,detector_runtime;
-- Defaults from the owner may contain unrelated grantees. Fail, never repair them globally.
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
    WHERE n.nspname='procurement' AND a.grantee<>p.proowner)
    OR EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a
      WHERE n.nspname='procurement' AND a.grantee<>c.relowner) THEN
    RAISE EXCEPTION 'PROC_DEFAULT_ACL' USING ERRCODE='42501'; END IF;
END $$;
GRANT EXECUTE ON FUNCTION procurement.v1_catalog(),procurement.v1_get(uuid,boolean),procurement.v1_create(jsonb),
  procurement.v1_snapshot(uuid),procurement.v1_list(integer,timestamptz,uuid) TO detector_runtime;
COMMIT;
