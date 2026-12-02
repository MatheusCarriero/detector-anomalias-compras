import { readStoredResponse, readSavedAnalysis, readLatestAnalysis } from './procurement-analysis-storage.js';
import { readDashboard } from './procurement-dashboard.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { PROCUREMENT_CONTRACT, PROCUREMENT_SOURCE_SHA256, prepareOperation, validUuid, object } from './procurement-contract.js';
import type { ProcurementResult, ProcurementOperation, ProcurementCatalog, ProcurementSnapshot, ProcurementCode, ProcurementCursor } from './procurement-contract.js';
import { unifiedRequest, unifiedIdentity, readUnifiedList, readUnifiedDetail } from './procurement-unified-contract.js';
import type { UnifiedRequest, UnifiedList, UnifiedDetail, UnifiedIdentity } from './procurement-unified-contract.js';
import { PROCUREMENT_UNIFIED_CONTRACT } from './procurement-unified-contract.js';

export interface ImportedSnapshot extends Omit<ProcurementSnapshot, 'operation'> {
  contract: 'procurement-imported-snapshot/1.0'; origin: 'imported';
  operation: { id: string; line_number: number; occurrence: number; original: Record<string,string> };
}

function fail(code: ProcurementCode): never { throw new Error(code); }
export function readProcurementOperation(value: unknown): ProcurementOperation {
  try {
    const v = object(value, ['id', 'idempotency_key', 'order_date', 'item', 'supplier_id', 'business_unit', 'quantity', 'unit_price', 'line_total', 'recorded_at']);
    const { id, recorded_at, line_total, ...input } = v;
    const checked = prepareOperation({ contract: PROCUREMENT_CONTRACT, ...input });
    if (!validUuid(id) || typeof recorded_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(recorded_at)
      || new Date(recorded_at).toISOString() !== recorded_at || typeof line_total !== 'string'
      || !/^\d+(\.\d+)?$/.test(line_total) || normalize(line_total) !== normalize(checked.line_total)) fail('PROC_INTEGRITY');
    return { ...checked, id, recorded_at };
  } catch { return fail('PROC_INTEGRITY'); }
}
const receipt = readProcurementOperation;
function normalize(value: string) { return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value; }
function failure(error: unknown): ProcurementResult<never> {
  const e = error as { message?: string; code?: string; meta?: { driverAdapterError?: { cause?: { originalCode?: string } } } };
  const allowed: ProcurementCode[] = ['PROC_INVALID','PROC_NOT_FOUND','PROC_CONFLICT','PROC_SOURCE_UNAVAILABLE','PROC_PERMISSION','PROC_INTEGRITY','PROC_BUSY','PROC_STORAGE'];
  const state = e?.code === 'P2010' ? e.meta?.driverAdapterError?.cause?.originalCode : e?.code;
  const code = allowed.includes(e?.message as ProcurementCode) ? e.message as ProcurementCode
    : state === '42501' ? 'PROC_PERMISSION' : state === '55000' ? 'PROC_SOURCE_UNAVAILABLE' : state === '23505' ? 'PROC_CONFLICT'
    : ['22023','22007','22008'].includes(state ?? '') ? 'PROC_INVALID' : ['23514','23503'].includes(state ?? '') ? 'PROC_INTEGRITY'
    : ['40001','40P01','55P03','57014'].includes(state ?? '') ? 'PROC_BUSY' : 'PROC_STORAGE';
  return { ok: false, error: { code } };
}
export class ProcurementRepository {
  dashboard() {
    return this.query(Prisma.sql`SELECT procurement.v1_dashboard() AS result`, readDashboard, 'read');
  }
  constructor(private readonly prisma: Pick<PrismaService, 'transaction'>) {}
  importedSnapshot(id: unknown): Promise<ProcurementResult<ImportedSnapshot>> {
    let identity: UnifiedIdentity;
    try { identity = unifiedIdentity('imported',id); } catch { return Promise.resolve(failure(new Error('PROC_INVALID'))); }
    return this.query(Prisma.sql`SELECT procurement.v1_imported_snapshot(${identity.id}::text) AS result`, value => {
      if (value === null) fail('PROC_NOT_FOUND');
      const r = object(value,['contract','origin','source_sha256','source_count','published','operation','history','history_count','window','snapshot_at']);
      if (r.contract !== 'procurement-imported-snapshot/1.0' || r.origin !== 'imported'
        || r.source_sha256 !== PROCUREMENT_SOURCE_SHA256 || r.source_count !== 47128 || r.published !== true) fail('PROC_INTEGRITY');
      const op = object(r.operation,['id','line_number','occurrence','original']);
      if (op.id !== identity.id) fail('PROC_INTEGRITY');
      const readLine = (entry: Record<string,unknown>, lineId: string) => {
        readUnifiedDetail({contract:PROCUREMENT_UNIFIED_CONTRACT,source_sha256:r.source_sha256,
          source_origin:'synthetic',monetary_unit:'unspecified_source_unit',origin:'imported',id:lineId,
          line_number:entry.line_number,occurrence:entry.occurrence,original:entry.original},
        unifiedIdentity('imported',lineId),readProcurementOperation);
        if (Number(entry.occurrence) > Number(entry.line_number)) fail('PROC_INTEGRITY');
        const original = entry.original as Record<string,string>;
        // The unified history accepts PostgreSQL numeric representations; the
        // scientific CSV reader intentionally has a narrower original-row contract.
        if (Object.values(original).some(v => [...v].length > 500 || v.includes('\u0000'))
          || !/^[1-9][0-9]*$/.test(original.quantity)
          || [original.unit_price, original.line_total].some(v => v.length > 32
            || !/^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(v))) fail('PROC_INTEGRITY');
        return original;
      };
      const original = readLine(op,identity.id);
      if (original.order_date < '2026-01-01' || original.order_date > '2026-06-30') fail('PROC_INTEGRITY');
      const start = new Date(original.order_date); start.setUTCDate(start.getUTCDate()-90);
      const window = object(r.window,['start','end']);
      if (window.start !== start.toISOString().slice(0,10) || window.end !== original.order_date
        || typeof r.snapshot_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(r.snapshot_at)
        || new Date(r.snapshot_at).toISOString() !== r.snapshot_at || !Array.isArray(r.history)
        || r.history.length !== r.history_count || r.history.length >= 47128) fail('PROC_INTEGRITY');
      let previous = 0; const occurrences = new Map<string,number>();
      for (const raw of r.history) {
        const h = object(raw,['line_number','occurrence','original']);
        if (typeof h.line_number !== 'number' || !Number.isInteger(h.line_number)
          || h.line_number <= previous || h.line_number === op.line_number) fail('PROC_INTEGRITY');
        previous = h.line_number;
        const row = readLine(h,`${PROCUREMENT_SOURCE_SHA256}:${String(h.line_number).padStart(5,'0')}`);
        if (row.order_date < String(window.start) || row.order_date >= original.order_date) fail('PROC_INTEGRITY');
        const key = JSON.stringify([row.po_id,row.order_date]); const occurrence = (occurrences.get(key) ?? 0)+1;
        if (h.occurrence !== occurrence) fail('PROC_INTEGRITY'); occurrences.set(key,occurrence);
      }
      return r as unknown as ImportedSnapshot;
    }, 'read');
  }
  unifiedList(input: unknown): Promise<ProcurementResult<UnifiedList>> {
    let request: UnifiedRequest;
    try { request = unifiedRequest(input); } catch { return Promise.resolve(failure(new Error('PROC_INVALID'))); }
    return this.query(Prisma.sql`SELECT procurement.v1_unified_list(${JSON.stringify(request.filters)}::jsonb,${request.limit}::integer,${request.cursor === null ? null : JSON.stringify(request.cursor)}::jsonb) AS result`,
      result => readUnifiedList(result,request), 'read');
  }
  unifiedGet(origin: unknown, id: unknown): Promise<ProcurementResult<UnifiedDetail>> {
    let identity: UnifiedIdentity;
    try { identity = unifiedIdentity(origin,id); } catch { return Promise.resolve(failure(new Error('PROC_INVALID'))); }
    return this.query(Prisma.sql`SELECT procurement.v1_unified_get(${identity.origin}::text,${identity.id}::text) AS result`, result => {
      if (result === null) fail('PROC_NOT_FOUND');
      return readUnifiedDetail(result,identity,readProcurementOperation);
    }, 'read');
  }
  saveAnalysis(origin: unknown, id: unknown, input: unknown) {
    let response: Record<string,unknown>;
    try { response=readStoredResponse(input,origin,id); }
    catch { return Promise.resolve(failure(new Error('PROC_INTEGRITY'))); }
    return this.query(Prisma.sql`SELECT procurement.v1_analysis_save(${JSON.stringify(response)}::jsonb) AS result`,
      result=>readSavedAnalysis(result,origin,id,response),'write');
  }
  latestAnalysis(origin: unknown,id: unknown) {
    let identity: UnifiedIdentity;
    try { identity=unifiedIdentity(origin,id); }
    catch { return Promise.resolve(failure(new Error('PROC_INVALID'))); }
    return this.query(Prisma.sql`SELECT procurement.v1_analysis_list(${identity.origin}::text,${identity.id}::text,1::integer) AS result`,result=>{
      if(result===null)fail('PROC_NOT_FOUND');
      return readLatestAnalysis(result,identity.origin,identity.id);
    },'read');
  }
  private async query<T>(sql: Prisma.Sql, decode: (value: unknown) => T, access: 'read' | 'write' = 'read'): Promise<ProcurementResult<T>> {
    try {
      const value = await this.prisma.transaction(async tx => {
        const rows: unknown = await tx.$queryRaw(sql);
        if (!Array.isArray(rows) || rows.length !== 1) fail('PROC_INTEGRITY');
        try { const row = object(rows[0], ['result']); return decode(row.result); }
        catch (error) {
          if (error instanceof Error && error.message === 'PROC_NOT_FOUND') throw error;
          return fail('PROC_INTEGRITY');
        }
      }, access);
      return { ok: true, value }; // Only after transaction completion, including COMMIT.
    } catch (error) { return failure(error); }
  }
  catalog(): Promise<ProcurementResult<ProcurementCatalog>> {
    return this.query(Prisma.sql`SELECT procurement.v1_catalog() AS result`, v => {
      const r = object(v, ['contract','source_sha256','published','origin','monetary_unit','start_date','end_date','items','business_units']);
      if (r.contract !== PROCUREMENT_CONTRACT || r.source_sha256 !== PROCUREMENT_SOURCE_SHA256 || r.published !== true
        || r.origin !== 'synthetic' || r.monetary_unit !== 'unspecified_source_unit' || r.start_date !== '2023-01-01' || r.end_date !== '2026-06-30'
        || !Array.isArray(r.items) || r.items.length !== 50 || !Array.isArray(r.business_units) || !r.business_units.length) fail('PROC_INTEGRITY');
      for (const entry of r.items) {
        const item = object(entry, ['item','suppliers']);
        if (typeof item.item !== 'string' || !Array.isArray(item.suppliers) || !item.suppliers.length) fail('PROC_INTEGRITY');
        for (const entry of item.suppliers) {
          const s = object(entry, ['supplier_id','supplier_name']);
          if (typeof s.supplier_id !== 'string' || !/^SUP-\d{3}$/.test(s.supplier_id) || typeof s.supplier_name !== 'string') fail('PROC_INTEGRITY');
        }
      }
      if (!r.business_units.every(v => typeof v === 'string' && v.length > 0)) fail('PROC_INTEGRITY');
      return v as ProcurementCatalog;
    });
  }
  async create(input: unknown) {
    let prepared: ReturnType<typeof prepareOperation>;
    try { prepared = prepareOperation(input); } catch { return failure(new Error('PROC_INVALID')); }
    return this.query(Prisma.sql`SELECT procurement.v1_create(${JSON.stringify(input)}::jsonb) AS result`, value => {
      const r = object(value, ['outcome','operation']);
      if (r.outcome !== 'created' && r.outcome !== 'replay') fail('PROC_INTEGRITY');
      const op = receipt(r.operation);
      if (Object.entries(prepared).some(([key, v]) => op[key as keyof ProcurementOperation] !== v)) fail('PROC_INTEGRITY');
      return { outcome: r.outcome as 'created' | 'replay', operation: op };
    }, 'write');
  }
  get(id: unknown, byKey = false): Promise<ProcurementResult<ProcurementOperation>> {
    if (!validUuid(id)) return Promise.resolve(failure(new Error('PROC_INVALID')));
    return this.query(Prisma.sql`SELECT procurement.v1_get(${id}::uuid,${byKey}::boolean) AS result`, v => {
      if (v === null) fail('PROC_NOT_FOUND'); const op = receipt(v);
      if ((byKey ? op.idempotency_key : op.id) !== id) fail('PROC_INTEGRITY'); return op;
    });
  }
  getByKey(key: unknown) { return this.get(key, true); }
  snapshot(id: unknown): Promise<ProcurementResult<ProcurementSnapshot>> {
    if (!validUuid(id)) return Promise.resolve(failure(new Error('PROC_INVALID')));
    return this.query(Prisma.sql`SELECT procurement.v1_snapshot(${id}::uuid) AS result`, v => {
      if (v === null) fail('PROC_NOT_FOUND');
      const r = object(v, ['source_sha256','source_count','published','operation','history','window','history_count','snapshot_at']);
      const op = receipt(r.operation); const window = object(r.window,['start','end']);
      const start = new Date(op.order_date); start.setUTCDate(start.getUTCDate()-90);
      if (op.id !== id || r.source_sha256 !== PROCUREMENT_SOURCE_SHA256 || r.source_count !== 47128 || r.published !== true
        || !Array.isArray(r.history) || r.history.length !== r.history_count || r.history.length > 47128
        || window.start !== start.toISOString().slice(0,10) || window.end !== op.order_date
        || typeof r.snapshot_at !== 'string' || new Date(r.snapshot_at).toISOString() !== r.snapshot_at || r.snapshot_at < op.recorded_at) fail('PROC_INTEGRITY');
      const seen = new Set<number>();
      for (const entry of r.history) {
        const h = object(entry,['line_number','occurrence','original']);
        if (typeof h.line_number !== 'number' || !Number.isInteger(h.line_number) || h.line_number<1 || h.line_number>47128 || seen.has(h.line_number)
          || typeof h.occurrence !== 'number' || !Number.isInteger(h.occurrence) || h.occurrence<1) fail('PROC_INTEGRITY');
        seen.add(h.line_number);
        const raw = object(h.original,['po_id','order_date','promised_delivery_date','actual_delivery_date','supplier_id','supplier_name',
          'supplier_country','category','item','business_unit','unit_price','quantity','line_total','payment_terms','on_contract','quality_rejected']);
        if (!Object.values(raw).every(x=>typeof x==='string') || String(raw.order_date)<String(window.start) || String(raw.order_date)>=op.order_date) fail('PROC_INTEGRITY');
      }
      return { ...r, operation: op } as unknown as ProcurementSnapshot;
    });
  }
  list(limit = 20, after?: ProcurementCursor) {
    if (!Number.isInteger(limit) || limit<1 || limit>100 || (after && (!validUuid(after.id) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(after.recorded_at)
      || !Number.isFinite(Date.parse(after.recorded_at)) || new Date(after.recorded_at).toISOString() !== after.recorded_at))) {
      return Promise.resolve(failure(new Error('PROC_INVALID')));
    }
    return this.query(Prisma.sql`SELECT procurement.v1_list(${limit}::integer,${after?.recorded_at ?? null}::timestamptz,${after?.id ?? null}::uuid) AS result`, v => {
      const r=object(v,['items','next_cursor']); if (!Array.isArray(r.items) || r.items.length>limit) fail('PROC_INTEGRITY');
      const items=r.items.map(receipt); const cursor=r.next_cursor;
      if (cursor !== null) {
        const c=object(cursor,['recorded_at','id']); const last=items.at(-1);
        if (!last || c.id!==last.id || c.recorded_at!==last.recorded_at || items.length!==limit) fail('PROC_INTEGRITY');
      }
      return { items, next_cursor: cursor as ProcurementCursor | null };
    });
  }
}
