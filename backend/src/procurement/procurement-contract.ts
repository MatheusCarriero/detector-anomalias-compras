export const PROCUREMENT_CONTRACT = 'procurement-integrated/1.0';
export const PROCUREMENT_SOURCE_SHA256 = 'fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21';
export const PROCUREMENT_SOURCE_ROWS = 47128;
export const PROCUREMENT_START = '2023-01-01';
export const PROCUREMENT_END = '2026-06-30';
export type ProcurementCode = 'PROC_INVALID' | 'PROC_NOT_FOUND' | 'PROC_CONFLICT' | 'PROC_SOURCE_UNAVAILABLE'
  | 'PROC_PERMISSION' | 'PROC_INTEGRITY' | 'PROC_BUSY' | 'PROC_STORAGE';
export type ProcurementResult<T> = { ok: true; value: T } | { ok: false; error: { code: ProcurementCode } };
export function validUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.exec(value)?.[0] === value;
}
export function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype
    || Reflect.ownKeys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) throw new Error('PROC_INVALID');
  return value as Record<string, unknown>;
}
function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value
    && !Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
}
export function prepareOperation(input: unknown) {
  const v = object(input, ['contract', 'idempotency_key', 'order_date', 'item', 'supplier_id', 'business_unit', 'quantity', 'unit_price']);
  if (v.contract !== PROCUREMENT_CONTRACT || !validUuid(v.idempotency_key)
    || !text(v.item) || !text(v.business_unit) || typeof v.supplier_id !== 'string' || !/^SUP-[0-9]{3}$/.test(v.supplier_id)
    || typeof v.order_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.order_date)
    || v.order_date < PROCUREMENT_START || v.order_date > PROCUREMENT_END
    || !Number.isFinite(Date.parse(v.order_date)) || new Date(v.order_date).toISOString().slice(0, 10) !== v.order_date
    || typeof v.quantity !== 'number' || !Number.isSafeInteger(v.quantity) || v.quantity < 1 || v.quantity > 1_000_000
    || typeof v.unit_price !== 'string' || !/^(0|[1-9]\d{0,8})(\.\d{1,6})?$/.test(v.unit_price)) throw new Error('PROC_INVALID');
  const [whole, fraction = ''] = v.unit_price.split('.');
  const scale = 10n ** BigInt(fraction.length); const value = BigInt(whole) * scale + BigInt(fraction || '0');
  if (value === 0n) throw new Error('PROC_INVALID');
  const total = value * BigInt(v.quantity);
  const lineTotal = fraction ? `${total / scale}.${(total % scale).toString().padStart(fraction.length, '0')}` : total.toString();
  return { idempotency_key: v.idempotency_key, order_date: v.order_date, item: v.item, supplier_id: v.supplier_id,
    business_unit: v.business_unit, quantity: v.quantity, unit_price: v.unit_price, line_total: lineTotal };
}
export type PreparedOperation = ReturnType<typeof prepareOperation>;
export interface ProcurementOperation extends PreparedOperation { id: string; recorded_at: string }
export interface ProcurementCatalog {
  contract: typeof PROCUREMENT_CONTRACT; source_sha256: string; published: true; origin: 'synthetic';
  monetary_unit: 'unspecified_source_unit'; start_date: string; end_date: string;
  items: { item: string; suppliers: { supplier_id: string; supplier_name: string }[] }[]; business_units: string[];
}
export interface ProcurementCursor { recorded_at: string; id: string }
export interface ImportedRow { line_number: number; occurrence: number; original: Record<string, string> }
export interface ProcurementSnapshot {
  source_sha256: string; source_count: number; published: true; operation: ProcurementOperation;
  history: ImportedRow[]; window: { start: string; end: string }; history_count: number; snapshot_at: string;
}
