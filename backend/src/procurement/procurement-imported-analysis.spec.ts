import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PROCUREMENT_MIGRATION, PROCUREMENT_UNIFIED_MIGRATION, PROCUREMENT_IMPORTED_ANALYSIS_MIGRATION, procurementMigrations } from './procurement-migration.js';
import { PROCUREMENT_INTERFACES, PROCUREMENT_UNIFIED_INTERFACES, PROCUREMENT_IMPORTED_ANALYSIS_INTERFACES, validateProcurementPermissions } from './procurement-permissions.js';
import { importConfig, importProfile } from './procurement-import-cli.js';
import { P4_PROCUREMENT_UNIFIED_MIGRATIONS, P4_PROCUREMENT_IMPORTED_ANALYSIS_MIGRATIONS, provisionP4 } from '../purchases/purchase-provisioning.js';
import { provisionConfig, runProvision } from '../purchases/purchase-provision-cli.js';

const NAME = '20261201000200_procurement_imported_analysis';
const LF = 'cf007ee52a83327bada499db4c58a96f6afd13dc9719d3bcbc48cc51fa29ab0b';
const CRLF = 'b81b443d0aeb67424b3cb6eb5f04c824afd797c7a1876be1020c43a6fe1d8afa';
const SOURCE = 'fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21';
const PROFILE = 'imported-analysis-v1';
const PROVISION = 'p4-api-procurement-imported-analysis-v1';
const URL_FIXTURE = 'postgresql://detector_migrator:fixture-only@127.0.0.1:5432/synthetic_detector_anomalias_compras_test';
const importEnv = { PROC_IMPORT_PROFILE: PROFILE, PROC_IMPORT_CONFIRM: `procurement-spend/1.0:47128:synthetic-only:${PROFILE}`, PROC_IMPORT_TLS: 'local-plaintext', PROC_IMPORT_URL: URL_FIXTURE };
const provisionEnv = { P4_PROVISION_PROFILE: PROVISION, P4_PROVISION_CONFIRM: 'synthetic-p4-api-procurement-imported-analysis-catalog/1.0', P4_PROVISION_TLS: 'local-plaintext', P4_PROVISION_URL: URL_FIXTURE };
const importArgs = ['--import-synthetic-procurement'];
const provisionArgs = ['--execute-synthetic-p4'];
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const migrationBytes = (name: string) => readFileSync(new URL(`../../../prisma/migrations/${name}/migration.sql`, import.meta.url));
const bytes = migrationBytes(NAME);
const sql = bytes.toString('utf8').replaceAll('\r\n', '\n');
const body = sql.split('CREATE FUNCTION procurement.v1_imported_snapshot')[1].split('END $snapshot$;')[0];
const executable = sql.replace(/--[^\n]*/g, '');
const originalKeys = ['po_id','order_date','promised_delivery_date','actual_delivery_date','supplier_id','supplier_name','supplier_country','category','item','business_unit','unit_price','quantity','line_total','payment_terms','on_contract','quality_rejected'];
const guards = ['current_user <> \'detector_migrator\'', 'session_user <> current_user', "current_database() <> 'synthetic_detector_anomalias_compras_test'", "'127.0.0.1'", '5432', '180000 AND 189999', 'rolbypassrls', 'nspowner=owner_id', "'MEMBER'", "'SET'", 'has_table_privilege', 'has_any_column_privilege', 'aclexplode', 'prosecdef', 'provolatile', 'a.is_grantable'];

