import { preparePurchase } from './purchase-contract.js';
import type { PurchaseRecord, PurchaseRepository } from './purchase-repository.js';
import type { ComparabilityRevision, PurchaseComparabilityRepository } from './purchase-comparability.repository.js';
import { COMPARABILITY_FIELDS, validateManualComparability } from './statistics/manual-comparability.js';
import type { ManualComparabilityRequest } from './statistics/manual-comparability.js';
import { PurchaseHistoryDiagnosticsService } from './purchase-history-diagnostics.service.js';

vi.mock('./statistics/price-analysis.js', () => { throw new Error('Statistical execution forbidden'); });
vi.mock('pg', () => { throw new Error('Database forbidden'); });
vi.mock('@prisma/adapter-pg', () => { throw new Error('Database forbidden'); });
vi.mock('node:net', () => { throw new Error('Network forbidden'); });
vi.mock('node:child_process', () => { throw new Error('Models forbidden'); });

const NOW = '2026-11-28T15:00:00.000Z';
function receipt(n = 1, date = '2026-11-20', recorded = '2026-11-21T15:00:00.000Z', product = 'prod-cimento') {
  const id = `${String(n).padStart(8, '0')}-7777-4777-8777-777777777777`;
  const checked = preparePurchase({ contract: 'p4-purchase/1.0', origin: 'manual', idempotency_key: id,
    purchase: { supplier_id: 'sup-obra', product_id: product, department_id: 'dep-obras', quantity: 3,
      unit_price: '50.00', currency: 'BRL', purchase_date: date, payment_days: 30 } }, new Date(recorded));
  if (!checked.ok) throw new Error('Invalid fixture');
  return { id, version_id: id, revision_no: 1, recorded_at: recorded, source_reference_id: id,
    source: checked.value.source, content_sha256: checked.value.content_sha256,
    purchase: checked.value.original_content.purchase, analysis: checked.value.analysis } satisfies PurchaseRecord;
}
function metadata(p: PurchaseRecord, attributes?: ManualComparabilityRequest['attributes'], recorded = '2026-11-25T15:00:00.000Z'): ComparabilityRevision {
  const declared = <T>(value: T) => ({ value, provenance: { kind: 'declared' as const, actor_id: 'synthetic-fixture', declared_at: recorded } });
  const input: ManualComparabilityRequest = { contract: 'p4-manual-comparability/1.0', id: p.id, revision: 1,
    supersedes: null, purchase: { id: p.id, version_id: p.version_id, content_sha256: p.content_sha256 },
    attributes: attributes ?? {
      specification: declared({ id: 'fixture-spec', version: '1', product_id: p.purchase.product.id, sha256: 'a'.repeat(64) }),
      unit: declared(p.purchase.product.unit), currency: declared('BRL'), payment_days: declared(p.purchase.payment_days),
      packaging: declared({ id: 'fixture-package', version: '1', quantity_per_package: '50', content_unit: 'kg' }),
      price_basis: declared({ id: 'fixture-basis', version: '1', discounts: 'deducted', taxes: 'included',
        tax_credits: 'none', freight: 'excluded', other_charges: 'not_applicable' }),
      delivery: declared({ condition_id: 'fixture-delivery', condition_version: '1', location_id: 'fixture-site' }),
      quantity_pricing: declared({ regime: 'same_quantity_only' }),
    } };
  const checked = validateManualComparability(input, { purchase: p, now: new Date(recorded) });
  if (!checked.ok) throw new Error('Invalid metadata fixture');
  return { validation: checked.value, recorded_at: recorded, source_reference_id: p.id, actor_user_id: p.id, definitions: {} };
}
function setup(target = receipt(), history: PurchaseRecord[] = []) {
  const purchases = { get: vi.fn<PurchaseRepository['get']>().mockResolvedValue({ ok: true, value: target }),
    list: vi.fn<PurchaseRepository['list']>().mockResolvedValue({ ok: true, value: { items: history, next_cursor: null } }),
    create: vi.fn(() => { throw new Error('Writes forbidden'); }) };
  const revisions = new Map<string, ComparabilityRevision>();
  const comparability = { get: vi.fn<PurchaseComparabilityRepository['get']>().mockImplementation(async id =>
    ({ ok: true, value: revisions.get(String(id)) ?? null })), save: vi.fn(() => { throw new Error('Writes forbidden'); }) };
  const service = new PurchaseHistoryDiagnosticsService(purchases, comparability, () => new Date(NOW));
  return { target, purchases, comparability, revisions, service };
}
async function value(f: ReturnType<typeof setup>) {
  const result = await f.service.diagnose(f.target.id);
  if (!result.ok) throw new Error(result.error.code);
  expect(f.purchases.create).not.toHaveBeenCalled(); expect(f.comparability.save).not.toHaveBeenCalled();
  return result.value;
}

