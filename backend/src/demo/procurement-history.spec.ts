import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const CONTRACT = 'procurement-integrated/1.0';
const BASE = '/demo/procurement-integrated/operations';
const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const operation = (n = 30) => ({ id: id(n), idempotency_key: id(n + 100), recorded_at: '2026-11-30T10:00:00.000Z',
  order_date: '2025-01-23', item: `Material ${n}`, supplier_id: 'SUP-038', business_unit: 'Manufacturing', quantity: 3, unit_price: '0.10', line_total: '0.30' });
const cursor = (r: ReturnType<typeof operation>) => ({ id: r.id, recorded_at: r.recorded_at });
const page = (items = [operation()], next_cursor: ReturnType<typeof cursor> | null = null) => ({ contract: CONTRACT, items, next_cursor });
const response = (data: unknown, status = 200) => ({ status, json: async () => data });
class Element {
  textContent = ''; value = ''; disabled = false; hidden = false; type = ''; className = '';
  children: Element[] = []; attributes = new Map<string, string>();
  listeners = new Map<string, () => unknown>(); focus = vi.fn();
  set innerHTML(_value: string) { throw Error('Unsafe HTML'); }
  replaceChildren() { this.children = []; this.textContent = ''; }
  appendChild(child: Element) { this.children.push(child); }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  addEventListener(event: string, fn: () => unknown) { this.listeners.set(event, fn); }
  async emit(event = 'click') { await this.listeners.get(event)?.(); }
}
const text = (e: Element): string => e.textContent + e.children.map(text).join(' ');
function setup() {
  const html = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8').split('<template id="legacy-dashboard">')[0];
  const elements = Object.fromEntries([...html.matchAll(/id="proc-history-([^"]+)"/g)].map(m => [m[1], new Element()]));
  const fetch = vi.fn(); const events = new Map<string, () => void>();
  runInNewContext(readFileSync(new URL('./public/procurement-history.js', import.meta.url), 'utf8'), {
    document: { getElementById: (id: string) => elements[id.replace('proc-history-', '')], createElement: () => new Element() },
    window: { addEventListener: (event: string, fn: () => void) => events.set(event, fn) },
    fetch, AbortController, URLSearchParams, setTimeout, clearTimeout,
  });
  return { elements, fetch, events, detail: (row = 0) => elements.rows.children[row].children[7].children[0].emit() };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => { expect(vi.getTimerCount()).toBe(0); vi.useRealTimers(); });

it('waits for an explicit click and only uses GET with the local proxy', async () => {
  const s = setup(); expect(s.fetch).not.toHaveBeenCalled();
  s.fetch.mockResolvedValue(response(page())); await s.elements.load.emit();
  expect(s.fetch).toHaveBeenCalledExactlyOnceWith(`${BASE}?limit=20`, expect.objectContaining({ method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store' }));
  expect(text(s.elements.rows)).toContain('0,30'); expect(text(s.elements.rows)).toContain('SUP-038');
  expect(s.elements.more.disabled).toBe(true);
});
it('preserves API order and appends the next page using both cursor components', async () => {
  const s = setup(); const first = Array.from({ length: 20 }, (_, i) => operation(30 - i));
  s.fetch.mockResolvedValueOnce(response(page(first, cursor(first[19])))); await s.elements.load.emit();
  s.fetch.mockResolvedValueOnce(response(page([operation(10)]))); await s.elements.more.emit();
  const url = new URL(s.fetch.mock.calls[1][0] as string, 'http://127.0.0.1:3001');
  expect([...url.searchParams]).toEqual([['limit', '20'], ['after_recorded_at', first[19].recorded_at], ['after_id', first[19].id]]);
  expect(s.elements.rows.children).toHaveLength(21);
  expect(text(s.elements.rows.children[0])).toContain('Material 30'); expect(text(s.elements.rows.children[20])).toContain('Material 10');
  await s.elements.more.emit(); expect(s.fetch).toHaveBeenCalledTimes(2);
});
it.each(['item', 'supplier_id', 'business_unit'] as const)('searches only loaded %s without HTTP', async field => {
  const s = setup(); const r = operation(); s.fetch.mockResolvedValue(response(page([r]))); await s.elements.load.emit();
  s.elements.search.value = r[field].toUpperCase(); await s.elements.search.emit('input'); expect(s.elements.rows.children).toHaveLength(1);
  s.elements.search.value = 'not present'; await s.elements.search.emit('input'); expect(s.elements.rows.children).toHaveLength(0);
  expect(s.elements.count.textContent).toContain('0 exibidas de 1'); expect(s.fetch).toHaveBeenCalledTimes(1);
});
it('renders an empty history without fabricating purchases', async () => {
  const s = setup(); s.fetch.mockResolvedValue(response(page([]))); await s.elements.load.emit();
  expect(s.elements.status.textContent).toContain('Nenhuma compra'); expect(s.elements.rows.children).toHaveLength(0);
});
it.each([
  { contract: 'p4-purchase/1.0', items: [], next_cursor: null },
  page([{ ...operation(), line_total: '0.31' }]),
  page([{ ...operation(), quantity: 0 }]),
  page([{ ...operation(), recorded_at: '2026-02-30T10:00:00.000Z' }]),
  page([{ ...operation(), order_date: '2025-02-30' }]),
  page([operation(), operation()]),
  page([operation(29), operation(30)]),
  page([operation()], cursor(operation())),
  { ...page(), unexpected: true },
])('rejects invalid response %# without changing previously loaded rows', async invalid => {
  const s = setup(); s.fetch.mockResolvedValueOnce(response(page())); await s.elements.load.emit();
  s.fetch.mockResolvedValueOnce(response(invalid)); await s.elements.load.emit();
  expect(s.elements.rows.children).toHaveLength(1); expect(s.elements.status.textContent).toContain('Resposta inválida');
});
it('rejects repeated pages and cursor cycles, preserving retry position', async () => {
  const s = setup(); const first = Array.from({ length: 20 }, (_, i) => operation(30 - i)); const data = page(first, cursor(first[19]));
  s.fetch.mockResolvedValue(response(data)); await s.elements.load.emit(); await s.elements.more.emit();
  expect(s.elements.status.textContent).toContain('Resposta inválida'); expect(s.elements.rows.children).toHaveLength(20);
  s.fetch.mockResolvedValueOnce(response(page([operation(10)]))); await s.elements.more.emit();
  expect(s.fetch.mock.calls[1][0]).toBe(s.fetch.mock.calls[2][0]); expect(s.elements.rows.children).toHaveLength(21);
});
it('preserves rows after a communication failure and accepts explicit retry', async () => {
  const s = setup(); s.fetch.mockResolvedValueOnce(response(page())); await s.elements.load.emit();
  s.fetch.mockRejectedValueOnce(Error('private server details')); await s.elements.load.emit();
  expect(s.elements.status.textContent).not.toContain('private'); expect(s.elements.status.textContent).toContain('comunicar'); expect(s.elements.rows.children).toHaveLength(1);
  s.fetch.mockResolvedValueOnce(response(page([]))); await s.elements.load.emit(); expect(s.elements.rows.children).toHaveLength(0);
});
it('blocks concurrent list requests', async () => {
  const s = setup(); let finish!: (v: unknown) => void;
  s.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); const pending = s.elements.load.emit();
  expect(s.elements.load.disabled).toBe(true); await s.elements.load.emit(); await s.elements.more.emit(); expect(s.fetch).toHaveBeenCalledTimes(1);
  finish(response(page())); await pending; expect(s.elements.load.disabled).toBe(false);
});
it('retrieves details as text, without inference or writes', async () => {
  const s = setup(); const r = { ...operation(), item: '<img src=x onerror=alert(1)>' };
  s.fetch.mockResolvedValueOnce(response(page([r]))); await s.elements.load.emit();
  s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, operation: r })); await s.detail();
  expect(text(s.elements['detail-values'])).toContain(r.item); expect(text(s.elements['detail-values'])).toContain(r.id);
  expect(s.fetch.mock.calls.map(c => c[0])).toEqual([`${BASE}?limit=20`, `${BASE}/${r.id}`]);
  for (const call of s.fetch.mock.calls) expect(call[1]).toMatchObject({ method: 'GET' });
});
it('rejects inconsistent details without overwriting the list', async () => {
  const s = setup(); s.fetch.mockResolvedValueOnce(response(page())); await s.elements.load.emit();
  s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, operation: operation(29) })); await s.detail();
  expect(s.elements['detail-status'].textContent).toContain('Resposta inválida'); expect(s.elements['detail-values'].children).toHaveLength(0); expect(s.elements.rows.children).toHaveLength(1);
});
it('discards older detail responses when another operation is selected', async () => {
  const s = setup(); s.fetch.mockResolvedValueOnce(response(page([operation(30), operation(29)]))); await s.elements.load.emit();
  let finish!: (v: unknown) => void;
  s.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); const first = s.detail(0);
  s.fetch.mockResolvedValueOnce(response({ contract: CONTRACT, operation: operation(29) })); await s.detail(1);
  expect((s.fetch.mock.calls[1][1] as { signal: AbortSignal }).signal.aborted).toBe(true);
  finish(response({ contract: CONTRACT, operation: operation(30) })); await first;
  expect(text(s.elements['detail-values'])).toContain(id(29)); expect(text(s.elements['detail-values'])).not.toContain(id(30));
});
it('discards in-flight results when the page is left', async () => {
  const s = setup(); let finish!: (v: unknown) => void;
  s.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); const pending = s.elements.load.emit();
  s.events.get('pagehide')!(); finish(response(page())); await pending; expect(s.elements.rows.children).toHaveLength(0);
});