// Structural tests do not execute PostgreSQL or claim scientific inference.
describe('imported snapshot migration (offline)', () => {
  it('authenticates both exact encodings and refuses mixed or lossy bytes', () => {
    const lf = Buffer.from(sql, 'utf8'); const crlf = Buffer.from(sql.replaceAll('\n', '\r\n'), 'utf8');
    expect(sha(lf)).toBe(LF); expect(sha(crlf)).toBe(CRLF);
    expect(bytes.equals(lf) || bytes.equals(crlf)).toBe(true);
    expect(PROCUREMENT_IMPORTED_ANALYSIS_MIGRATION).toEqual({name:NAME,hash:LF,crlfHash:CRLF});
  });
  it('preserves older migration profiles and appends exactly one migration', () => {
    expect(procurementMigrations()).toEqual([PROCUREMENT_MIGRATION]);
    expect(procurementMigrations('unified-history-v1')).toEqual([PROCUREMENT_MIGRATION,PROCUREMENT_UNIFIED_MIGRATION]);
    expect(procurementMigrations(PROFILE)).toEqual([PROCUREMENT_MIGRATION,PROCUREMENT_UNIFIED_MIGRATION,PROCUREMENT_IMPORTED_ANALYSIS_MIGRATION]);
    expect(P4_PROCUREMENT_IMPORTED_ANALYSIS_MIGRATIONS).toEqual([...P4_PROCUREMENT_UNIFIED_MIGRATIONS,PROCUREMENT_IMPORTED_ANALYSIS_MIGRATION]);
    expect(P4_PROCUREMENT_IMPORTED_ANALYSIS_MIGRATIONS).toHaveLength(6);
    expect(() => procurementMigrations('unknown' as never)).toThrow('PROC_PROFILE');
  });
  it('creates only the new stable function, transactionally, with least privileges', () => {
    expect(executable.trim().startsWith('BEGIN;')).toBe(true); expect(executable.trim().endsWith('COMMIT;')).toBe(true);
    expect(executable.match(/CREATE FUNCTION procurement\./g)).toHaveLength(1);
    expect(executable).toContain('procurement.v1_imported_snapshot(p_id text)');
    expect(executable).toContain('RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog');
    expect(executable.match(/GRANT EXECUTE ON FUNCTION/g)).toHaveLength(1);
    expect(executable).toContain('REVOKE ALL ON FUNCTION procurement.v1_imported_snapshot(text) FROM PUBLIC,detector_runtime;');
    expect(executable).toContain('GRANT EXECUTE ON FUNCTION procurement.v1_imported_snapshot(text) TO detector_runtime;');
    expect(executable.indexOf('REVOKE ALL ON FUNCTION')).toBeLessThan(executable.indexOf('GRANT EXECUTE ON FUNCTION'));
    expect(executable).toContain('PROC_DEFAULT_ACL');
    expect(executable.replace(/'(?:[^']|'')*'/g,'')).not.toMatch(/\b(?:CREATE TABLE|ALTER TABLE|DROP TABLE|INSERT INTO|UPDATE\s+procurement\.|DELETE FROM|TRUNCATE|ALTER DEFAULT|GRANT SELECT|CREATE OR REPLACE|EXECUTE\s+(?:format|\w+\s*\())\b/i);
  });
  it('requires the exact before/after inventory and repeats security checks', () => {
    const before=sql.split('END $guard$;')[0]; const after=sql.split('DO $postflight$')[1];
    for(const g of guards){ expect(before).toContain(g); expect(after).toContain(g); }
    expect(before).toContain('pronamespace=n)<>12'); expect(before).toContain('ANY(interfaces))<>7');
    expect(after).toContain('pronamespace=n)<>13'); expect(after).toContain('ANY(interfaces))<>8');
    for(const s of [before,after]){
      expect(s).toContain("ARRAY['source_version','historical_line','operation']");
      for(const f of ['immutable()','line_guard()','publish_guard()','require_source()','receipt(procurement.operation)']) expect(s).toContain('procurement.'+f);
    }
  });
  it('pins the source identity and enforces period policy without changing historical queries', () => {
    expect(body).toContain(`^${SOURCE}:[0-9]{5}$`); expect(body).toContain('length(p_id)<>70');
    expect(body).toContain('right(p_id,5)::integer NOT BETWEEN 1 AND 47128');
    expect(body).toContain('source:=procurement.require_source()'); expect(body).toContain('IF NOT FOUND THEN RETURN NULL');
    expect(body).toContain("target.order_date NOT BETWEEN DATE '2026-01-01' AND DATE '2026-06-30'");
    expect(body).toContain("'PROC_IMPORTED_PERIOD_INELIGIBLE' USING ERRCODE='22023'");
    expect(body).not.toMatch(/procurement\.operation\b|gen_random_uuid|idempotency_key|original_request/);
  });
  it('selects the entire original reference window, excluding same-day and future rows', () => {
    expect(body).toContain('h.source_sha256=source'); expect(body).toContain('h.line_number<>target.line_number');
    expect(body).toContain('h.order_date>=target.order_date-90 AND h.order_date<target.order_date');
    expect(body).toContain('ORDER BY h.line_number'); expect(body).toContain("'[]'::jsonb");
    expect(body).not.toMatch(/\b(?:LIMIT|OFFSET|DISTINCT|UNION)\b/i);
  });
  it('keeps original string values and the precise snapshot envelope', () => {
    const declared=body.split('original_keys text[] := ARRAY[')[1].split('];')[0];
    expect([...declared.matchAll(/'([^']+)'/g)].map(x=>x[1])).toEqual(originalKeys);
    expect(body).toContain('jsonb_object_agg(k,target.original->k)'); expect(body).toContain('jsonb_object_agg(k,h.original->k)');
    for(const k of ['contract','origin','source_sha256','source_count','published','operation','history','history_count','window','snapshot_at','id','line_number','occurrence','original','start','end']) expect(body).toContain(`'${k}'`);
    expect(body).toContain("'procurement-imported-snapshot/1.0'"); expect(body).toContain("'history_count',jsonb_array_length(rows)");
    expect(body).toContain("statement_timestamp() AT TIME ZONE 'UTC'"); expect(body).not.toMatch(/\b(?:score|indicator|features)\b/i);
  });
});

describe('imported analysis deployment gates (offline)', () => {
  it.each([['integrated-v1',10,5],['unified-history-v1',12,7],[PROFILE,13,8]] as const)('uses exact inventory for %s',async (profile,count,interfaces) => {
    const query=vi.fn().mockResolvedValue({rows:[{safe:true}]});
    expect(await validateProcurementPermissions({query},profile)).toBe(true);
    const [text,values]=query.mock.calls[0];
    expect(text).toContain(`p.pronamespace=n.oid)=${count}`); expect(text).toContain(`ANY($1::text[]))=${interfaces}`);
    expect(values[0]).toEqual(PROCUREMENT_IMPORTED_ANALYSIS_INTERFACES.slice(0,interfaces));
    expect(PROCUREMENT_IMPORTED_ANALYSIS_INTERFACES).toEqual([...PROCUREMENT_UNIFIED_INTERFACES,'procurement.v1_imported_snapshot(text)']);
    expect(PROCUREMENT_UNIFIED_INTERFACES.slice(0,5)).toEqual(PROCUREMENT_INTERFACES);
    for(const guard of ['has_any_column_privilege','has_function_privilege','prosecdef','provolatile','a.is_grantable']) expect(text).toContain(guard);
  });
  it.each([[],[{safe:false}],[{safe:'true'}],[{safe:true},{safe:true}]].map(rows=>({rows})))('fails closed for invalid catalog result %#',async result=>{
    expect(await validateProcurementPermissions({query:vi.fn().mockResolvedValue(result)},PROFILE)).toBe(false);
  });
  it('requires explicit new import and provision confirmations',()=>{
    expect(importProfile({})).toBe('integrated-v1'); expect(importProfile(importEnv)).toBe(PROFILE);
    expect(importConfig(importArgs,importEnv)).toMatchObject({host:'127.0.0.1',port:5432,database:'synthetic_detector_anomalias_compras_test',user:'detector_migrator',ssl:false});
    expect(provisionConfig(provisionArgs,provisionEnv)).toMatchObject({host:'127.0.0.1',port:5432,database:'synthetic_detector_anomalias_compras_test',user:'detector_migrator',ssl:false});
  });
  it.each([undefined,'','procurement-spend/1.0:47128:synthetic-only','procurement-spend/1.0:47128:synthetic-only:unified-history-v1'])('rejects old or missing import confirmation %#',confirmation=>{
    expect(()=>importConfig(importArgs,{...importEnv,PROC_IMPORT_CONFIRM:confirmation})).toThrow('PROC_IMPORT_CONFIG');
  });
  it.each([undefined,'','synthetic-p4-catalog/1.0','synthetic-p4-api-procurement-unified-catalog/1.0'])('rejects old or missing provision confirmation %#',confirmation=>{
    expect(()=>provisionConfig(provisionArgs,{...provisionEnv,P4_PROVISION_CONFIRM:confirmation})).toThrow('P4_PROVISION_CONFIG_REQUIRED');
  });
  it('refuses new confirmations on previous or default profiles',()=>{
    expect(()=>importConfig(importArgs,{...importEnv,PROC_IMPORT_PROFILE:'unified-history-v1'})).toThrow();
    expect(()=>importConfig(importArgs,{...importEnv,PROC_IMPORT_PROFILE:undefined})).toThrow();
    expect(()=>provisionConfig(provisionArgs,{...provisionEnv,P4_PROVISION_PROFILE:'p4-api-procurement-unified-v1'})).toThrow();
    expect(()=>provisionConfig(provisionArgs,{...provisionEnv,P4_PROVISION_PROFILE:undefined})).toThrow();
  });
  it.each([URL_FIXTURE.replace('127.0.0.1','localhost'),URL_FIXTURE.replace('5432','5433'),URL_FIXTURE.replace('detector_migrator','detector_runtime'),URL_FIXTURE+'?schema=app'])('rejects altered connection targets %#',url=>{
    expect(()=>importConfig(importArgs,{...importEnv,PROC_IMPORT_URL:url})).toThrow();
    expect(()=>provisionConfig(provisionArgs,{...provisionEnv,P4_PROVISION_URL:url})).toThrow();
  });
  function deps(){
    const client={connect:vi.fn().mockResolvedValue(undefined),end:vi.fn().mockResolvedValue(undefined),on:vi.fn(),query:vi.fn()};
    const provision=vi.fn().mockResolvedValue({fixture:true});
    return {client,provision,loadCore:vi.fn().mockResolvedValue({provisionP4:provision,P4_MIGRATIONS:[],P4_PROCUREMENT_IMPORTED_ANALYSIS_MIGRATIONS}),createClient:vi.fn().mockResolvedValue(client),readMigration:vi.fn(async(name:string)=>migrationBytes(name)),nodeVersion:'24.20.0'};
  }
  it('checks all six actual migration artifacts before constructing a mocked client',async()=>{
    const d=deps(); expect(await runProvision(provisionArgs,provisionEnv,d)).toEqual({ok:true,value:{fixture:true}});
    expect(d.readMigration.mock.calls.map(c=>c[0])).toEqual(P4_PROCUREMENT_IMPORTED_ANALYSIS_MIGRATIONS.map(m=>m.name));
    expect(d.readMigration.mock.invocationCallOrder.at(-1)).toBeLessThan(d.createClient.mock.invocationCallOrder[0]);
    expect(d.provision).toHaveBeenCalledExactlyOnceWith(d.client,PROVISION); expect(d.client.end).toHaveBeenCalledOnce();
  });
  it.each(['missing','short','tampered','mixed'] as const)('refuses %s artifacts before constructing a client',async variant=>{
    const d=deps(); const core=await d.loadCore();
    if(variant==='missing')d.loadCore.mockResolvedValue({...core,P4_PROCUREMENT_IMPORTED_ANALYSIS_MIGRATIONS:undefined});
    if(variant==='short')d.loadCore.mockResolvedValue({...core,P4_PROCUREMENT_IMPORTED_ANALYSIS_MIGRATIONS:P4_PROCUREMENT_UNIFIED_MIGRATIONS});
    if(variant==='tampered'||variant==='mixed')d.readMigration.mockImplementation(async name=>name!==NAME?migrationBytes(name):Buffer.from(variant==='tampered'?sql+'-- changed\n':sql.replace('\n','\r\n')));
    expect(await runProvision(provisionArgs,provisionEnv,d)).toEqual({ok:false,code:'LOCAL_ARTIFACT'});
    expect(d.createClient).not.toHaveBeenCalled(); expect(d.provision).not.toHaveBeenCalled();
  });
  it('requires six approved migration records before any administrative write',async()=>{
    const identity={session_user:'detector_migrator',current_user:'detector_migrator',database:'synthetic_detector_anomalias_compras_test',host:'127.0.0.1',port:5432,version:180006,owner:'detector_migrator',restricted:true,plaintext:true,read_only:'off'};
    const query=vi.fn(async(text:string)=>{
      if(text.includes('p4:identity'))return {rows:[identity]};
      if(text.includes('p4:migrations'))return {rows:P4_PROCUREMENT_UNIFIED_MIGRATIONS.map(m=>({migration_name:m.name,checksum:m.hash,rolled_back:false,complete:true}))};
      return {rows:[]};
    });
    await expect(provisionP4({query},PROVISION)).rejects.toThrow('P4_PROVISION_MIGRATIONS');
    expect(query.mock.calls.map(c=>c[0])).not.toEqual(expect.arrayContaining([expect.stringContaining('LOCK TABLE')]));
    expect(query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
  });
});