it('reports missing metadata and empty observed history without claiming complete coverage or calculations', async () => {
  const f = setup(); const result = await value(f);
  expect(result).toMatchObject({ contract: 'p4-history-diagnostics/1.0', status: 'unavailable',
    coverage: { complete: false, pagination: 'exhausted', scanned_receipts: 0, observed_candidates: 0,
      consistency: 'separate_read_committed_transactions', minimum_references: 20, verified_eligible_references: 0 } });
  expect(result.target.metadata.missing_fields).toEqual(COMPARABILITY_FIELDS);
  expect(result.target.metadata.status).toBe('absent');
  expect(result.target.evidence).toMatchObject({ id: f.target.id, content_sha256: f.target.content_sha256,
    origin: 'manual', catalog_origin: 'synthetic' });
  expect(result.target.temporal).toMatchObject({ commercial_date: '2026-11-20', recorded_at: f.target.recorded_at,
    available_at: null, availability: 'not_proven' });
  expect(result.reasons).toContain('observed_candidates_below_minimum');
  expect(result).not.toHaveProperty('median'); expect(result).not.toHaveProperty('score');
  expect(result).not.toHaveProperty('percent_difference');
});

it.each([0, 19, 20])('keeps %i observed candidates unavailable even with complete declarations', async count => {
  const rows = Array.from({ length: count }, (_, i) => receipt(i + 2, '2026-11-01')).reverse();
  const f = setup(receipt(), rows);
  for (const r of [f.target, ...rows]) f.revisions.set(r.id, metadata(r));
  const result = await value(f);
  expect(result.coverage.observed_candidates).toBe(count);
  expect(result.coverage.verified_eligible_references).toBe(0);
  expect(result.coverage.complete).toBe(false);
  expect(result.target.metadata.unverified_fields).toEqual(COMPARABILITY_FIELDS);
  expect(result.target.metadata.missing_fields).toEqual([]);
  expect(result.references.every(r => r.comparison.status === 'unverified' && r.exclusion_reasons.includes('unverified_metadata'))).toBe(true);
  expect(result.reasons.includes('observed_candidates_below_minimum')).toBe(count < 20);
});

it('uses the inclusive 90-day boundary, excludes self/same day/future/outside/product without interpreting names', async () => {
  const rows = [receipt(), receipt(2, '2026-08-22'), receipt(3, '2026-08-21'), receipt(4, '2026-11-20'),
    receipt(5, '2026-11-21'), receipt(6, '2026-11-01', undefined, 'prod-tubo')].reverse();
  const result = await value(setup(receipt(), rows));
  expect(result.window).toEqual({ start_inclusive: '2026-08-22', end_exclusive: '2026-11-20', days: 90 });
  expect(result.references.map(r => r.evidence.id)).toEqual([rows[4].id]);
  expect(result.excluded_receipts).toEqual({ self: 1, same_or_future_commercial_date: 2, before_window: 1, different_product: 1, window_not_representable: 0 });
});

