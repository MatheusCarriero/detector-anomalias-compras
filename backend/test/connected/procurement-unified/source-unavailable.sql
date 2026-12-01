-- Separate negative scenario. Only on the authorized target when the source is
-- ALREADY unpublished. Never unpublish/delete an existing source for this test.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='10s';
DO $test$
BEGIN
  IF current_user<>'detector_runtime' OR session_user<>current_user
    OR current_database()<>'synthetic_detector_anomalias_compras_test'
    OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1'
    OR inet_server_port() IS DISTINCT FROM 5432
    OR current_setting('server_version_num')::integer NOT BETWEEN 180000 AND 189999 THEN
    RAISE EXCEPTION 'UNIFIED_TEST_TARGET';
  END IF;
  BEGIN
    PERFORM procurement.v1_unified_list();
    RAISE EXCEPTION 'SOURCE_IS_PUBLISHED_NEGATIVE_SCENARIO_NOT_APPLICABLE';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM<>'PROC_SOURCE_UNAVAILABLE' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM procurement.v1_unified_get('registered','00000000-0000-4000-8000-000000000000');
    RAISE EXCEPTION 'UNPUBLISHED_GET_ALLOWED';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM<>'PROC_SOURCE_UNAVAILABLE' THEN RAISE; END IF;
  END;
  RAISE NOTICE 'Separate unpublished-source scenario passed; this does not approve the published-source scenario.';
END $test$;
ROLLBACK;
