import { createHash } from 'node:crypto';
import { FEATURES, MODEL, SOURCE_SHA256 } from '../../src/demo/procurement-demo-contract.js';
import type { ProcurementSnapshot } from '../../src/procurement/procurement-contract.js';

export function analysisFixture() {
  const snapshot: ProcurementSnapshot = { source_sha256: SOURCE_SHA256, source_count: 47128, published: true,
    snapshot_at: '2026-11-29T15:00:00.000Z', window: { start: '2024-10-25', end: '2025-01-23' }, history_count: 20, history: [],
    operation: { id: '77777777-7777-4777-8777-777777777777', idempotency_key: '88888888-8888-4888-8888-888888888888',
      order_date: '2025-01-23', supplier_id: 'SUP-038', item: 'Synthetic item', business_unit: 'Manufacturing',
      quantity: 3, unit_price: '60.00', line_total: '180.00', recorded_at: '2026-11-29T14:00:00.000Z' } };
  snapshot.history=Array.from({length:20},(_,i)=>({line_number:i+1,occurrence:1,original:{
    po_id:`SYNTH-${i}`,order_date:`2025-01-${String(i+1).padStart(2,'0')}`,promised_delivery_date:'2025-01-25',actual_delivery_date:'2025-01-25',
    supplier_id:'SUP-038',supplier_name:'Synthetic supplier',supplier_country:'Synthetic country',category:'Synthetic category',item:'Synthetic item',
    business_unit:'Manufacturing',unit_price:'50.00',quantity:'3',line_total:'150.00',payment_terms:'Net 30',on_contract:'True',quality_rejected:'False'}}));
  // Constant synthetic prices: median 50, IQR zero (valid relative IQR = 0).
  const result = { contract: 'procurement-integrated/1.0', action: 'analyze', status: 'available',
    source_sha256: SOURCE_SHA256, operation_id: snapshot.operation.id, feature_names: [...FEATURES], values: [1.2, 1, 0, 20, 20],
    window: { ...snapshot.window, end_exclusive: true }, coverage: { start_date: '2023-01-01', end_date: '2026-06-30', complete: true, status: 'complete' },
    support: { window: 20, item: 20, supplier: 20, supplier_item: 20, business_unit: 20 },
    diagnostics: { item: { unit_price: {q1:50,median:50,q3:50,iqr:0,mad:0}, quantity: {q1:3,median:3,q3:3,iqr:0,mad:0},
      line_total: {q1:150,median:150,q3:150,iqr:0,mad:0} }, supplier_item: { unit_price: {q1:50,median:50,q3:50,iqr:0,mad:0} } },
    unavailability: Object.fromEntries(['price_to_item_median_90d', 'price_iqr_distance_90d', 'item_price_relative_iqr_90d',
      'quantity_to_item_median_90d', 'total_to_item_median_90d', 'price_to_supplier_item_median_90d', 'supplier_lines_90d',
      'supplier_item_lines_90d', 'business_unit_lines_90d'].map(k => [k, null as string | null])),
    model: { id: MODEL.artifact_id, sha256: MODEL.model_sha256, metadata_sha256: MODEL.metadata_sha256, score_convention: '-score_samples' },
    score: 0.48 as number | null,
    indicator: { label: 'Indicador de risco estimado (0–100)', value: 50, scale: '0-100',
      method: 'empirical_midrank_percentile', status: 'available', reason: null,
      interpretation: 'Percentil do score estatístico em relação à população histórica de referência; não representa probabilidade de fraude.',
      reference: { calibration_id: 'procurement_v2_if_validation_2025_percentile_v1', period_start: '2025-01-01',
        period_end_exclusive: '2026-01-01', sample_count: 13386, blind_holdout: false, previously_explored: true,
        source_sha256: SOURCE_SHA256, model_sha256: MODEL.model_sha256 } },
    retrospective: true, origin: 'synthetic', snapshot_at: snapshot.snapshot_at, history_count: 20,
    history_sha256: createHash('sha256').update(JSON.stringify(snapshot.history, ['line_number','occurrence','original',...Object.keys(snapshot.history[0].original)].sort())).digest('hex') };
  return { snapshot, result };
}