it('distinguishes late registration and metadata after cutoff from commercial dates and proven availability', async () => {
  const r = receipt(2, '2026-10-01', '2026-11-28T16:00:00.000Z');
  const f = setup(receipt(), [r]);
  f.revisions.set(r.id, metadata(r, undefined, '2026-11-28T17:00:00.000Z'));
  const result = await value(f);
  expect(result.references[0].temporal).toMatchObject({ commercial_date: '2026-10-01', registered_after_commercial_day: true,
    registered_before_cutoff: false, available_at: null });
  expect(result.references[0].metadata.selection).toBe('current_revision_after_cutoff');
  expect(result.references[0].exclusion_reasons).toEqual(expect.arrayContaining(['recorded_at_or_after_cutoff', 'metadata_at_or_after_cutoff', 'availability_not_proven']));
});

it('reports a target registered after the cutoff without backdating the analysis', async () => {
  const result = await value(setup(receipt(1, '2026-11-20', '2026-11-28T16:00:00.000Z')));
  expect(result.reasons).toContain('target_recorded_at_or_after_cutoff');
});

it('identifies differences using the existing comparability contract, never names or fabricated verification', async () => {
  const r = receipt(2, '2026-11-01'); const f = setup(receipt(), [r]);
  f.revisions.set(f.target.id, metadata(f.target));
  const attrs = structuredClone(metadata(r).validation.content.attributes);
  attrs.specification!.value.version = '2'; attrs.packaging!.value.quantity_per_package = '25';
  f.revisions.set(r.id, metadata(r, attrs));
  const result = await value(f);
  expect(result.references[0].comparison).toEqual({ status: 'different_metadata', differences: ['specification', 'packaging'] });
  expect(result.references[0].exclusion_reasons).toContain('incompatible_metadata');
});

it('does not equate differently preserved definitions merely because their IDs match', async () => {
  const r = receipt(2, '2026-11-01'); const f = setup(receipt(), [r]);
  const a = metadata(f.target); const b = metadata(r);
  a.definitions.delivery = 'Declared delivery A'; b.definitions.delivery = 'Declared delivery B';
  f.revisions.set(f.target.id, a); f.revisions.set(r.id, b);
  const ref = (await value(f)).references[0];
  expect(ref.definition_differences).toEqual(['delivery']);
  expect(ref.exclusion_reasons).toContain('incompatible_definitions');
});

it('continues across pages ordered by registration even after an old commercial date', async () => {
  const old = Array.from({ length: 20 }, (_, i) => receipt(100 - i, '2025-01-01'));
  const r = receipt(2, '2026-11-01'); const f = setup(); const last = old.at(-1)!;
  const after = { id: last.id, recorded_at: last.recorded_at };
  f.purchases.list.mockResolvedValueOnce({ ok: true, value: { items: old, next_cursor: after } })
    .mockResolvedValueOnce({ ok: true, value: { items: [r], next_cursor: null } });
  const result = await value(f);
  expect(f.purchases.list).toHaveBeenNthCalledWith(2, { limit: 20, after });
  expect(result.coverage).toMatchObject({ scanned_receipts: 21, observed_candidates: 1, pages_read: 2, pagination: 'exhausted', complete: false });
});

it('caps pagination and labels every count as observed without claiming a globally insufficient history', async () => {
  const f = setup();
  for (let page = 0; page < 5; page++) {
    const items = Array.from({ length: 20 }, (_, i) => receipt(200 - page * 20 - i, '2025-01-01'));
    const last = items.at(-1)!;
    f.purchases.list.mockResolvedValueOnce({ ok: true, value: { items, next_cursor: { recorded_at: last.recorded_at, id: last.id } } });
  }
  const result = await value(f);
  expect(f.purchases.list).toHaveBeenCalledTimes(5);
  expect(result.coverage).toMatchObject({ pagination: 'limit_reached', complete: false, counts_scope: 'observed_receipts_only', scanned_receipts: 100 });
  expect(result.reasons).toContain('pagination_limit_reached');
});

