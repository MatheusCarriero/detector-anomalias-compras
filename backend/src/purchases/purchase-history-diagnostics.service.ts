import { isDeepStrictEqual } from 'node:util';
import type { PurchaseCursor, PurchaseRecord, PurchaseRepository, RepositoryResult } from './purchase-repository.js';
import type { ComparabilityRevision, PurchaseComparabilityRepository } from './purchase-comparability.repository.js';
import { adaptPersistedPurchase } from './statistics/persisted-purchase-adapter.js';
import { COMPARABILITY_FIELDS, compareManualComparability } from './statistics/manual-comparability.js';

export const HISTORY_DIAGNOSTICS_CONTRACT = 'p4-history-diagnostics/1.0';
const PAGE_SIZE = 20;
const MAX_PAGES = 5;
type ErrorCode = Extract<RepositoryResult<never>, { ok: false }>['error']['code'];
class Failure extends Error { constructor(readonly code: ErrorCode) { super(code); } }
function ensure(condition: unknown): asserts condition {
  if (!condition) throw new Failure('P4_STORAGE_INTEGRITY');
}
function readValue<T>(result: { ok: true; value: T } | { ok: false; error: { code: ErrorCode | 'P4_COMPARABILITY_INVALID' | 'P4_COMPARABILITY_CONFLICT' } }): T {
  if (result.ok) return result.value;
  const code = result.error.code;
  // A malformed/conflicting stored revision is a technical integrity error,
  // never a methodological reason to omit an inconvenient historical record.
  throw new Failure(code === 'P4_COMPARABILITY_INVALID' || code === 'P4_COMPARABILITY_CONFLICT' ? 'P4_STORAGE_INTEGRITY' : code);
}
function windowFor(date: string) {
  const start = new Date(`${date}T00:00:00.000Z`);
  start.setUTCDate(start.getUTCDate() - 90);
  // Old immutable receipts remain readable, including years 0001 and 0006.
  return { start_inclusive: start.getUTCFullYear() >= 1 ? start.toISOString().slice(0, 10) : null,
    end_exclusive: date, days: 90 as const };
}
function commercialDay(instant: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(instant));
  return ['year', 'month', 'day'].map(name => parts.find(p => p.type === name)!.value.padStart(name === 'year' ? 4 : 2, '0')).join('-');
}
function describe(receipt: PurchaseRecord, revision: ComparabilityRevision | null, cutoff: string) {
  const adapted = adaptPersistedPurchase(receipt);
  const metadata = revision?.validation;
  if (metadata) {
    ensure(isDeepStrictEqual(metadata.content.purchase, { id: receipt.id, version_id: receipt.version_id, content_sha256: receipt.content_sha256 }));
    ensure(metadata.purchase_evidence.recorded_at === receipt.recorded_at
      && metadata.purchase_evidence.product_id === receipt.purchase.product.id
      && metadata.purchase_evidence.quantity === receipt.purchase.quantity);
    // The existing persistence contract supports declarations only. A future
    // verifier needs its own trusted boundary; do not accept an injected status.
    ensure(metadata.status !== 'verified_metadata' && Object.values(metadata.provenance).every(p => p.status === 'declared'));
  }
  return {
    evidence: adapted.evidence, recorded: adapted.recorded,
    commercial_provenance: 'not_verified' as const,
    temporal: { commercial_date: receipt.purchase.purchase_date, recorded_at: receipt.recorded_at,
      registered_after_commercial_day: commercialDay(receipt.recorded_at) > receipt.purchase.purchase_date,
      registered_before_cutoff: receipt.recorded_at < cutoff,
      available_at: null, availability: 'not_proven' as const },
    metadata: {
      status: metadata?.status ?? 'absent' as const,
      revision: metadata && revision ? { id: metadata.content.id, revision: metadata.content.revision,
        content_sha256: metadata.content_sha256, recorded_at: revision.recorded_at,
        source_reference_id: revision.source_reference_id } : null,
      // Current revision is not an as-of lookup. No earlier revision is inferred.
      selection: !revision ? 'absent' as const : revision.recorded_at >= cutoff ? 'current_revision_after_cutoff' as const : 'current_revision_observed' as const,
      missing_fields: metadata ? metadata.diagnostics.filter(d => d.category === 'missing').map(d => d.field) : [...COMPARABILITY_FIELDS],
      unverified_fields: metadata ? metadata.diagnostics.filter(d => d.category === 'unverified').map(d => d.field) : [],
    },
  };
}
function describeReference(receipt: PurchaseRecord, revision: ComparabilityRevision | null,
  targetRevision: ComparabilityRevision | null, cutoff: string) {
  const observation = describe(receipt, revision, cutoff);
  const comparison = revision && targetRevision ? compareManualComparability(targetRevision.validation, revision.validation)
    : { status: 'missing_metadata' as const, differences: [] as string[] };
  const definitionDifferences: string[] = [];
  if (revision && targetRevision) {
    for (const field of ['specification', 'packaging', 'price_basis', 'delivery', 'quantity_pricing'] as const) {
      const a = targetRevision.definitions[field]; const b = revision.definitions[field];
      if (a !== undefined && b !== undefined && a !== b) definitionDifferences.push(field);
    }
  }
  const reasons = ['availability_not_proven'];
  if (!observation.temporal.registered_before_cutoff) reasons.push('recorded_at_or_after_cutoff');
  if (revision && revision.recorded_at >= cutoff) reasons.push('metadata_at_or_after_cutoff');
  if (observation.metadata.missing_fields.length) reasons.push('missing_metadata');
  if (observation.metadata.unverified_fields.length) reasons.push('unverified_metadata');
  if (comparison.status === 'different_metadata') reasons.push('incompatible_metadata');
  if (definitionDifferences.length) reasons.push('incompatible_definitions');
  return { ...observation, comparison, definition_differences: definitionDifferences, exclusion_reasons: reasons };
}
export interface PurchaseHistoryDiagnostics {
  contract: typeof HISTORY_DIAGNOSTICS_CONTRACT;
  status: 'unavailable';
  started_at: string;
  target: ReturnType<typeof describe>;
  window: ReturnType<typeof windowFor>;
  coverage: {
    complete: false; consistency: 'separate_read_committed_transactions';
    counts_scope: 'observed_receipts_only'; pagination: 'exhausted' | 'limit_reached';
    pages_read: number; page_size: number; page_limit: number; scanned_receipts: number;
    observed_candidates: number; verified_eligible_references: 0; minimum_references: 20;
  };
  excluded_receipts: { self: number; same_or_future_commercial_date: number; before_window: number;
    different_product: number; window_not_representable: number };
  references: ReturnType<typeof describeReference>[];
  reasons: string[];
}

