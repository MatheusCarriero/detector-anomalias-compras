/* Read-only unified history: the proxy owns filtering; no writes or inference. */
(() => {
  'use strict';
  const BASE = '/demo/procurement-integrated/history';
  const CONTRACT = 'procurement-unified-history/1.0';
  const SOURCE = 'fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21';
  const SOURCE_ROWS = 47128, START = '2023-01-01', END = '2026-06-30', LIMIT = 20;
  const fields = ['origin', 'date_from', 'date_to', 'item', 'supplier_id', 'business_unit', 'search'];
  const ids = ['load', 'more', 'previous', 'clear', 'status', 'count', 'rows', 'details', 'detail-status', 'detail-values', 'close', 'origin', 'date-from', 'date-to', 'item', 'supplier-id', 'business-unit', 'search'];
  const el = Object.fromEntries(ids.map(id => [id, document.getElementById(`proc-history-${id}`)]));
  const common = ['contract', 'source_sha256', 'source_origin', 'monetary_unit'];
  const lineKeys = ['origin', 'id', 'order_date', 'item', 'supplier_id', 'business_unit', 'quantity', 'unit_price', 'line_total'];
  const originalKeys = ['po_id', 'order_date', 'promised_delivery_date', 'actual_delivery_date', 'supplier_id', 'supplier_name', 'supplier_country', 'category', 'item', 'business_unit', 'unit_price', 'quantity', 'line_total', 'payment_terms', 'on_contract', 'quality_rejected'];
  const operationKeys = ['id', 'idempotency_key', 'order_date', 'item', 'supplier_id', 'business_unit', 'quantity', 'unit_price', 'line_total', 'recorded_at'];
  let current = null, busy = false, closed = false, detailVersion = 0, generation = 0, detailController;
  const controllers = new Set();
  const invalid = () => { throw Error('INVALID_RESPONSE'); };
  const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const uuid = v => typeof v === 'string' && v.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
  const identity = (origin, id) => origin === 'registered' ? uuid(id) : origin === 'imported' && typeof id === 'string' && id.length === 70 && id.startsWith(`${SOURCE}:`) && /^[0-9]{5}$/.test(id.slice(65)) && +id.slice(65) >= 1 && +id.slice(65) <= SOURCE_ROWS;
  const text = v => typeof v === 'string' && [...v].length >= 1 && [...v].length <= 200 && v.trim() === v && !/[\u0000-\u001f\u007f-\u009f]/u.test(v);
  const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !v.startsWith('0000') && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
  const historicalDate = v => date(v) && v >= START && v <= END;
  const timestamp = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
  const sameFilters = (a, b) => exact(a, fields) && fields.every(k => a[k] === b[k]);
  function readFilters() {
    const f = Object.fromEntries(fields.map(k => [k, el[k.replaceAll('_', '-')].value.trim() || (k === 'origin' ? 'all' : null)]));
    if (!['all', 'imported', 'registered'].includes(f.origin) || fields.slice(1).some(k => f[k] !== null && !text(f[k]))
      || (f.date_from && !date(f.date_from)) || (f.date_to && !date(f.date_to)) || (f.date_from && f.date_to && f.date_from > f.date_to)
      || (f.supplier_id && !/^SUP-[0-9]{3}$/.test(f.supplier_id))) throw Error('INVALID_FILTER');
    return f;
  }
  function envelope(d) {
    if (d?.contract !== CONTRACT || d.source_sha256 !== SOURCE || d.source_origin !== 'synthetic' || d.monetary_unit !== 'unspecified_source_unit') invalid();
  }
  function decimal(v) {
    if (typeof v !== 'string' || v.length > 16406 || !/^\d+(?:\.\d+)?$/.test(v)) invalid();
    const [whole, fraction = ''] = v.split('.');
    if (whole.length > 21 || fraction.length > 16383) invalid();
    const n = BigInt(whole + fraction); if (n <= 0n) invalid();
    return { n, scale: 10n ** BigInt(fraction.length) };
  }
  function sameDecimal(a, b) { const x = decimal(a), y = decimal(b); return x.n * y.scale === y.n * x.scale; }
  function line(r) {
    if (!exact(r, lineKeys) || !identity(r.origin, r.id) || !historicalDate(r.order_date) || !text(r.item) || !text(r.business_unit)
      || typeof r.supplier_id !== 'string' || !/^SUP-[0-9]{3}$/.test(r.supplier_id) || !Number.isSafeInteger(r.quantity) || r.quantity < 1 || r.quantity > 1000000
      || (r.origin === 'registered' && (typeof r.unit_price !== 'string' || !/^(0|[1-9]\d{0,8})(\.\d{1,6})?$/.test(r.unit_price)))) invalid();
    const p = decimal(r.unit_price), t = decimal(r.line_total);
    if (p.n >= 1000000000000000n * p.scale || p.n * BigInt(r.quantity) * t.scale !== t.n * p.scale) invalid();
    return r;
  }
  const compare = (a, b) => { for (const k of ['order_date', 'origin', 'id']) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1; return 0; };
  function validCursor(c, f) {
    return exact(c, ['contract', 'source_sha256', 'filters', 'order_date', 'origin', 'id']) && c.contract === CONTRACT && c.source_sha256 === SOURCE && sameFilters(c.filters, f) && historicalDate(c.order_date) && identity(c.origin, c.id)
      && (f.origin === 'all' || f.origin === c.origin) && (!f.date_from || c.order_date >= f.date_from) && (!f.date_to || c.order_date <= f.date_to);
  }
  function page(d, f, after) {
    if (!exact(d, [...common, 'filters', 'counts', 'items', 'next_cursor'])) invalid(); envelope(d);
    if (!sameFilters(d.filters, f) || !exact(d.counts, ['total', 'imported', 'registered']) || Object.values(d.counts).some(n => !Number.isSafeInteger(n) || n < 0) || !Array.isArray(d.items) || d.items.length > LIMIT) invalid();
    const c = d.counts, n = d.items.length, boundary = after ? 1 : 0;
    if (c.total !== c.imported + c.registered || c.imported > SOURCE_ROWS || c.total < n + boundary || (f.origin === 'registered' && c.imported !== 0) || (f.origin === 'imported' && c.registered !== 0)) invalid();
    if (f.origin !== 'registered' && (!f.date_from || f.date_from <= START) && (!f.date_to || f.date_to >= END) && !f.item && !f.supplier_id && !f.business_unit && !f.search && c.imported !== SOURCE_ROWS) invalid();
    let prior = after; const seen = new Set();
    for (const r of d.items) {
      line(r); const key = `${r.origin}:${r.id}`;
      if (seen.has(key) || (prior && compare(r, prior) >= 0) || (f.origin !== 'all' && r.origin !== f.origin) || (f.date_from && r.order_date < f.date_from) || (f.date_to && r.order_date > f.date_to)
        || ['item', 'supplier_id', 'business_unit'].some(k => f[k] !== null && r[k] !== f[k])) invalid();
      seen.add(key); prior = r;
    }
    for (const origin of ['registered', 'imported']) if (d.items.filter(r => r.origin === origin).length + (after?.origin === origin ? 1 : 0) > c[origin]) invalid();
    if (d.next_cursor !== null && (!validCursor(d.next_cursor, f) || n !== LIMIT || compare(d.next_cursor, d.items[n - 1]) !== 0 || c.total <= n + boundary)) invalid();
    if (!after && (n !== Math.min(LIMIT, c.total) || (d.next_cursor !== null) !== (c.total > LIMIT))) invalid();
    return d;
  }
  const numberLabel = n => n.toLocaleString('pt-BR');
  const originLabel = o => o === 'imported' ? 'Importada' : o === 'registered' ? 'Cadastrada' : 'Todas';
  const dateLabel = v => date(v) ? v.split('-').reverse().join('/') : v || '—';
  const money = v => { const [whole, fraction] = v.split('.'); return whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (fraction === undefined ? '' : ',' + fraction); };
  function status(value, state = '') { el.status.textContent = value; el.status.setAttribute('data-state', state); }
  function dirty() { try { return current && !sameFilters(readFilters(), current.filters); } catch { return true; } }
  function controls() {
    const changed = dirty(); el.load.disabled = busy || closed; el.clear.disabled = busy || closed;
    el.more.disabled = busy || closed || changed || !current?.data.next_cursor;
    el.previous.disabled = busy || closed || changed || !current || current.chain.length < 2;
    for (const k of fields) el[k.replaceAll('_', '-')].disabled = busy || closed;
    el.load.textContent = busy ? 'Consultando…' : 'Consultar / aplicar filtros'; el.rows.setAttribute('aria-busy', String(busy));
  }
  function render() {
    el.rows.replaceChildren(); if (!current) return;
    const { data: d, chain, filters: f } = current;
    for (const r of d.items) {
      const tr = document.createElement('tr');
      for (const value of [dateLabel(r.order_date), originLabel(r.origin), r.item, r.supplier_id, r.business_unit, numberLabel(r.quantity), money(r.unit_price), money(r.line_total)]) {
        const td = document.createElement('td'); td.textContent = value; tr.appendChild(td);
      }
      const td = document.createElement('td'), button = document.createElement('button');
      button.type = 'button'; button.className = 'purchase-secondary'; button.textContent = 'Ver detalhes'; button.setAttribute('aria-label', `Ver detalhes: ${originLabel(r.origin)}, ${r.item}, ${r.id}`);
      button.addEventListener('click', () => details(r)); td.appendChild(button); tr.appendChild(td); el.rows.appendChild(tr);
    }
    const labels = { date_from: 'De', date_to: 'Até', item: 'Material', supplier_id: 'Fornecedor', business_unit: 'Unidade', search: 'Pesquisa' };
    const applied = [originLabel(f.origin), ...fields.slice(1).filter(k => f[k] !== null).map(k => `${labels[k]}: ${f[k]}`)].join(' · ');
    el.count.textContent = `Página ${chain.length} · ${numberLabel(d.items.length)} nesta página · ${numberLabel(d.counts.total)} registros encontrados (${numberLabel(d.counts.imported)} importados, ${numberLabel(d.counts.registered)} cadastrados). Filtros aplicados: ${applied}.`;
  }
  async function request(path, controller) {
    controllers.add(controller); const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetch(path, { method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal });
      if (response.status !== 200) throw Error('COMMUNICATION');
      let d; try { d = await response.json(); } catch { invalid(); } envelope(d); return d;
    } finally { clearTimeout(timer); controllers.delete(controller); }
  }
  const errorText = e => e.message === 'INVALID_RESPONSE' ? 'Resposta inválida do serviço.' : 'Não foi possível comunicar com a API local.';
  function closeDetails() { detailVersion++; detailController?.abort(); el.details.hidden = true; el['detail-values'].replaceChildren(); }
  async function load(direction = 'new') {
    if (busy || closed || (direction !== 'new' && (!current || dirty()))) return;
    let f, chain;
    try { f = direction === 'new' ? readFilters() : current.filters; } catch { status('Filtros inválidos. Confira datas, fornecedor e campos de pesquisa.', 'error'); return; }
    if (direction === 'next') { if (!current.data.next_cursor) return; chain = [...current.chain, current.data.next_cursor]; }
    else if (direction === 'previous') { if (current.chain.length < 2) return; chain = current.chain.slice(0, -1); }
    else chain = [null];
    const after = chain.at(-1), params = new URLSearchParams({ limit: String(LIMIT) });
    for (const k of fields) if (f[k] !== null && !(k === 'origin' && f[k] === 'all')) params.set(k, f[k]);
    if (after) params.set('cursor', JSON.stringify(after));
    busy = true; const token = ++generation; controls(); closeDetails(); status('Consultando o histórico…', 'pending');
    try {
      const d = await request(`${BASE}?${params}`, new AbortController()); if (closed || token !== generation) return;
      page(d, f, after); current = { data: d, filters: f, chain }; render();
      status(d.items.length ? 'Histórico disponível. Ordenação por data comercial decrescente.' : 'Nenhum registro encontrado para os filtros aplicados.', 'success');
    } catch (error) { if (!closed && token === generation) status(`${errorText(error)} Os resultados anteriores foram preservados.`, 'error'); }
    finally { if (token === generation) { busy = false; controls(); } }
  }
  function detailPairs(d, selected) {
    const imported = selected.origin === 'imported';
    if (!exact(d, [...common, 'origin', 'id', ...(imported ? ['line_number', 'occurrence', 'original'] : ['operation'])]) || d.origin !== selected.origin || d.id !== selected.id) invalid(); envelope(d);
    const o = imported ? d.original : d.operation;
    if (imported) {
      if (d.line_number !== Number(selected.id.slice(65)) || !Number.isSafeInteger(d.occurrence) || d.occurrence < 1 || d.occurrence > SOURCE_ROWS || !exact(o, originalKeys) || !Object.values(o).every(v => typeof v === 'string') || !text(o.po_id)) invalid();
      if (!sameDecimal(o.quantity, String(selected.quantity))) invalid();
    } else if (!exact(o, operationKeys) || o.id !== selected.id || !uuid(o.idempotency_key) || !timestamp(o.recorded_at) || o.quantity !== selected.quantity) invalid();
    for (const k of ['order_date', 'item', 'supplier_id', 'business_unit']) if (o[k] !== selected[k]) invalid();
    if (!sameDecimal(o.unit_price, selected.unit_price) || !sameDecimal(o.line_total, selected.line_total)) invalid();
    const pairs = [['Origem', originLabel(d.origin)], ['Identificador', d.id], ['Data comercial', dateLabel(o.order_date)], ['Material', o.item], ['Fornecedor (identificador)', o.supplier_id], ['Unidade de negócio', o.business_unit], ['Quantidade', numberLabel(selected.quantity)], ['Preço unitário da fonte', money(o.unit_price)], ['Valor total da fonte', money(o.line_total)]];
    if (imported) pairs.push(['Pedido (PO)', o.po_id], ['Linha da fonte', d.line_number], ['Ocorrência', d.occurrence], ['Categoria', o.category], ['Fornecedor (nome)', o.supplier_name], ['País do fornecedor', o.supplier_country], ['Entrega prevista', dateLabel(o.promised_delivery_date)], ['Entrega efetiva', dateLabel(o.actual_delivery_date)], ['Condição de pagamento', o.payment_terms], ['Sob contrato (fonte)', o.on_contract], ['Rejeição de qualidade (fonte)', o.quality_rejected]);
    else pairs.push(['Data de cadastro (UTC)', o.recorded_at], ['Chave de idempotência', o.idempotency_key]);
    return pairs;
  }
  async function details(selected) {
    if (busy || closed) return; closeDetails(); const token = detailVersion; detailController = new AbortController();
    el.details.hidden = false; el['detail-status'].textContent = 'Consultando detalhes…'; el.details.focus();
    try {
      const d = await request(`${BASE}/${selected.origin}/${encodeURIComponent(selected.id)}`, detailController);
      if (closed || token !== detailVersion) return;
      for (const [label, value] of detailPairs(d, selected)) {
        const div = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = label; dd.textContent = String(value); div.appendChild(dt); div.appendChild(dd); el['detail-values'].appendChild(div);
      }
      el['detail-status'].textContent = `Detalhes da compra ${originLabel(selected.origin).toLowerCase()}. Nenhuma análise foi executada.`;
    } catch (error) { if (!closed && token === detailVersion) el['detail-status'].textContent = errorText(error); }
  }
  function changed() { if (current && dirty()) status('Filtros alterados. Consulte para aplicá-los; os resultados exibidos ainda usam os filtros anteriores.'); controls(); }
  el.load.addEventListener('click', () => load()); el.more.addEventListener('click', () => load('next')); el.previous.addEventListener('click', () => load('previous'));
  el.clear.addEventListener('click', () => { for (const k of fields) el[k.replaceAll('_', '-')].value = k === 'origin' ? 'all' : ''; changed(); });
  for (const k of fields) { const input = el[k.replaceAll('_', '-')]; input.addEventListener('input', changed); input.addEventListener('change', changed); }
  el.close.addEventListener('click', () => { closeDetails(); el.load.focus(); });
  window.addEventListener('pagehide', () => { closed = true; generation++; busy = false; closeDetails(); for (const c of controllers) c.abort(); controls(); });
  window.addEventListener('pageshow', () => { closed = false; controls(); });
  controls();
})();
