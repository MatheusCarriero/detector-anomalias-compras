import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { importConfig, runImport } from './procurement-import-cli.js';
import { importProcurement } from './procurement-import.js';
import type { ImportDocument } from './procurement-import.js';
import { PROCUREMENT_CONTRACT, PROCUREMENT_SOURCE_SHA256 } from './procurement-contract.js';
import { PROCUREMENT_MIGRATION, PROCUREMENT_UNIFIED_MIGRATION } from './procurement-migration.js';
import { P4_COMPARABILITY_MIGRATIONS } from '../purchases/purchase-provisioning.js';

const io=vi.hoisted(()=>({readFile:vi.fn(),realpath:vi.fn(),Client:vi.fn(function(){throw Error('Forbidden real PostgreSQL');})}));
vi.mock('pg',()=>({Client:io.Client}));
vi.mock('node:fs/promises',()=>({readFile:io.readFile,realpath:io.realpath}));
vi.mock('node:child_process',()=>({execFile:()=>{throw Error('No real Python needed');}}));
beforeEach(()=>{vi.clearAllMocks();vi.spyOn(Socket.prototype,'connect').mockImplementation(()=>{throw Error('Network forbidden');});});
afterEach(()=>vi.restoreAllMocks());
const env={PROC_IMPORT_URL:'postgresql://detector_migrator:FAKE@127.0.0.1:5432/synthetic_detector_anomalias_compras_test',
  PROC_IMPORT_TLS:'local-plaintext',PROC_IMPORT_CONFIRM:'procurement-spend/1.0:47128:synthetic-only'};
