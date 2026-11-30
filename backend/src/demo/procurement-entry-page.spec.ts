import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const CONTRACT = 'procurement-integrated/1.0';
const SOURCE = 'fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21';
const KEY = '88888888-8888-4888-8888-888888888888';
const ID = '77777777-7777-4777-8777-777777777777';
const STORAGE = 'procurement-integrated.pending.v1';
const FEATURES = ['price_to_item_median_90d', 'quantity_to_item_median_90d', 'item_price_relative_iqr_90d', 'supplier_item_lines_90d', 'business_unit_lines_90d'];
const payload = () => ({ contract: CONTRACT, idempotency_key: KEY, order_date: '2025-01-23', item: 'Material sintético',
  supplier_id: 'SUP-038', business_unit: 'Manufacturing', quantity: 3, unit_price: '60.00' });
const receipt = () => { const { contract: _contract, ...p } = payload(); return { ...p, id: ID, recorded_at: '2026-11-29T14:00:00.000Z', line_total: '180.00' }; };
const catalog = () => ({ contract: CONTRACT, source_sha256: SOURCE, published: true, origin: 'synthetic', monetary_unit: 'unspecified_source_unit',
  start_date: '2023-01-01', end_date: '2026-06-30', items: [{ item: 'Material sintético', suppliers: [{ supplier_id: 'SUP-038', supplier_name: 'Fornecedor sintético' }] }], business_units: ['Manufacturing'] });
const analysis = () => ({ contract: CONTRACT, action: 'analyze', operation_id: ID, source_sha256: SOURCE, origin: 'synthetic', retrospective: true, status: 'available',
  feature_names: FEATURES, values: [1.2, 1, 0.1, 20, 30], window: { start: '2024-10-25', end: '2025-01-23', end_exclusive: true }, support: { window: 30, item: 20 },
  diagnostics: { item: { unit_price: { median: 50, iqr: 5, mad: 2.5 } } }, score: 0.4812345678901234,
  model: { id: 'procurement-v2-isolation-forest-baseline/1.0', sha256: 'f'.repeat(64) },
  indicator: { label: 'Indicador de risco estimado (0–100)', value: 87.5, scale: '0-100',
    method: 'empirical_midrank_percentile', status: 'available', reason: null,
    interpretation: 'Percentil do score estatístico em relação à população histórica de referência; não representa probabilidade de fraude.',
    reference: { calibration_id: 'procurement_v2_if_validation_2025_percentile_v1', period_start: '2025-01-01',
      period_end_exclusive: '2026-01-01', sample_count: 13386, blind_holdout: false, previously_explored: true,
      source_sha256: SOURCE, model_sha256: 'f'.repeat(64) } },
  history_sha256: 'a'.repeat(64), snapshot_at: '2026-11-29T15:00:00.000Z' });
const response = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
class Element {
  textContent = ''; value = ''; hidden = false; disabled = false; children: Element[] = [];
  attributes = new Map<string, string>(); listeners = new Map<string, (event: { preventDefault(): void }) => unknown>();
  set innerHTML(_value: string) { throw Error('Unsafe rendering'); }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  addEventListener(event: string, listener: (event: { preventDefault(): void }) => unknown) { this.listeners.set(event, listener); }
  replaceChildren(...elements: Element[]) { this.children = elements; this.textContent = ''; }
  appendChild(child: Element) { this.children.push(child); }
  focus() {}
  reset() {}
  async emit(event = 'click') { await this.listeners.get(event)?.({ preventDefault() {} }); }
}
const text = (el: Element): string => el.textContent + el.children.map(text).join(' ');
async function flush() { for (let i = 0; i < 12; i += 1) await Promise.resolve(); }
function setup(options: { saved?: string; storageFail?: boolean; catalog?: unknown } = {}) {
  const html = readFileSync(new URL('./public/procurement-entry/index.html', import.meta.url), 'utf8');
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"([^>]*)/g)].map(m => { const e = new Element(); e.hidden = /\bhidden\b/.test(m[2]); return [m[1], e]; }));
  const storage = new Map<string, string>(options.saved === undefined ? [] : [[STORAGE, options.saved]]);
  const sessionStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => {
    if (options.storageFail) throw Error('quota'); storage.set(key, value);
  }, removeItem: (key: string) => storage.delete(key) };
  const events = new Map<string, () => void>(); const fetch = vi.fn().mockResolvedValueOnce(response(options.catalog ?? catalog()));
  const crypto = { randomUUID: vi.fn(() => KEY) };
  runInNewContext(readFileSync(new URL('./public/procurement-entry/app.js', import.meta.url), 'utf8'), {
    document: { getElementById: (id: string) => elements[id], createElement: () => new Element() },
    window: { addEventListener: (event: string, listener: () => void) => events.set(event, listener) },
    fetch, sessionStorage, crypto, AbortController, setTimeout, clearTimeout,
  });
  const fill = async () => {
    elements.item.value = 'Material sintético'; await elements.item.emit('change'); elements.supplier.value = 'SUP-038';
    elements['business-unit'].value = 'Manufacturing'; elements['order-date'].value = '2025-01-23'; elements.quantity.value = '3'; elements['unit-price'].value = '60.00';
  };
  return { elements, fetch, storage, events, crypto, fill, submit: () => elements['operation-form'].emit('submit'),
    recover: () => elements.recover.emit(), analyze: () => elements.analyze.emit(), history: () => elements.history.emit(),
    async confirm(status = 201) { await fill(); fetch.mockResolvedValueOnce(response({ contract: CONTRACT, outcome: status === 201 ? 'created' : 'replay', operation: receipt() }, status)); await elements['operation-form'].emit('submit'); } };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => { expect(vi.getTimerCount()).toBe(0); vi.useRealTimers(); });

