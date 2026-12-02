import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PROCUREMENT_ANALYSIS_RESULTS_MIGRATION, procurementMigrations } from './procurement-migration.js';
import { PROCUREMENT_ANALYSIS_RESULTS_INTERFACES, PROCUREMENT_IMPORTED_ANALYSIS_INTERFACES, validateProcurementPermissions } from './procurement-permissions.js';
import { importConfig, importProfile } from './procurement-import-cli.js';
import { P4_PROCUREMENT_ANALYSIS_RESULTS_MIGRATIONS, P4_PROCUREMENT_IMPORTED_ANALYSIS_MIGRATIONS } from '../purchases/purchase-provisioning.js';
import { provisionConfig } from '../purchases/purchase-provision-cli.js';

const NAME = '20261201000300_procurement_analysis_results';
const PROFILE = 'analysis-results-v1';
const PROVISION = 'p4-api-procurement-analysis-results-v1';
const URL_FIXTURE = 'postgresql://detector_migrator:fixture-only@127.0.0.1:5432/synthetic_detector_anomalias_compras_test';
const bytes = readFileSync(new URL(`../../../prisma/migrations/${NAME}/migration.sql`, import.meta.url));
const sql = bytes.toString('utf8').replaceAll('\r\n','\n');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

// Offline structural checks only; connected SQL tests validate actual semantics.
describe('analysis results migration', () => {
  it('pins both uniform encodings and preserves previous profiles', () => {
    const lf = Buffer.from(sql); const crlf = Buffer.from(sql.replaceAll('\n','\r\n'));
    expect(bytes.equals(lf) || bytes.equals(crlf)).toBe(true);
    expect(PROCUREMENT_ANALYSIS_RESULTS_MIGRATION).toEqual({name:NAME,hash:sha(lf),crlfHash:sha(crlf)});
    expect(procurementMigrations(PROFILE)).toEqual([...procurementMigrations('imported-analysis-v1'),PROCUREMENT_ANALYSIS_RESULTS_MIGRATION]);
    expect(P4_PROCUREMENT_ANALYSIS_RESULTS_MIGRATIONS).toEqual([...P4_PROCUREMENT_IMPORTED_ANALYSIS_MIGRATIONS,PROCUREMENT_ANALYSIS_RESULTS_MIGRATION]);
    expect(P4_PROCUREMENT_ANALYSIS_RESULTS_MIGRATIONS).toHaveLength(7);
  });
  it('adds one append-only table and exactly two controlled interfaces', () => {
    expect(sql.trim().startsWith('BEGIN;')).toBe(true);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql.match(/CREATE TABLE procurement\./g)).toHaveLength(1);
    expect(sql.match(/CREATE FUNCTION procurement\./g)).toHaveLength(2);
    expect(sql).toContain('REFERENCES procurement.operation(id)');
    expect(sql).toContain('REFERENCES procurement.historical_line(source_sha256,line_number)');
    expect(sql).toContain('BEFORE UPDATE OR DELETE ON procurement.analysis_result');
    expect(sql).toContain('BEFORE TRUNCATE ON procurement.analysis_result');
    expect(sql).toContain('REVOKE ALL ON TABLE procurement.analysis_result FROM PUBLIC,detector_runtime');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION procurement.v1_analysis_save(jsonb),procurement.v1_analysis_list(text,text,integer) TO detector_runtime');
    expect(sql).toContain('VOLATILE SECURITY DEFINER SET search_path=pg_catalog');
    expect(sql).toContain('STABLE SECURITY DEFINER SET search_path=pg_catalog');
    expect(sql.match(/INSERT INTO procurement\.analysis_result/g)).toHaveLength(1);
  });
  it('pins scientific boundaries and limits read results', () => {
    expect(sql).toContain("purchase_date NOT BETWEEN DATE '2026-01-01' AND DATE '2026-06-30'");
    expect(sql).toContain("(ind#>>'{reference,sample_count}')::numeric<>13386");
    expect(sql).toContain("kind='imported' AND (p_response->>'history_count')::numeric>=47128");
    expect(sql).toContain("(p_response#>>'{support,supplier_item}')::numeric>(p_response#>>'{support,item}')::numeric");
    expect(sql).toContain("(p_response#>>'{support,supplier_item}')::numeric>(p_response#>>'{support,supplier}')::numeric");
    expect(sql).toContain('p_limit NOT BETWEEN 1 AND 100');
    expect(sql).toContain('ORDER BY recorded_at DESC,id DESC LIMIT p_limit');
  });
  it('checks the new inventory and preserves the previous allowlist', async () => {
    const query = vi.fn().mockResolvedValue({rows:[{safe:true}]});
    expect(await validateProcurementPermissions({query}, PROFILE)).toBe(true);
    expect(PROCUREMENT_ANALYSIS_RESULTS_INTERFACES).toEqual([...PROCUREMENT_IMPORTED_ANALYSIS_INTERFACES,'procurement.v1_analysis_save(jsonb)','procurement.v1_analysis_list(text,text,integer)']);
    const [statement,params] = query.mock.calls[0];
    expect(statement).toContain('p.pronamespace=n.oid)=15');
    expect(statement).toContain('ANY($1::text[]))=10');
    expect(params).toEqual([[...PROCUREMENT_ANALYSIS_RESULTS_INTERFACES],['source_version','historical_line','operation','analysis_result']]);
    expect(await validateProcurementPermissions({query:vi.fn().mockResolvedValue({rows:[{safe:false}]})},PROFILE)).toBe(false);
  });
  it('requires explicit opt-in for both administrative profiles', () => {
    const i = {PROC_IMPORT_PROFILE:PROFILE,PROC_IMPORT_CONFIRM:`procurement-spend/1.0:47128:synthetic-only:${PROFILE}`,PROC_IMPORT_TLS:'local-plaintext',PROC_IMPORT_URL:URL_FIXTURE};
    const p = {P4_PROVISION_PROFILE:PROVISION,P4_PROVISION_CONFIRM:'synthetic-p4-api-procurement-analysis-results-catalog/1.0',P4_PROVISION_TLS:'local-plaintext',P4_PROVISION_URL:URL_FIXTURE};
    expect(importProfile({})).toBe('integrated-v1');
    expect(importConfig(['--import-synthetic-procurement'],i)).toMatchObject({user:'detector_migrator',host:'127.0.0.1',port:5432});
    expect(provisionConfig(['--execute-synthetic-p4'],p)).toMatchObject({user:'detector_migrator',host:'127.0.0.1',port:5432});
    expect(()=>importConfig(['--import-synthetic-procurement'],{...i,PROC_IMPORT_CONFIRM:'procurement-spend/1.0:47128:synthetic-only:imported-analysis-v1'})).toThrow('PROC_IMPORT_CONFIG');
    expect(()=>provisionConfig(['--execute-synthetic-p4'],{...p,P4_PROVISION_CONFIRM:'synthetic-p4-api-procurement-imported-analysis-catalog/1.0'})).toThrow('P4_PROVISION_CONFIG_REQUIRED');
  });
});
