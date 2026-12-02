export const PROCUREMENT_MIGRATION = Object.freeze({ name: '20261129000100_procurement_integrated',
  hash: '64ef3373a4b1f9f953bb4e2a3aa73f4c0ce5fe357fe739d46a21fc560da95f14',
  crlfHash: 'b9cd39563e66c6af3a1e0e68fa92aadb52628fdba3421dc873b8da35e3c48852' });

export const PROCUREMENT_UNIFIED_MIGRATION = Object.freeze({
  name: '20261201000100_procurement_unified_history',
  hash: 'e9af859a754994c08602b64d3c62aa955c262411c21ca6d93980ade1d8c508d5',
  crlfHash: 'f9c692a73a89ff48215d74c27ff6cb7c1fff8f5f778c146196cec11050c6e4a9',
});
export const PROCUREMENT_IMPORTED_ANALYSIS_MIGRATION = Object.freeze({
  name: '20261201000200_procurement_imported_analysis',
  hash: 'cf007ee52a83327bada499db4c58a96f6afd13dc9719d3bcbc48cc51fa29ab0b',
  crlfHash: 'b81b443d0aeb67424b3cb6eb5f04c824afd797c7a1876be1020c43a6fe1d8afa',
});
export const PROCUREMENT_ANALYSIS_RESULTS_MIGRATION = Object.freeze({
  name: '20261201000300_procurement_analysis_results',
  hash: '28eda05403645028128978ca50d417d21f40f53a8486a632270f65bcac6a6eaa',
  crlfHash: 'f7a6a4b465afd0320a2c6bc4f8c8175571efe69a8492207d8310c8c7fa09298a',
});
export const PROCUREMENT_DASHBOARD_MIGRATION = Object.freeze({
  name: '20261202000100_procurement_dashboard',
  hash: 'cc37a6f2fb7a92f81327e63e736a58032fb9053c87a85b703afa27e998f94089',
  crlfHash: '3cb5190643469e73f5a8b7e00e556f44cb44c9647ea9026f70c74294c3dd25f8',
});
export type ProcurementProfile = 'integrated-v1' | 'unified-history-v1' | 'imported-analysis-v1' | 'analysis-results-v1' | 'dashboard-v1';
export function procurementMigrations(profile: ProcurementProfile = 'integrated-v1'): { name: string; hash: string; crlfHash: string }[] {
  if (profile === 'integrated-v1') return [PROCUREMENT_MIGRATION];
  if (profile === 'unified-history-v1') return [PROCUREMENT_MIGRATION, PROCUREMENT_UNIFIED_MIGRATION];
  if (profile === 'imported-analysis-v1') return [PROCUREMENT_MIGRATION, PROCUREMENT_UNIFIED_MIGRATION, PROCUREMENT_IMPORTED_ANALYSIS_MIGRATION];
  if (profile === 'analysis-results-v1') return [PROCUREMENT_MIGRATION, PROCUREMENT_UNIFIED_MIGRATION, PROCUREMENT_IMPORTED_ANALYSIS_MIGRATION, PROCUREMENT_ANALYSIS_RESULTS_MIGRATION];
  if (profile === 'dashboard-v1') return [...procurementMigrations('analysis-results-v1'), PROCUREMENT_DASHBOARD_MIGRATION];
  throw Error('PROC_PROFILE');
}