/** Diagnostic only. Existing authorized read interfaces, no SQL/new pool/writes
 * or statistical executor. Limits bound work, NOT evidence of historical coverage.
 * Independent ReadCommitted reads cannot certify a snapshot, commit visibility,
 * commercial truth, complete history or knowledge at the purchase's civil date.
 */
export class PurchaseHistoryDiagnosticsService {
  constructor(private readonly purchases: Pick<PurchaseRepository, 'get' | 'list'>,
    private readonly comparability: Pick<PurchaseComparabilityRepository, 'get'>,
    private readonly clock: () => Date = () => new Date()) {}

  async diagnose(id: unknown): Promise<RepositoryResult<PurchaseHistoryDiagnostics>> {
    try {
      const now = this.clock();
      ensure(now instanceof Date && Number.isFinite(now.getTime()) && now.getUTCFullYear() >= 1 && now.getUTCFullYear() <= 9999);
      const cutoff = now.toISOString();
      const purchase = readValue(await this.purchases.get(id));
      ensure(purchase.id === id);
      const targetRevision = readValue(await this.comparability.get(purchase.id));
      const target = describe(purchase, targetRevision, cutoff);
      const window = windowFor(purchase.purchase.purchase_date);
      const excluded = { self: 0, same_or_future_commercial_date: 0, before_window: 0, different_product: 0, window_not_representable: 0 };
      const references: PurchaseHistoryDiagnostics['references'] = [];
      const seen = new Set<string>();
      let after: PurchaseCursor | undefined;
      let exhausted = false; let pages = 0;
      for (; pages < MAX_PAGES && !exhausted;) {
        const page = readValue(await this.purchases.list(after ? { limit: PAGE_SIZE, after } : { limit: PAGE_SIZE }));
        ensure(page.items.length <= PAGE_SIZE);
        let previous = after;
        for (const row of page.items) {
          ensure(!seen.has(row.id));
          ensure(!previous || row.recorded_at < previous.recorded_at || (row.recorded_at === previous.recorded_at && row.id < previous.id));
          seen.add(row.id); previous = row;
          if (row.id === purchase.id) {
            ensure(isDeepStrictEqual(row, purchase)); excluded.self++; continue;
          }
          const date = row.purchase.purchase_date;
          if (date >= window.end_exclusive) { excluded.same_or_future_commercial_date++; continue; }
          if (window.start_inclusive === null) { excluded.window_not_representable++; continue; }
          if (date < window.start_inclusive) { excluded.before_window++; continue; }
          // This is only candidate filtering, never proof of comparability.
          if (row.purchase.product.id !== purchase.purchase.product.id) { excluded.different_product++; continue; }
          const revision = readValue(await this.comparability.get(row.id));
          references.push(describeReference(row, revision, targetRevision, cutoff));
        }
        pages++;
        if (page.next_cursor === null) exhausted = true;
        else {
          const last = page.items.at(-1);
          ensure(page.items.length === PAGE_SIZE && last && page.next_cursor.id === last.id && page.next_cursor.recorded_at === last.recorded_at);
          after = { ...page.next_cursor };
        }
      }
      const reasons = ['commercial_verification_not_established', 'temporal_availability_not_established',
        'historical_coverage_not_established', 'snapshot_not_guaranteed', 'manual_origin_not_supported_by_experimental_calculator'];
      if (!exhausted) reasons.push('pagination_limit_reached');
      if (references.length < 20) reasons.push('observed_candidates_below_minimum');
      if (!target.temporal.registered_before_cutoff) reasons.push('target_recorded_at_or_after_cutoff');
      if (target.metadata.selection === 'current_revision_after_cutoff') reasons.push('target_metadata_at_or_after_cutoff');
      if (window.start_inclusive === null) reasons.push('window_not_representable');
      return { ok: true, value: {
        contract: HISTORY_DIAGNOSTICS_CONTRACT, status: 'unavailable', started_at: cutoff, target, window,
        coverage: { complete: false, consistency: 'separate_read_committed_transactions', counts_scope: 'observed_receipts_only',
          pagination: exhausted ? 'exhausted' : 'limit_reached', pages_read: pages, page_size: PAGE_SIZE, page_limit: MAX_PAGES,
          scanned_receipts: seen.size, observed_candidates: references.length, verified_eligible_references: 0, minimum_references: 20 },
        excluded_receipts: excluded, references, reasons,
      } };
    } catch (error) {
      // Discard driver messages/stacks and do not publish a successful partial report.
      return { ok: false, error: { code: error instanceof Failure ? error.code : 'P4_STORAGE_FAILURE' } };
    }
  }
}
