import { readFile,realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { P4_COMPARABILITY_MIGRATIONS } from '../purchases/purchase-provisioning.js';
import { procurementMigrations } from './procurement-migration.js';
import type { ProcurementProfile } from './procurement-migration.js';
import { PROCUREMENT_SOURCE_SHA256 } from './procurement-contract.js';
import { importProcurement } from './procurement-import.js';
import type { ImportDocument } from './procurement-import.js';
const root=fileURLToPath(new URL('../../../',import.meta.url));
export function importProfile(env:NodeJS.ProcessEnv):ProcurementProfile {
  const profile=env.PROC_IMPORT_PROFILE??'integrated-v1';
  if(profile!=='integrated-v1'&&profile!=='unified-history-v1'&&profile!=='imported-analysis-v1'&&profile!=='analysis-results-v1'&&profile!=='dashboard-v1')throw Error('PROC_IMPORT_CONFIG');
  return profile;
}
export function importConfig(args:string[],env:NodeJS.ProcessEnv){
  const profile=importProfile(env);
  const confirmation=profile==='integrated-v1'?'procurement-spend/1.0:47128:synthetic-only':`procurement-spend/1.0:47128:synthetic-only:${profile}`;
  if(args.length!==1||args[0]!=='--import-synthetic-procurement'||env.PROC_IMPORT_CONFIRM!==confirmation
    ||env.PROC_IMPORT_TLS!=='local-plaintext'||!env.PROC_IMPORT_URL)throw Error('PROC_IMPORT_CONFIG');
  for(const [key,v]of Object.entries(env))if(v&&(/^(PG.*|DB_TEST_.*|P4_.*|DATABASE_URL|DIRECT_URL|SHADOW_DATABASE_URL|NODE_OPTIONS|NODE_DEBUG.*|DEBUG|CI)$/i.test(key)
    ||(/^PROC_IMPORT_/i.test(key)&&!['PROC_IMPORT_URL','PROC_IMPORT_CONFIRM','PROC_IMPORT_TLS','PROC_IMPORT_PROFILE'].includes(key))))throw Error('PROC_IMPORT_CONFIG');
  let u:URL;let password:string;try{u=new URL(env.PROC_IMPORT_URL);password=decodeURIComponent(u.password);}catch{throw Error('PROC_IMPORT_CONFIG');}
  if(!['postgresql:','postgres:'].includes(u.protocol)||u.hostname!=='127.0.0.1'||u.port!=='5432'||u.pathname!=='/synthetic_detector_anomalias_compras_test'
    ||u.username!=='detector_migrator'||!password||u.search||u.hash||Array.from(env.PROC_IMPORT_URL+password).some(c=>c.charCodeAt(0)<=32||c.charCodeAt(0)===127))throw Error('PROC_IMPORT_CONFIG');
  return {host:'127.0.0.1',port:5432,database:'synthetic_detector_anomalias_compras_test',user:'detector_migrator',password,
    ssl:false,connectionTimeoutMillis:3000,query_timeout:25000,statement_timeout:20000,idle_in_transaction_session_timeout:10000,options:'-c search_path=pg_catalog'};
}
export async function runImport(args:string[],env:NodeJS.ProcessEnv){
  const config=importConfig(args,env);
  if(process.versions.node.split('.')[0]!=='24')throw Error('PROC_IMPORT_NODE');
  // All local trust checks and parsing finish BEFORE constructing a database client.
  const profile=importProfile(env);
  for(const m of [...P4_COMPARABILITY_MIGRATIONS,...procurementMigrations(profile)]){
    const bytes=await readFile(join(root,'prisma/migrations',m.name,'migration.sql'));const lf=Buffer.from(bytes.toString('utf8').replaceAll('\r\n','\n'));
    const crlf=Buffer.from(lf.toString().replaceAll('\n','\r\n'));
    if(createHash('sha256').update(lf).digest('hex')!==m.hash||(!bytes.equals(lf)&&!bytes.equals(crlf)))throw Error('PROC_IMPORT_LOCAL_ARTIFACT');
  }
  const csv=join(root,'data/external/procurement_spend/purchase_orders.csv');
  if(await realpath(csv)!==csv||createHash('sha256').update(await readFile(csv)).digest('hex')!==PROCUREMENT_SOURCE_SHA256)throw Error('PROC_IMPORT_SOURCE');
  const childEnv:NodeJS.ProcessEnv={};for(const k of ['SystemRoot','WINDIR','TEMP','TMP'])if(env[k])childEnv[k]=env[k];
  const document=await new Promise<ImportDocument>((resolve,reject)=>{
    const child=execFile(join(root,'.venv-procurement',process.platform==='win32'?'Scripts/python.exe':'bin/python'),['-I','-B','-X','utf8',join(root,'ml/procurement_v2/integrated_runner.py')],
      {cwd:root,shell:false,windowsHide:true,env:childEnv,encoding:'utf8',maxBuffer:32*1024*1024,timeout:60000,killSignal:'SIGKILL'},(err,out,stderr)=>{
        if(err||stderr)return reject(Error('PROC_IMPORT_SOURCE'));try{resolve(JSON.parse(out));}catch{reject(Error('PROC_IMPORT_SOURCE'));}
      });
    child.stdin?.on('error',()=>reject(Error('PROC_IMPORT_SOURCE')));
    child.stdin?.end(JSON.stringify({contract:'procurement-integrated/1.0',action:'import-source'}));
  });
  const {Client}=await import('pg');const client=new Client(config);let result:unknown;
  let asynchronousError=false;
  client.on('error',()=>{asynchronousError=true;});
  try{await client.connect();if(asynchronousError)throw Error('PROC_IMPORT_CONNECT');
    result=await importProcurement(client,document,profile);if(asynchronousError)throw Error('PROC_IMPORT_COMMIT_UNKNOWN');
  }finally{await client.end().catch(()=>{throw Error('PROC_IMPORT_DISCONNECT_UNKNOWN');});}
  return result;
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const deadline=setTimeout(()=>{console.error('PROC_IMPORT_DEADLINE_OUTCOME_UNKNOWN');process.exit(1);},180000);
  try{const value=await runImport(process.argv.slice(2),process.env);console.log(JSON.stringify({ok:true,value}));}
  catch(error){const code=error instanceof Error&&/^PROC_IMPORT_[A-Z_]+$/.test(error.message)?error.message:'PROC_IMPORT_FAILURE';console.log(JSON.stringify({ok:false,code}));process.exitCode=1;}
  finally{clearTimeout(deadline);}
}