it.each([403, 404, 500])('sanitizes HTTP %s errors without rendering server content', async code => {
  const s = setup(); s.fetch.mockResolvedValueOnce(response({ secret: 'internal details' }, code));
  await s.elements.load.emit();
  expect(s.elements.status.textContent).toContain('comunicar');
  expect(s.elements.status.textContent).not.toContain('internal');
  expect(s.elements.rows.children).toHaveLength(0);
});
it('rejects malformed JSON', async () => {
  const s = setup(); s.fetch.mockResolvedValueOnce({ status: 200, json: async () => { throw SyntaxError('private'); } });
  await s.elements.load.emit(); expect(s.elements.status.textContent).toContain('Resposta inválida');
});
it('aborts timed-out requests and allows explicit retry', async () => {
  const s = setup();
  s.fetch.mockImplementationOnce((_url: string, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(Error('aborted')));
  }));
  const pending = s.elements.load.emit(); await vi.advanceTimersByTimeAsync(45000); await pending;
  expect(s.elements.status.textContent).toContain('comunicar'); expect(s.elements.load.disabled).toBe(false);
});
it('rejects a cursor not bound to the last item', async () => {
  const s = setup(); const items = Array.from({ length: 20 }, (_, i) => operation(30 - i));
  s.fetch.mockResolvedValueOnce(response(page(items, cursor(items[0])))); await s.elements.load.emit();
  expect(s.elements.status.textContent).toContain('Resposta inválida'); expect(s.elements.rows.children).toHaveLength(0);
});
it('keeps pre-navigation results stale even after back-forward cache restoration', async () => {
  const s = setup(); let finish!: (v: unknown) => void;
  s.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = s.elements.load.emit(); s.events.get('pagehide')!(); s.events.get('pageshow')!();
  finish(response(page())); await pending; expect(s.elements.rows.children).toHaveLength(0);
});
it('closing details prevents a late response from reopening the panel', async () => {
  const s = setup(); s.fetch.mockResolvedValueOnce(response(page())); await s.elements.load.emit();
  let finish!: (v: unknown) => void;
  s.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = s.detail(); await s.elements.close.emit();
  finish(response({ contract: CONTRACT, operation: operation() })); await pending;
  expect(s.elements.details.hidden).toBe(true); expect(s.elements['detail-values'].children).toHaveLength(0);
});