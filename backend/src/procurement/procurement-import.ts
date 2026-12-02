import { isDeepStrictEqual } from 'node:util';
import { P4_COMPARABILITY_MIGRATIONS } from '../purchases/purchase-provisioning.js';
import { procurementMigrations } from './procurement-migration.js';
import type { ProcurementProfile } from './procurement-migration.js';
import { validateProcurementPermissions } from './procurement-permissions.js';
import { PROCUREMENT_CONTRACT, PROCUREMENT_SOURCE_SHA256 } from './procurement-contract.js';
import type { ImportedRow } from './procurement-contract.js';
export interface ImportDocument {contract:string;action:string;source_sha256:string;row_count:number;start_date:string;end_date:string;rows:ImportedRow[]}
export interface ImportClient {query(sql:string,values?:unknown[]):Promise<{rows:Record<string,unknown>[]}>}
function check(ok:unknown,code='INTEGRITY'):asserts ok {if(!ok)throw Error('PROC_IMPORT_'+code);}
export async function importProcurement(client:ImportClient,document:ImportDocument,profile:ProcurementProfile='integrated-v1'){
  const expected=[...P4_COMPARABILITY_MIGRATIONS,...procurementMigrations(profile)];
  check(document.contract===PROCUREMENT_CONTRACT&&document.action==='import-source'&&document.source_sha256===PROCUREMENT_SOURCE_SHA256
    &&document.row_count===47128&&document.rows.length===47128&&document.start_date==='2023-01-01'&&document.end_date==='2026-06-30','SOURCE');
  check(document.rows.every((row,index)=>row.line_number===index+1&&Number.isInteger(row.occurrence)&&row.occurrence>0),'SOURCE');
  let started=false;let committing=false;
  try{
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');started=true;
    await client.query("SET LOCAL search_path=pg_catalog");
    await client.query("SET LOCAL statement_timeout='20s'");
    const who=(await client.query(`/* procurement:identity */ SELECT current_database() db,current_user::text actor,session_user::text session,
      host(inet_server_addr()) host,inet_server_port() port,current_setting('server_version_num')::integer version,
      NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) restricted
      FROM pg_catalog.pg_roles WHERE rolname=current_user`)).rows;
    check(who.length===1&&who[0].db==='synthetic_detector_anomalias_compras_test'&&who[0].actor==='detector_migrator'
      &&who[0].session==='detector_migrator'&&who[0].host==='127.0.0.1'&&who[0].port===5432&&who[0].restricted===true
      &&Number(who[0].version)>=180000&&Number(who[0].version)<190000,'TARGET');
    const migrations=(await client.query(`/* procurement:migrations */ SELECT migration_name,checksum,rolled_back_at IS NOT NULL rolled_back,
      finished_at IS NOT NULL AND rolled_back_at IS NULL AND applied_steps_count=1 complete FROM app._prisma_migrations`)).rows;
    check(migrations.every(r=>expected.some(e=>e.name===r.migration_name)&&typeof r.rolled_back==='boolean'&&(!r.rolled_back||r.complete===false)),'MIGRATIONS');
    const active=migrations.filter(r=>!r.rolled_back);
    check(active.length===expected.length&&expected.every(e=>{const rows=active.filter(r=>r.migration_name===e.name);
      return rows.length===1&&rows[0].complete===true&&[e.hash,e.crlfHash].includes(String(rows[0].checksum));}),'MIGRATIONS');
    check(await validateProcurementPermissions(client,profile),'PERMISSION');
    await client.query("SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('procurement-import-v1',0))");
    const existing=(await client.query('/* procurement:source */ SELECT published FROM procurement.source_version WHERE sha256=$1',[PROCUREMENT_SOURCE_SHA256])).rows;
    if(existing.length){
      check(existing.length===1&&existing[0].published===true,'CONFLICT');
      const stored=(await client.query('/* procurement:rows */ SELECT line_number,occurrence,original FROM procurement.historical_line WHERE source_sha256=$1 ORDER BY line_number',[PROCUREMENT_SOURCE_SHA256])).rows;
      check(isDeepStrictEqual(stored,document.rows),'CONFLICT');
    } else {
      await client.query(`/* procurement:source-create */ INSERT INTO procurement.source_version(sha256,row_count,start_date,end_date,origin,monetary_unit)
        VALUES($1,47128,DATE '2023-01-01',DATE '2026-06-30','synthetic','unspecified_source_unit')`,[PROCUREMENT_SOURCE_SHA256]);
      for(let i=0;i<document.rows.length;i+=500){
        await client.query(`/* procurement:insert */ INSERT INTO procurement.historical_line(source_sha256,line_number,occurrence,po_id,order_date,item,supplier_id,business_unit,unit_price,quantity,line_total,original)
          SELECT $1,r.line_number,r.occurrence,r.original->>'po_id',(r.original->>'order_date')::date,r.original->>'item',r.original->>'supplier_id',
            r.original->>'business_unit',(r.original->>'unit_price')::numeric,(r.original->>'quantity')::bigint,(r.original->>'line_total')::numeric,r.original
          FROM jsonb_to_recordset($2::jsonb) r(line_number integer,occurrence integer,original jsonb)`,[PROCUREMENT_SOURCE_SHA256,JSON.stringify(document.rows.slice(i,i+500))]);
      }
      // Trigger checks cardinality, ordinal coverage, range and duplicate occurrences.
      const published=(await client.query('/* procurement:publish */ UPDATE procurement.source_version SET published=true,published_at=clock_timestamp() WHERE sha256=$1 AND NOT published RETURNING sha256',[PROCUREMENT_SOURCE_SHA256])).rows;
      check(published.length===1&&published[0].sha256===PROCUREMENT_SOURCE_SHA256,'INTEGRITY');
    }
    committing=true;await client.query('COMMIT');started=false;
    return {contract:PROCUREMENT_CONTRACT,outcome:existing.length?'reused':'imported',rows:47128,source_sha256:PROCUREMENT_SOURCE_SHA256};
  }catch(error){
    if(committing)throw Error('PROC_IMPORT_COMMIT_UNKNOWN');
    if(started){try{await client.query('ROLLBACK');}catch{throw Error('PROC_IMPORT_ROLLBACK_UNKNOWN');}}
    if(error instanceof Error&&/^PROC_IMPORT_[A-Z_]+$/.test(error.message))throw error;
    throw Error('PROC_IMPORT_DATABASE');
  }
}