it('loads only the fixed catalog and never registers, analyzes or recovers automatically', async () => {
  const s = setup(); await flush();
  expect(s.fetch).toHaveBeenCalledOnce(); expect(s.fetch.mock.calls[0][0]).toBe('/demo/procurement-integrated/catalog');
  expect(s.elements['operation-fields'].disabled).toBe(false); expect(s.elements.analyze.disabled).toBe(true);
  await s.analyze(); await s.history(); expect(s.fetch).toHaveBeenCalledOnce();
});
it.each([201, 200])('preserves the payload before sending and confirms HTTP %s independently of analysis', async status => {
  const s = setup(); await flush(); await s.fill();
  s.fetch.mockImplementationOnce(async (_url, options) => {
    expect(JSON.parse(s.storage.get(STORAGE)!)).toEqual(payload()); expect(JSON.parse(options.body)).toEqual(payload());
    expect(options.headers).toEqual({ 'Content-Type': 'application/json', 'X-P4-Local': 'p4-purchase/1.0' });
    return response({ contract: CONTRACT, outcome: status === 201 ? 'created' : 'replay', operation: receipt() }, status);
  });
  await s.submit(); expect(s.fetch).toHaveBeenCalledTimes(2);
  expect(s.elements.receipt.hidden).toBe(false); expect(text(s.elements.receipt)).toContain(ID);
  expect(text(s.elements.receipt)).toContain('180.00'); expect(s.elements.save.disabled).toBe(true);
  expect(s.elements.save.textContent).toBe('Cadastro confirmado'); expect(s.elements['new-operation'].disabled).toBe(false);
  await s.submit(); expect(s.fetch).toHaveBeenCalledTimes(2);
});
it('blocks overlapping submissions and recovery while waiting for the single response', async () => {
  const s = setup(); await flush(); await s.fill(); let resolve!: (v: unknown) => void;
  s.fetch.mockReturnValueOnce(new Promise(r => { resolve = r; })); const first = s.submit();
  expect(s.elements.save.textContent).toBe('Cadastrando…'); expect(s.elements['operation-fields'].disabled).toBe(true);
  await s.submit(); await s.recover(); expect(s.fetch).toHaveBeenCalledTimes(2);
  resolve(response({ contract: CONTRACT, outcome: 'created', operation: receipt() }, 201)); await first;
});
it('keeps the key and frozen payload after uncertain network failure; explicit retry cannot use edited input', async () => {
  const s = setup(); await flush(); await s.fill(); s.fetch.mockRejectedValueOnce(Error('secret connection string'));
  await s.submit(); expect(s.storage.has(STORAGE)).toBe(true); expect(s.elements['operation-fields'].disabled).toBe(true);
  expect(s.elements['save-status'].textContent).not.toContain('secret'); expect(s.fetch).toHaveBeenCalledTimes(2);
  s.elements['unit-price'].value = '999'; s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, outcome: 'replay', operation: receipt() }));
  await s.submit(); expect(JSON.parse(s.fetch.mock.calls[2][1].body)).toEqual(payload()); expect(s.crypto.randomUUID).toHaveBeenCalledOnce();
});
it('recovers a previously uncertain submission by key through GET without another creation', async () => {
  const s = setup({ saved: JSON.stringify(payload()) }); await flush();
  expect(s.fetch).toHaveBeenCalledOnce(); expect(s.elements['operation-fields'].disabled).toBe(true);
  s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, operation: receipt() })); await s.recover();
  expect(s.fetch.mock.calls[1][0]).toBe(`/demo/procurement-integrated/operations/by-key/${KEY}`);
  expect(s.fetch.mock.calls[1][1].method).toBe('GET'); expect(s.elements.receipt.hidden).toBe(false);
});
it('keeps the same submission after a confirmed not-found query', async () => {
  const s = setup({ saved: JSON.stringify(payload()) }); await flush();
  s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, error: { code: 'PROC_NOT_FOUND' } }, 404)); await s.recover();
  expect(s.storage.get(STORAGE)).toBe(JSON.stringify(payload())); expect(s.elements.save.disabled).toBe(false);
  expect(s.elements['save-status'].textContent).toContain('mesma chave');
});
it('preserves a conflicting submission and never invents another key', async () => {
  const s = setup(); await flush(); await s.fill();
  s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, error: { code: 'PROC_CONFLICT' } }, 409)); await s.submit();
  expect(s.elements.save.disabled).toBe(true); expect(s.elements.recover.disabled).toBe(false); expect(s.elements['new-operation'].disabled).toBe(true);
  await s.submit(); expect(s.fetch).toHaveBeenCalledTimes(2); expect(s.storage.get(STORAGE)).toBe(JSON.stringify(payload()));
});
it('does not submit if the pending record cannot be saved locally', async () => {
  const s = setup({ storageFail: true }); await flush(); await s.fill(); await s.submit();
  expect(s.fetch).toHaveBeenCalledOnce(); expect(s.elements['save-status'].textContent).toContain('Nenhum envio');
});
it.each(['bad json', JSON.stringify({ ...payload(), contract: 'p4-purchase/1.0' }), JSON.stringify({ ...payload(), unit_price: 'NaN' })])('never replaces an invalid saved submission: %s', async saved => {
  const s = setup({ saved }); await flush(); await s.fill(); await s.submit();
  expect(s.fetch).toHaveBeenCalledOnce(); expect(s.storage.get(STORAGE)).toBe(saved); expect(s.elements.save.disabled).toBe(true);
});
it.each([
  ['order-date', '2026-07-01'], ['order-date', '2025-02-30'], ['order-date', '2022-12-31'], ['quantity', '0'], ['quantity', '1.5'], ['quantity', '1000001'],
  ['unit-price', '0'], ['unit-price', '60,00'], ['unit-price', '1e3'], ['unit-price', '0.0000001'], ['unit-price', '1000000000'],
  ['supplier', 'sup-obra'], ['business-unit', 'Inexistente'], ['item', 'Cimento P4'],
])('rejects incompatible %s = %s before HTTP', async (field, value) => {
  const s = setup(); await flush(); await s.fill(); s.elements[field].value = value; await s.submit();
  expect(s.fetch).toHaveBeenCalledOnce(); expect(s.storage.has(STORAGE)).toBe(false);
});
it('requires a receipt matching the preserved payload and exact decimal total', async () => {
  const s = setup(); await flush(); await s.fill();
  s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, outcome: 'created', operation: { ...receipt(), line_total: '179.999999' } }, 201)); await s.submit();
  expect(s.elements.receipt.hidden).toBe(true); expect(s.elements.analyze.disabled).toBe(true); expect(s.storage.has(STORAGE)).toBe(true);
});
it('renders the model result, five features and evidence only after an explicit analysis request', async () => {
  const s = setup(); await flush(); await s.confirm(); s.fetch.mockResolvedValueOnce(response(analysis())); await s.analyze();
  expect(s.fetch.mock.calls[2][0]).toBe(`/demo/procurement-integrated/operations/${ID}/analysis`);
  expect(JSON.parse(s.fetch.mock.calls[2][1].body)).toEqual({}); expect(s.elements.result.hidden).toBe(false);
  expect(s.elements.score.textContent).toBe(String(analysis().score));
  expect(s.elements.indicator.textContent).toContain('87,5'); expect(s.elements['indicator-context'].textContent).toContain('13.386');
  expect(s.elements.features.children).toHaveLength(5);
  expect(text(s.elements['item-statistics'])).toContain('50'); expect(text(s.elements['model-details'])).toContain('f'.repeat(64));
  expect(s.elements['feature-support'].textContent).toContain('20'); expect(s.elements.receipt.hidden).toBe(false);
});
it('keeps ineligible history distinct from technical errors and displays no fabricated score', async () => {
  const s = setup(); await flush(); await s.confirm();
  s.fetch.mockResolvedValueOnce(response({ ...analysis(), status: 'unavailable', values: null, score: null, model: null,
    indicator: { ...analysis().indicator, status: 'unavailable', value: null, reason: 'analysis_unavailable', reference: null,
      interpretation: 'O indicador não está disponível; não representa probabilidade de fraude.' },
    support: { window: 19, item: 19 }, unavailability: Object.fromEntries(FEATURES.map(f => [f, 'insufficient_history'])) }));
  await s.analyze(); expect(s.elements.result.hidden).toBe(true); expect(s.elements['feature-result'].hidden).toBe(false);
  expect(s.elements['analysis-status'].textContent).toContain('menos de 20'); expect(s.elements['analysis-status'].textContent).toContain('Nenhum score');
});
it('analysis failure cannot duplicate or undo a confirmed registration', async () => {
  const s = setup(); await flush(); await s.confirm(); const saved = s.storage.get(STORAGE);
  s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, error: { code: 'PROC_ANALYSIS_UNAVAILABLE' } }, 503)); await s.analyze();
  expect(s.elements.receipt.hidden).toBe(false); expect(s.storage.get(STORAGE)).toBe(saved); expect(s.elements.save.disabled).toBe(true);
  expect(s.elements['analysis-status'].textContent).toContain('recibo'); await s.submit();
  expect(s.fetch.mock.calls.filter(call => call[0] === '/demo/procurement-integrated/operations')).toHaveLength(1);
});
it('queries the full history with GET while explicitly labelling the display-only limit', async () => {
  const s = setup(); await flush(); await s.confirm();
  const history = Array.from({ length: 60 }, (_, i) => ({ line_number: i + 1, occurrence: 1, original: { po_id: `PO-${i}`, order_date: '2025-01-01',
    item: 'Material sintético', supplier_id: 'SUP-038', unit_price: '50', quantity: '3' } }));
  s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, source_sha256: SOURCE, source_count: 47128, published: true, operation: receipt(),
    window: { start: '2024-10-25', end: '2025-01-23' }, snapshot_at: '2026-11-29T15:00:00.000Z', history, history_count: 60 }));
  await s.history(); expect(s.fetch.mock.calls[2][1].method).toBe('GET'); expect(s.elements['history-rows'].children).toHaveLength(50);
  expect(s.elements['history-caption'].textContent).toContain('50 de 60'); expect(s.elements['analysis-status'].textContent).toContain('Nenhuma inferência');
});
it('prevents concurrent analyses and discards a late response after leaving the page', async () => {
  const s = setup(); await flush(); await s.confirm(); let resolve!: (v: unknown) => void;
  s.fetch.mockReturnValueOnce(new Promise(r => { resolve = r; })); const first = s.analyze();
  await s.analyze(); await s.history(); await s.elements['new-operation'].emit(); expect(s.fetch).toHaveBeenCalledTimes(3);
  s.events.get('pagehide')!(); resolve(response(analysis())); await first; expect(s.elements.result.hidden).toBe(true);
});
it('invalidates analysis presentation and allows a new key only after explicit reset of a confirmed operation', async () => {
  const s = setup(); await flush(); await s.confirm(); s.fetch.mockResolvedValueOnce(response(analysis())); await s.analyze();
  await s.elements['new-operation'].emit(); expect(s.elements.result.hidden).toBe(true); expect(s.elements.receipt.hidden).toBe(true);
  expect(s.storage.has(STORAGE)).toBe(false); expect(s.elements['operation-fields'].disabled).toBe(false); expect(s.elements.analyze.disabled).toBe(true);
});
it('restores explicit actions after back navigation without repeating requests', async () => {
  const s = setup(); await flush(); await s.confirm();
  const calls = s.fetch.mock.calls.length;
  s.events.get('pagehide')!(); s.events.get('pageshow')!();
  expect(s.fetch).toHaveBeenCalledTimes(calls); expect(s.elements.analyze.disabled).toBe(false);
  expect(s.elements.save.disabled).toBe(true); expect(s.elements.receipt.hidden).toBe(false);
});
it('uses safe text rendering for catalog names and rejects the wrong dataset identity', async () => {
  const d = catalog(); d.items[0].suppliers[0].supplier_name = '<img src=x onerror=alert(1)>';
  const s = setup({ catalog: d }); await flush(); await s.fill(); expect(text(s.elements.supplier)).toContain('<img');
  const invalid = setup({ catalog: { ...catalog(), source_sha256: '0'.repeat(64) } }); await flush();
  expect(invalid.elements.save.disabled).toBe(true); expect(invalid.elements['catalog-status'].attributes.get('data-state')).toBe('error');
});
it('preserves precision for six decimal places when validating a receipt', async () => {
  const s = setup(); await flush(); await s.fill(); s.elements['unit-price'].value = '0.000001'; s.elements.quantity.value = '1000000';
  s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, outcome: 'created', operation: { ...receipt(), unit_price: '0.000001', quantity: 1000000, line_total: '1.000000' } }, 201));
  await s.submit(); expect(s.elements.receipt.hidden).toBe(false); expect(text(s.elements.receipt)).toContain('1.000000');
});
