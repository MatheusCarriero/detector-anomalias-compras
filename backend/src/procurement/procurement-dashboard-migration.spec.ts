import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PROCUREMENT_DASHBOARD_MIGRATION, procurementMigrations } from './procurement-migration.js';
import { PROCUREMENT_DASHBOARD_INTERFACES, PROCUREMENT_ANALYSIS_RESULTS_INTERFACES, validateProcurementPermissions } from './procurement-permissions.js';
import { P4_PROCUREMENT_DASHBOARD_MIGRATIONS, P4_PROCUREMENT_ANALYSIS_RESULTS_MIGRATIONS } from '../purchases/purchase-provisioning.js';
import { importConfig } from './procurement-import-cli.js';
import { provisionConfig } from '../purchases/purchase-provision-cli.js';

const name = '20261202000100_procurement_dashboard';
const sql = readFileSync(new URL(`../../../prisma/migrations/${name}/migration.sql`, import.meta.url),'utf8').replaceAll('\r\n','\n');
const sha = (s:string) => createHash('sha256').update(s).digest('hex');
const url = 'postgresql://detector_migrator:fixture-only@127.0.0.1:5432/synthetic_detector_anomalias_compras_test';

describe('dashboard migration',()=>{
  it('pins the new migration without changing previous profiles',()=>{
    expect(PROCUREMENT_DASHBOARD_MIGRATION).toEqual({name,hash:sha(sql),crlfHash:sha(sql.replaceAll('\n','\r\n'))});
    expect(procurementMigrations('dashboard-v1')).toEqual([...procurementMigrations('analysis-results-v1'),PROCUREMENT_DASHBOARD_MIGRATION]);
    expect(P4_PROCUREMENT_DASHBOARD_MIGRATIONS).toEqual([...P4_PROCUREMENT_ANALYSIS_RESULTS_MIGRATIONS,PROCUREMENT_DASHBOARD_MIGRATION]);
    expect(P4_PROCUREMENT_DASHBOARD_MIGRATIONS).toHaveLength(8);
  });
  it('adds only a read-only aggregate function with restricted execution',()=>{
    expect(sql.match(/CREATE FUNCTION procurement\./g)).toHaveLength(1);
    expect(sql).toContain('STABLE SECURITY DEFINER SET search_path=pg_catalog');
    expect(sql).toContain('REVOKE ALL ON FUNCTION procurement.v1_dashboard() FROM PUBLIC,detector_runtime');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION procurement.v1_dashboard() TO detector_runtime');
    expect(sql).not.toMatch(/CREATE TABLE|INSERT INTO|UPDATE procurement\.|DELETE FROM|TRUNCATE TABLE/);
    expect(sql).toContain('count(DISTINCT (origin,operation_id))');
    expect(sql.match(/WHERE source_sha256=source/g)).toHaveLength(3);
  });
  it('extends only the explicit dashboard permissions profile',async()=>{
    const query=vi.fn().mockResolvedValue({rows:[{safe:true}]});
    expect(await validateProcurementPermissions({query},'dashboard-v1')).toBe(true);
    expect(PROCUREMENT_DASHBOARD_INTERFACES).toEqual([...PROCUREMENT_ANALYSIS_RESULTS_INTERFACES,'procurement.v1_dashboard()']);
    expect(query.mock.calls[0][0]).toContain('p.pronamespace=n.oid)=16');
    expect(query.mock.calls[0][1]).toEqual([[...PROCUREMENT_DASHBOARD_INTERFACES],['source_version','historical_line','operation','analysis_result']]);
  });
  it('requires explicit dashboard administrative confirmations',()=>{
    const i={PROC_IMPORT_PROFILE:'dashboard-v1',PROC_IMPORT_CONFIRM:'procurement-spend/1.0:47128:synthetic-only:dashboard-v1',PROC_IMPORT_TLS:'local-plaintext',PROC_IMPORT_URL:url};
    const p={P4_PROVISION_PROFILE:'p4-api-procurement-dashboard-v1',P4_PROVISION_CONFIRM:'synthetic-p4-api-procurement-dashboard-catalog/1.0',P4_PROVISION_TLS:'local-plaintext',P4_PROVISION_URL:url};
    expect(importConfig(['--import-synthetic-procurement'],i)).toMatchObject({user:'detector_migrator'});
    expect(provisionConfig(['--execute-synthetic-p4'],p)).toMatchObject({user:'detector_migrator'});
    expect(()=>importConfig(['--import-synthetic-procurement'],{...i,PROC_IMPORT_CONFIRM:'wrong'})).toThrow();
    expect(()=>provisionConfig(['--execute-synthetic-p4'],{...p,P4_PROVISION_CONFIRM:'wrong'})).toThrow();
  });
});