it('rejects duplicate receipts across pages instead of counting them twice', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => receipt(100 - i, '2026-11-01')); const last = rows.at(-1)!;
  const f = setup();
  f.purchases.list.mockResolvedValueOnce({ ok: true, value: { items: rows, next_cursor: { recorded_at: last.recorded_at, id: last.id } } })
    .mockResolvedValueOnce({ ok: true, value: { items: [last], next_cursor: null } });
  expect(await f.service.diagnose(f.target.id)).toEqual({ ok: false, error: { code: 'P4_STORAGE_INTEGRITY' } });
});

it.each(['id', 'version_id', 'content_sha256'] as const)('rejects metadata bound to a different receipt %s', async field => {
  const f = setup(); const m = structuredClone(metadata(f.target));
  m.validation.content.purchase[field] = field === 'content_sha256' ? 'b'.repeat(64) : receipt(9).id;
  f.revisions.set(f.target.id, m);
  expect(await f.service.diagnose(f.target.id)).toEqual({ ok: false, error: { code: 'P4_STORAGE_INTEGRITY' } });
});

it.each(['P4_NOT_FOUND', 'P4_INVALID_QUERY', 'P4_STORAGE_PERMISSION', 'P4_STORAGE_INTEGRITY', 'P4_STORAGE_BUSY'] as const)('preserves %s as a technical failure', async code => {
  const f = setup(); f.purchases.get.mockResolvedValue({ ok: false, error: { code } });
  expect(await f.service.diagnose(f.target.id)).toEqual({ ok: false, error: { code } });
  expect(f.purchases.list).not.toHaveBeenCalled();
});

it.each(['page', 'metadata', 'exception'] as const)('never returns successful partial diagnostics after a %s failure', async stage => {
  const f = setup(receipt(), [receipt(2, '2026-11-01')]);
  if (stage === 'page') f.purchases.list.mockResolvedValue({ ok: false, error: { code: 'P4_STORAGE_PERMISSION' } });
  if (stage === 'metadata') f.comparability.get.mockResolvedValueOnce({ ok: true, value: null })
    .mockResolvedValueOnce({ ok: false, error: { code: 'P4_STORAGE_PERMISSION' } });
  if (stage === 'exception') f.purchases.list.mockRejectedValue(new Error('postgresql://SECRET'));
  expect(await f.service.diagnose(f.target.id)).toEqual({ ok: false, error: { code: stage === 'exception' ? 'P4_STORAGE_FAILURE' : 'P4_STORAGE_PERMISSION' } });
});

it.each(['0001-01-01', '0006-01-15'])('preserves legacy receipt %s without imposing a new date policy', async date => {
  const result = await value(setup(receipt(1, date)));
  expect(result.target.recorded.purchase_date).toBe(date);
  expect(result.window.start_inclusive).toBe(date === '0001-01-01' ? null : '0005-10-17');
});

it('is deterministic, has no import-time execution and does not mutate repository data', async () => {
  const r = receipt(2, '2026-11-01'); const f = setup(receipt(), [r]);
  const m = metadata(r); f.revisions.set(r.id, m);
  const before = structuredClone({ target: f.target, r, m });
  expect(f.purchases.get).not.toHaveBeenCalled(); expect(f.purchases.list).not.toHaveBeenCalled();
  const a = await value(f); const b = await value(f); expect(a).toEqual(b);
  a.references[0].recorded.quantity = 999;
  expect({ target: f.target, r, m }).toEqual(before); expect(await value(f)).toEqual(b);
});

it('does not return earlier pages when a later page fails', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => receipt(100 - i, '2026-11-01')); const last = rows.at(-1)!;
  const f = setup();
  f.purchases.list.mockResolvedValueOnce({ ok: true, value: { items: rows, next_cursor: { recorded_at: last.recorded_at, id: last.id } } })
    .mockResolvedValueOnce({ ok: false, error: { code: 'P4_STORAGE_BUSY' } });
  expect(await f.service.diagnose(f.target.id)).toEqual({ ok: false, error: { code: 'P4_STORAGE_BUSY' } });
  expect(f.purchases.list).toHaveBeenCalledTimes(2);
});