const args=['--import-synthetic-procurement'];
const migrations=[...P4_COMPARABILITY_MIGRATIONS,PROCUREMENT_MIGRATION];
function fixture(){
  // Parser/SQL validate all sixteen fields separately; this double tests transactions.
  const document:ImportDocument={contract:PROCUREMENT_CONTRACT,action:'import-source',source_sha256:PROCUREMENT_SOURCE_SHA256,
    row_count:47128,start_date:'2023-01-01',end_date:'2026-06-30',rows:Array.from({length:47128},(_,i)=>({line_number:i+1,occurrence:1,original:{po_id:`SYNTH-${i}`}}))};
  const state={existing:false,corrupt:false,safe:true,fail:'',unknownCommit:false,rollbackFail:false,
    target:{db:'synthetic_detector_anomalias_compras_test',actor:'detector_migrator',session:'detector_migrator',host:'127.0.0.1',port:5432,version:180006,restricted:true},
    migrations:migrations.map(m=>({migration_name:m.name,checksum:m.hash,rolled_back:false,complete:true}))};
  const query=vi.fn(async(sql:string,_params?:unknown[]):Promise<{rows:Record<string,unknown>[]}>=>{
    if(sql==='COMMIT'&&state.unknownCommit)throw Error('password');if(sql==='ROLLBACK'&&state.rollbackFail)throw Error('password');
    if(state.fail&&sql.includes(state.fail))throw Error('secret');
    if(sql.includes('procurement:identity'))return {rows:[state.target]};
    if(sql.includes('procurement:migrations'))return {rows:state.migrations};
    if(sql.includes('procurement:permissions'))return {rows:[{safe:state.safe}]};
    if(sql.includes('procurement:source */'))return {rows:state.existing?[{published:true}]:[]};
    if(sql.includes('procurement:rows'))return {rows:state.corrupt?[]:document.rows.map(row=>({...row}))};
    if(sql.includes('procurement:publish'))return {rows:[{sha256:PROCUREMENT_SOURCE_SHA256}]};
    return {rows:[]};
  });return {state,document,query};
}
it('requires explicit fixed-target opt-in before anything connects',async()=>{
  expect(importConfig(args,env)).toMatchObject({database:'synthetic_detector_anomalias_compras_test',user:'detector_migrator',ssl:false});
  await expect(runImport([],env)).rejects.toThrow('PROC_IMPORT_CONFIG');
});
it.each(['PROC_IMPORT_URL','PROC_IMPORT_TLS','PROC_IMPORT_CONFIRM'])('requires %s',key=>expect(()=>importConfig(args,{...env,[key]:undefined})).toThrow('PROC_IMPORT_CONFIG'));
it.each(['migration_changed','migration_missing','csv_changed'])('authenticates local content before constructing a client: %s',async kind=>{
  io.realpath.mockImplementation(async(path:string)=>path);
  io.readFile.mockImplementation(async(path:string)=>{
    if(kind==='migration_missing')throw Error('private path');
    if(kind==='migration_changed')return Buffer.from('-- altered SQL');
    if(path.endsWith('migration.sql'))return readFileSync(path);
    return Buffer.from('not the trusted source');
  });
  await expect(runImport(args,env)).rejects.toThrow(kind==='migration_missing'?'private path':kind==='migration_changed'?'PROC_IMPORT_LOCAL_ARTIFACT':'PROC_IMPORT_SOURCE');
  expect(io.Client).not.toHaveBeenCalled();
});
it.each(['PGPASSWORD','DATABASE_URL','DB_TEST_RUNTIME_URL','P4_PROVISION_URL','NODE_OPTIONS','PROC_IMPORT_UNKNOWN'])('rejects environment conflict %s',key=>expect(()=>importConfig(args,{...env,[key]:'SECRET'})).toThrow('PROC_IMPORT_CONFIG'));
it.each(['localhost','other_database','detector_runtime','5433','query','empty','control'])('rejects target %s',kind=>{
  let u=env.PROC_IMPORT_URL;if(kind==='localhost')u=u.replace('127.0.0.1','localhost');if(kind==='other_database')u=u.replace('synthetic_detector_anomalias_compras_test','synthetic_p4_comparability_test');
  if(kind==='detector_runtime')u=u.replace('detector_migrator',kind);if(kind==='5433')u=u.replace('5432',kind);if(kind==='query')u+='?sslmode=disable';
  if(kind==='empty')u=u.replace('FAKE','');if(kind==='control')u=u.replace('FAKE','%00');expect(()=>importConfig(args,{...env,PROC_IMPORT_URL:u})).toThrow('PROC_IMPORT_CONFIG');
});
it('imports atomically in bounded batches and publishes only after all 47128 rows',async()=>{
  const f=fixture();expect(await importProcurement(f,f.document)).toMatchObject({outcome:'imported',rows:47128});
  const sql=f.query.mock.calls.map(c=>c[0]);expect(sql[0]).toBe('BEGIN ISOLATION LEVEL READ COMMITTED');expect(sql.at(-1)).toBe('COMMIT');
  const inserts=f.query.mock.calls.filter(c=>c[0].includes('procurement:insert'));
  expect(inserts).toHaveLength(95);expect(inserts.flatMap(c=>JSON.parse(c[1]![1] as string))).toEqual(f.document.rows);
  expect(sql.findIndex(s=>s.includes('procurement:publish'))).toBeGreaterThan(sql.lastIndexOf(inserts.at(-1)![0]));
  expect(sql.some(s=>/^(?:\/\*[^]*?\*\/\s*)?(?:DELETE|TRUNCATE|DROP|UPDATE app\.)/.test(s))).toBe(false);
});
it('compares every original row on replay without another write',async()=>{
  const f=fixture();f.state.existing=true;expect(await importProcurement(f,f.document)).toMatchObject({outcome:'reused'});
  expect(f.query.mock.calls.some(c=>/^(?:\/\*[^]*?\*\/\s*)?(?:INSERT|UPDATE)\b/.test(c[0]))).toBe(false);
  f.state.corrupt=true;await expect(importProcurement(f,f.document)).rejects.toThrow('PROC_IMPORT_CONFLICT');expect(f.query.mock.calls.at(-1)![0]).toBe('ROLLBACK');
});
it.each(['missing','wrong_hash','unfinished','unexpected','duplicate'])('rejects migration %s before writes',async kind=>{
  const f=fixture();if(kind==='missing')f.state.migrations.pop();if(kind==='wrong_hash')f.state.migrations[2].checksum='0'.repeat(64);
  if(kind==='unfinished')f.state.migrations[0].complete=false;if(kind==='unexpected')f.state.migrations.push({...f.state.migrations[0],migration_name:'unknown'});
  if(kind==='duplicate')f.state.migrations.push(f.state.migrations[0]);await expect(importProcurement(f,f.document)).rejects.toThrow('PROC_IMPORT_MIGRATIONS');
  expect(f.query.mock.calls.some(c=>/^(?:\/\*[^]*?\*\/\s*)?(?:INSERT|UPDATE)\b/.test(c[0]))).toBe(false);
});
it('allows resolved historical attempts and approved uniform CRLF checksums',async()=>{
  const f=fixture();f.state.migrations[2].checksum=migrations[2].crlfHash;
  f.state.migrations.push({...f.state.migrations[0],rolled_back:true,complete:false,checksum:'old-aborted'});
  expect(await importProcurement(f,f.document)).toMatchObject({outcome:'imported'});
});
it.each(['permissions','target','source','insert','publish','commit','rollback'])('fails closed for %s without retry',async kind=>{
  const f=fixture();if(kind==='permissions')f.state.safe=false;if(kind==='target')f.state.target.actor='postgres';if(kind==='source')f.document.source_sha256='0'.repeat(64);
  if(kind==='insert'||kind==='publish')f.state.fail='procurement:'+kind;if(kind==='commit')f.state.unknownCommit=true;
  if(kind==='rollback'){f.state.fail='procurement:insert';f.state.rollbackFail=true;}
  await expect(importProcurement(f,f.document)).rejects.toThrow('PROC_IMPORT_');
  expect(f.query.mock.calls.filter(c=>c[0]==='COMMIT').length).toBeLessThanOrEqual(1);
});
it('pins additive SQL, immutability, grants and a stable snapshot',()=>{
  const sql=readFileSync(new URL('../../../prisma/migrations/20261129000100_procurement_integrated/migration.sql',import.meta.url),'utf8').replaceAll('\r\n','\n');
  expect(createHash('sha256').update(sql).digest('hex')).toBe(PROCUREMENT_MIGRATION.hash);
  expect(createHash('sha256').update(sql.replaceAll('\n','\r\n')).digest('hex')).toBe(PROCUREMENT_MIGRATION.crlfHash);
  expect(sql.match(/CREATE TABLE procurement\./g)).toHaveLength(3);expect(sql.match(/CREATE FUNCTION procurement\./g)).toHaveLength(10);
  expect(sql.match(/SECURITY DEFINER SET search_path=pg_catalog/g)).toHaveLength(5);
  expect(sql).toContain('recorded_at timestamptz(3)');expect(sql).toContain('pg_advisory_xact_lock');
  expect(sql).toContain("DEFAULT date_trunc('milliseconds',clock_timestamp())");
  expect(sql).toContain('h.order_date<o.order_date');expect(sql).toContain('BEFORE UPDATE OR DELETE');
  expect(sql).not.toMatch(/ALTER TABLE app\.|GRANT SELECT|ALTER DEFAULT PRIVILEGES|EXECUTE format/i);
});

