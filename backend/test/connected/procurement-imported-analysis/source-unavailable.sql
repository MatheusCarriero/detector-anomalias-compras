-- Separate negative fixture only: never unpublish a real source to run this.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='10s';
DO $test$
BEGIN
  IF current_user<>'detector_runtime' OR session_user<>current_user
    OR current_database()<>'synthetic_detector_anomalias_compras_test'
    OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1' OR inet_server_port() IS DISTINCT FROM 5432
    OR current_setting('server_version_num')::integer NOT BETWEEN 180000 AND 189999 THEN RAISE EXCEPTION 'IMPORTED_TEST_TARGET'; END IF;
  BEGIN
    PERFORM procurement.v1_imported_snapshot('fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21:47128');
    RAISE EXCEPTION 'SOURCE_IS_PUBLISHED_NEGATIVE_SCENARIO_NOT_APPLICABLE';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM<>'PROC_SOURCE_UNAVAILABLE' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'Unpublished source correctly refused; no write or inference executed.';
END $test$;
ROLLBACK;