it.each(['mismatched_cursor', 'repeated_cursor', 'empty_page_cursor'] as const)('refuses inconsistent pagination: %s', async mode => {
  const rows = Array.from({ length: 20 }, (_, i) => receipt(100 - i, '2026-11-01')); const last = rows.at(-1)!;
  const after = { recorded_at: last.recorded_at, id: last.id }; const f = setup();
  if (mode === 'mismatched_cursor') {
    f.purchases.list.mockResolvedValueOnce({ ok: true, value: { items: rows, next_cursor: { ...after, id: receipt(999).id } } });
  } else if (mode === 'empty_page_cursor') {
    f.purchases.list.mockResolvedValueOnce({ ok: true, value: { items: [], next_cursor: after } });
  } else {
    f.purchases.list.mockResolvedValueOnce({ ok: true, value: { items: rows, next_cursor: after } })
      .mockResolvedValueOnce({ ok: true, value: { items: [receipt(2, '2026-11-01')], next_cursor: after } });
  }
  expect(await f.service.diagnose(f.target.id)).toEqual({ ok: false, error: { code: 'P4_STORAGE_INTEGRITY' } });
});

it('treats a changed immutable target in history as an integrity failure', async () => {
  const target = receipt(); const changed = structuredClone(target); changed.content_sha256 = 'a'.repeat(64);
  const f = setup(target, [changed]);
  expect(await f.service.diagnose(target.id)).toEqual({ ok: false, error: { code: 'P4_STORAGE_INTEGRITY' } });
});

it('rejects a verified status injected into a declaration-only persistence boundary', async () => {
  const f = setup(); const m = structuredClone(metadata(f.target)); m.validation.status = 'verified_metadata';
  f.revisions.set(f.target.id, m);
  expect(await f.service.diagnose(f.target.id)).toEqual({ ok: false, error: { code: 'P4_STORAGE_INTEGRITY' } });
});

it('retains metadata revision identity but does not claim an as-of view for a later revision', async () => {
  const f = setup(); const m = metadata(f.target, undefined, '2026-11-28T16:00:00.000Z');
  f.revisions.set(f.target.id, m);
  const result = await value(f);
  expect(result.target.metadata.revision).toMatchObject({ id: m.validation.content.id, revision: 1, content_sha256: m.validation.content_sha256 });
  expect(result.reasons).toContain('target_metadata_at_or_after_cutoff');
  expect(f.comparability.get).toHaveBeenCalledExactlyOnceWith(f.target.id);
});

it.each(['P4_COMPARABILITY_INVALID', 'P4_COMPARABILITY_CONFLICT'] as const)('maps invalid stored metadata %s to technical integrity failure', async code => {
  const f = setup(); f.comparability.get.mockResolvedValue({ ok: false, error: { code } });
  expect(await f.service.diagnose(f.target.id)).toEqual({ ok: false, error: { code: 'P4_STORAGE_INTEGRITY' } });
});

it('preserves legacy dates through the existing request/replay contract without changing its policy', () => {
  const r = receipt(1, '0006-01-15');
  const input = { contract: 'p4-purchase/1.0', origin: 'manual', idempotency_key: r.source.source_id,
    purchase: { supplier_id: r.purchase.supplier.id, product_id: r.purchase.product.id, department_id: r.purchase.department.id,
      quantity: r.purchase.quantity, unit_price: r.purchase.unit_price, currency: r.purchase.currency,
      purchase_date: r.purchase.purchase_date, payment_days: r.purchase.payment_days } };
  const result = preparePurchase(input, new Date(NOW));
  expect(result.ok && result.value.content_sha256).toBe(r.content_sha256);
});