const unifiedEnv={...env,PROC_IMPORT_PROFILE:'unified-history-v1',
  PROC_IMPORT_CONFIRM:'procurement-spend/1.0:47128:synthetic-only:unified-history-v1'};
it('binds the new importer profile to its own explicit confirmation',()=>{
  expect(importConfig(args,unifiedEnv).database).toBe('synthetic_detector_anomalias_compras_test');
  expect(()=>importConfig(args,{...unifiedEnv,PROC_IMPORT_CONFIRM:env.PROC_IMPORT_CONFIRM})).toThrow('PROC_IMPORT_CONFIG');
  expect(()=>importConfig(args,{...env,PROC_IMPORT_CONFIRM:unifiedEnv.PROC_IMPORT_CONFIRM})).toThrow('PROC_IMPORT_CONFIG');
  expect(()=>importConfig(args,{...unifiedEnv,PROC_IMPORT_PROFILE:'unknown'})).toThrow('PROC_IMPORT_CONFIG');
});
it.each(['LF','CRLF'])('preserves replay on the explicit five-migration profile (%s)',async eol=>{
  const f=fixture();f.state.existing=true;const m=PROCUREMENT_UNIFIED_MIGRATION;
  f.state.migrations.push({migration_name:m.name,checksum:eol==='LF'?m.hash:m.crlfHash,rolled_back:false,complete:true});
  f.state.migrations.unshift({...f.state.migrations[0],checksum:'historical',rolled_back:true,complete:false});
  expect(await importProcurement(f,f.document,'unified-history-v1')).toMatchObject({outcome:'reused'});
  const calls=f.query.mock.calls;
  expect(calls.some(c=>/INSERT INTO|UPDATE procurement/.test(c[0]))).toBe(false);
  const acl=calls.find(c=>c[0].includes('procurement:permissions'))!;
  expect(acl[1]![0]).toHaveLength(7);
});
it.each(['missing','unfinished','bad-hash','unknown','duplicate','permission','old-profile'])('rejects unsafe unified deployment %s before import writes',async scenario=>{
  const f=fixture();const m=PROCUREMENT_UNIFIED_MIGRATION;
  if(scenario!=='missing')f.state.migrations.push({migration_name:m.name,checksum:scenario==='bad-hash'?'0'.repeat(64):m.hash,rolled_back:false,complete:scenario!=='unfinished'});
  if(scenario==='unknown')f.state.migrations.push({...f.state.migrations[0],migration_name:'unknown'});
  if(scenario==='duplicate')f.state.migrations.push({...f.state.migrations[4]});
  if(scenario==='permission')f.state.safe=false;
  await expect(importProcurement(f,f.document,scenario==='old-profile'?'integrated-v1':'unified-history-v1')).rejects.toThrow(/PROC_IMPORT_(MIGRATIONS|PERMISSION)/);
  expect(f.query.mock.calls.some(c=>/INSERT INTO|UPDATE procurement/.test(c[0]))).toBe(false);
});
it('checks the fifth local artifact before constructing any client',async()=>{
  io.readFile.mockImplementation(async(path:string)=>path.includes(PROCUREMENT_UNIFIED_MIGRATION.name)?Buffer.from('-- changed'):readFileSync(path));
  await expect(runImport(args,unifiedEnv)).rejects.toThrow('PROC_IMPORT_LOCAL_ARTIFACT');
  expect(io.Client).not.toHaveBeenCalled();
});