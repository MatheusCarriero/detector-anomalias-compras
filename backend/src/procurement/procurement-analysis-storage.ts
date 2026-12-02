import { isDeepStrictEqual } from 'node:util';
import { object, validUuid, PROCUREMENT_SOURCE_SHA256 } from './procurement-contract.js';
import { unifiedIdentity } from './procurement-unified-contract.js';
import { readImportedAnalysis, readRegisteredAnalysis } from './procurement-python.js';

export const ANALYSIS_STORAGE_CONTRACT = 'procurement-analysis-results/1.0';
function invalid(): never { throw Error('PROC_INTEGRITY'); }
function instant(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)
    && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
}
export function readStoredResponse(input: unknown, origin: unknown, id: unknown) {
  const identity = unifiedIdentity(origin,id);
  const r = identity.origin === 'imported' ? readImportedAnalysis(input,identity.id) : readRegisteredAnalysis(input,identity.id);
  const w = object(r.window,['start','end','end_exclusive']);
  const end = w.end;
  if (!instant(r.snapshot_at) || typeof r.history_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(r.history_sha256)
    || !Number.isSafeInteger(r.history_count) || Number(r.history_count)<0 || Number(r.history_count)>47128
    || typeof end !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end<'2023-01-01' || end>'2026-06-30'
    || !Number.isFinite(Date.parse(end)) || new Date(end).toISOString().slice(0,10)!==end) invalid();
  const start=new Date(end); start.setUTCDate(start.getUTCDate()-90);
  if(w.start!==start.toISOString().slice(0,10)) invalid();
  const support=object(r.support,['window','item','supplier','supplier_item','business_unit']);
  if(Number(support.supplier_item)>Number(support.item) || Number(support.supplier_item)>Number(support.supplier)) invalid();
  const indicator=object(r.indicator,['label','value','scale','method','status','reason','interpretation','reference']);
  if(indicator.status==='available' && (indicator.reference as Record<string,unknown>).sample_count!==13386) invalid();
  return r;
}
function readItem(input: unknown, origin: unknown, id: unknown) {
  const item=object(input,['analysis_id','recorded_at','response']);
  const response=readStoredResponse(item.response,origin,id);
  if(!validUuid(item.analysis_id)||!instant(item.recorded_at)||item.recorded_at<String(response.snapshot_at)) invalid();
  return {analysis_id:item.analysis_id,recorded_at:item.recorded_at,response};
}
export function readSavedAnalysis(input: unknown, origin: unknown, id: unknown, expected: unknown) {
  const r=object(input,['contract','origin','operation_id','source_sha256','analysis_id','recorded_at','response']);
  if(r.contract!==ANALYSIS_STORAGE_CONTRACT || r.origin!==origin || r.operation_id!==id || r.source_sha256!==PROCUREMENT_SOURCE_SHA256) invalid();
  const item=readItem({analysis_id:r.analysis_id,recorded_at:r.recorded_at,response:r.response},origin,id);
  if(!isDeepStrictEqual(item.response,expected)) invalid();
  return item.response;
}
export function readLatestAnalysis(input: unknown, origin: unknown, id: unknown) {
  const r=object(input,['contract','origin','operation_id','source_sha256','items']);
  if(r.contract!==ANALYSIS_STORAGE_CONTRACT||r.origin!==origin||r.operation_id!==id||r.source_sha256!==PROCUREMENT_SOURCE_SHA256
    ||!Array.isArray(r.items)||r.items.length>1) invalid();
  return {...r,items:r.items.map(item=>readItem(item,origin,id))};
}
