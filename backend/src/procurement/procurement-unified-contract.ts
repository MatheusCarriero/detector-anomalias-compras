import { object, validUuid, PROCUREMENT_SOURCE_SHA256, PROCUREMENT_SOURCE_ROWS, PROCUREMENT_START, PROCUREMENT_END } from './procurement-contract.js';
import type { ProcurementOperation } from './procurement-contract.js';

export const PROCUREMENT_UNIFIED_CONTRACT = 'procurement-unified-history/1.0';
export type UnifiedOrigin = 'imported' | 'registered';
const filterKeys = ['origin','date_from','date_to','item','supplier_id','business_unit','search'] as const;
export interface UnifiedFilters {
  origin: UnifiedOrigin | 'all'; date_from: string | null; date_to: string | null;
  item: string | null; supplier_id: string | null; business_unit: string | null; search: string | null;
}
export interface UnifiedIdentity { origin: UnifiedOrigin; id: string }
export interface UnifiedCursor extends UnifiedIdentity {
  contract: typeof PROCUREMENT_UNIFIED_CONTRACT; source_sha256: string; filters: UnifiedFilters; order_date: string;
}
export interface UnifiedRequest { filters: UnifiedFilters; limit: number; cursor: UnifiedCursor | null }
export interface UnifiedLine extends UnifiedIdentity {
  order_date: string; item: string; supplier_id: string; business_unit: string;
  quantity: number; unit_price: string; line_total: string;
}
interface UnifiedEnvelope {
  contract: typeof PROCUREMENT_UNIFIED_CONTRACT; source_sha256: string;
  source_origin: 'synthetic'; monetary_unit: 'unspecified_source_unit';
}
export interface UnifiedList extends UnifiedEnvelope {
  filters: UnifiedFilters; counts: { total: number; imported: number; registered: number };
  items: UnifiedLine[]; next_cursor: UnifiedCursor | null;
}
export type UnifiedDetail = UnifiedEnvelope & (
  { origin: 'imported'; id: string; line_number: number; occurrence: number; original: Record<string,string> }
  | { origin: 'registered'; id: string; operation: ProcurementOperation }
);
function invalid(): never { throw new Error('PROC_INVALID'); }
function text(v: unknown): v is string {
  return typeof v === 'string' && [...v].length > 0 && [...v].length <= 200
    && v.trim() === v && !/[\u0000-\u001f\u007f-\u009f]/u.test(v);
}
function date(v: unknown, historical = false): v is string {
  return typeof v === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v) && !v.startsWith('0000')
    && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v
    && (!historical || (v >= PROCUREMENT_START && v <= PROCUREMENT_END));
}
export function unifiedIdentity(origin: unknown, id: unknown): UnifiedIdentity {
  if (typeof id !== 'string' || (origin !== 'imported' && origin !== 'registered')) invalid();
  if (origin === 'registered') { if (!validUuid(id)) invalid(); }
  else if (!id.startsWith(`${PROCUREMENT_SOURCE_SHA256}:`) || !/^[0-9]{5}$/.test(id.slice(65))
    || Number(id.slice(65)) < 1 || Number(id.slice(65)) > PROCUREMENT_SOURCE_ROWS) invalid();
  return { origin, id };
}
function filters(value: unknown): UnifiedFilters {
  const v = object(value, filterKeys);
  if (typeof v.origin !== 'string' || !['all','imported','registered'].includes(v.origin)) invalid();
  for (const k of filterKeys.slice(1)) if (v[k] !== null && !text(v[k])) invalid();
  if ((v.date_from !== null && !date(v.date_from)) || (v.date_to !== null && !date(v.date_to))
    || (typeof v.date_from === 'string' && typeof v.date_to === 'string' && v.date_from > v.date_to)
    || (v.supplier_id !== null && !/^SUP-[0-9]{3}$/.test(String(v.supplier_id)))) invalid();
  return Object.fromEntries(filterKeys.map(k => [k,v[k]])) as unknown as UnifiedFilters;
}
function sameFilters(a: UnifiedFilters, b: UnifiedFilters) { return filterKeys.every(k => a[k] === b[k]); }
function cursor(value: unknown, expected: UnifiedFilters): UnifiedCursor {
  const v = object(value,['contract','source_sha256','filters','order_date','origin','id']);
  const f = filters(v.filters); const identity = unifiedIdentity(v.origin,v.id);
  if (v.contract !== PROCUREMENT_UNIFIED_CONTRACT || v.source_sha256 !== PROCUREMENT_SOURCE_SHA256
    || !date(v.order_date,true) || !sameFilters(f,expected)
    || (f.origin !== 'all' && identity.origin !== f.origin)
    || (f.date_from !== null && v.order_date < f.date_from) || (f.date_to !== null && v.order_date > f.date_to)) invalid();
  return { contract: PROCUREMENT_UNIFIED_CONTRACT, source_sha256: PROCUREMENT_SOURCE_SHA256,
    filters: f, order_date: v.order_date, ...identity };
}
export function unifiedRequest(value: unknown): UnifiedRequest {
  const v = object(value,['filters','limit','cursor']); const f = filters(v.filters);
  if (typeof v.limit !== 'number' || !Number.isInteger(v.limit) || v.limit < 1 || v.limit > 100) invalid();
  return { filters:f, limit:v.limit, cursor:v.cursor === null ? null : cursor(v.cursor,f) };
}
// HTTP cursor is the SQL JSON object, URL-encoded as one query parameter.
export function parseUnifiedQuery(query: string): UnifiedRequest {
  if (Buffer.byteLength(query,'utf8') > 32768 || /%(?![0-9a-f]{2})/i.test(query)) invalid();
  try { decodeURIComponent(query); } catch { invalid(); }
  const params = new URLSearchParams(query); const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length || keys.some(k => ![...filterKeys,'limit','cursor'].includes(k))) invalid();
  const f = Object.fromEntries(filterKeys.map(k => [k,params.get(k) ?? (k === 'origin' ? 'all' : null)]));
  const limit = params.get('limit') ?? '20'; if (!/^(?:[1-9][0-9]?|100)$/.test(limit)) invalid();
  const raw = params.get('cursor'); let c: unknown = null;
  if (raw !== null) {
    if (Buffer.byteLength(raw,'utf8') > 8192) invalid();
    try { c = JSON.parse(raw) as unknown; } catch { invalid(); }
    if (c === null) invalid();
  }
  return unifiedRequest({filters:f,limit:Number(limit),cursor:c});
}
function envelope(v: Record<string,unknown>) {
  if (v.contract !== PROCUREMENT_UNIFIED_CONTRACT || v.source_sha256 !== PROCUREMENT_SOURCE_SHA256
    || v.source_origin !== 'synthetic' || v.monetary_unit !== 'unspecified_source_unit') invalid();
}
// PostgreSQL unconstrained numeric scale, not the registered-operation six-place limit.
function decimal(v: unknown): { units: bigint; scale: bigint } {
  if (typeof v !== 'string' || v.length > 16406 || !/^[0-9]+(?:\.[0-9]+)?$/.test(v)) invalid();
  const [whole,fraction = ''] = v.split('.');
  if (whole.length > 21 || fraction.length > 16383) invalid();
  const units = BigInt(whole + fraction); if (units <= 0n) invalid();
  return { units, scale:10n ** BigInt(fraction.length) };
}
function money(price: unknown, total: unknown, quantity: number) {
  const p = decimal(price), t = decimal(total);
  if (p.units >= 1000000000000000n * p.scale || p.units * BigInt(quantity) * t.scale !== t.units * p.scale) invalid();
}
function line(value: unknown): UnifiedLine {
  const v = object(value,['origin','id','order_date','item','supplier_id','business_unit','quantity','unit_price','line_total']);
  unifiedIdentity(v.origin,v.id);
  if (!date(v.order_date,true) || !text(v.item) || !text(v.business_unit) || typeof v.supplier_id !== 'string'
    || !/^SUP-[0-9]{3}$/.test(v.supplier_id) || typeof v.quantity !== 'number'
    || !Number.isSafeInteger(v.quantity) || v.quantity < 1 || v.quantity > 1000000) invalid();
  if (v.origin === 'registered' && (typeof v.unit_price !== 'string' || !/^(0|[1-9][0-9]{0,8})(\.[0-9]{1,6})?$/.test(v.unit_price))) invalid();
  money(v.unit_price,v.line_total,v.quantity);
  return v as unknown as UnifiedLine;
}
function compare(a: Pick<UnifiedLine,'order_date'|'origin'|'id'>, b: Pick<UnifiedLine,'order_date'|'origin'|'id'>) {
  for (const k of ['order_date','origin','id'] as const) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  return 0;
}
export function readUnifiedList(value: unknown, request: UnifiedRequest): UnifiedList {
  const r = object(value,['contract','source_sha256','source_origin','monetary_unit','filters','counts','items','next_cursor']);
  envelope(r); const f = filters(r.filters); if (!sameFilters(f,request.filters)) invalid();
  const counts = object(r.counts,['total','imported','registered']);
  for (const v of Object.values(counts)) if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) invalid();
  const c = counts as UnifiedList['counts'];
  if (c.total !== c.imported + c.registered || c.imported > PROCUREMENT_SOURCE_ROWS
    || (f.origin === 'imported' && c.registered !== 0) || (f.origin === 'registered' && c.imported !== 0)
    || !Array.isArray(r.items) || r.items.length > request.limit || r.items.length > c.total) invalid();
  const items = r.items.map(line); const seen = new Set<string>(); let previous = request.cursor;
  for (const item of items) {
    if (seen.has(`${item.origin}:${item.id}`) || (previous && compare(item,previous) >= 0)) invalid();
    seen.add(`${item.origin}:${item.id}`); previous = { ...item, contract:PROCUREMENT_UNIFIED_CONTRACT,source_sha256:PROCUREMENT_SOURCE_SHA256,filters:f };
    if ((f.origin !== 'all' && item.origin !== f.origin) || (f.date_from !== null && item.order_date < f.date_from)
      || (f.date_to !== null && item.order_date > f.date_to)) invalid();
    for (const k of ['item','supplier_id','business_unit'] as const) if (f[k] !== null && item[k] !== f[k]) invalid();
    // PostgreSQL owns locale-dependent lower()/literal search semantics.
  }
  for (const origin of ['imported','registered'] as const) if (items.filter(i => i.origin === origin).length > c[origin]) invalid();
  // Validate the complete published historical population.
  const coversHistoricalPeriod =
    (f.date_from === null || f.date_from <= PROCUREMENT_START)
    && (f.date_to === null || f.date_to >= PROCUREMENT_END);

  if (f.origin !== 'registered' && coversHistoricalPeriod
    && f.item === null && f.supplier_id === null
    && f.business_unit === null && f.search === null
    && c.imported !== PROCUREMENT_SOURCE_ROWS) invalid();

  // Filtered totals include the incoming cursor boundary.
  const boundaryCount = request.cursor === null ? 0 : 1;

  if (c.total < items.length + boundaryCount) invalid();

  for (const origin of ['imported','registered'] as const) {
    const pageCount = items.filter(i => i.origin === origin).length;
    const boundary = request.cursor?.origin === origin ? 1 : 0;
    if (pageCount + boundary > c[origin]) invalid();
  }

  const next = r.next_cursor === null ? null : cursor(r.next_cursor,f);

  if (next && c.total <= items.length + boundaryCount) invalid();
  if (next && (items.length !== request.limit || compare(next,items[items.length-1]) !== 0 || c.total <= items.length)) invalid();
  if (!request.cursor && (items.length !== Math.min(request.limit,c.total) || (next !== null) !== (c.total > request.limit))) invalid();
  return { ...r, filters:f, counts:c, items, next_cursor:next } as UnifiedList;
}
export function readUnifiedDetail(value: unknown, identity: UnifiedIdentity, receipt: (v: unknown) => ProcurementOperation): UnifiedDetail {
  const common = ['contract','source_sha256','source_origin','monetary_unit','origin','id'];
  const r = object(value,[...common,...(identity.origin === 'imported' ? ['line_number','occurrence','original'] : ['operation'])]);
  envelope(r); unifiedIdentity(r.origin,r.id);
  if (r.origin !== identity.origin || r.id !== identity.id) invalid();
  if (identity.origin === 'registered') {
    receipt(r.operation); if ((r.operation as ProcurementOperation).id !== identity.id) invalid();
  } else {
    if (r.line_number !== Number(identity.id.slice(65)) || typeof r.occurrence !== 'number'
      || !Number.isSafeInteger(r.occurrence) || r.occurrence < 1 || r.occurrence > PROCUREMENT_SOURCE_ROWS) invalid();
    const o = object(r.original,['po_id','order_date','promised_delivery_date','actual_delivery_date','supplier_id','supplier_name',
      'supplier_country','category','item','business_unit','unit_price','quantity','line_total','payment_terms','on_contract','quality_rejected']);
    if (!Object.values(o).every(v => typeof v === 'string') || !text(o.po_id)) invalid();
    const q = decimal(o.quantity); if (q.units % q.scale !== 0n || q.units / q.scale > 1000000n) invalid();
    line({origin:r.origin,id:r.id,order_date:o.order_date,item:o.item,supplier_id:o.supplier_id,business_unit:o.business_unit,
      quantity:Number(q.units/q.scale),unit_price:o.unit_price,line_total:o.line_total});
  }
  return r as unknown as UnifiedDetail;
}
