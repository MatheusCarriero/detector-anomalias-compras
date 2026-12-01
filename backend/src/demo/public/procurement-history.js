/* Read-only registered operations; never requests dataset history or inference. */
(() => {
  'use strict';
  const BASE = '/demo/procurement-integrated/operations';
  const CONTRACT = 'procurement-integrated/1.0';
  const ids = ['load', 'more', 'search', 'status', 'count', 'rows', 'details', 'detail-status', 'detail-values', 'close'];
  const el = Object.fromEntries(ids.map(id => [id, document.getElementById(`proc-history-${id}`)]));
  let rows = [], cursor = null, busy = false, closed = false, detailVersion = 0, generation = 0;
  const consumed = new Set(), controllers = new Set();
  let detailController;
  const invalid = () => { throw Error('INVALID_RESPONSE'); };
  const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
    && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const uuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
  const timestamp = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)
    && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
  const text = v => typeof v === 'string' && v.length > 0 && v.length <= 200 && v.trim() === v && !/[\x00-\x1f\x7f]/.test(v);
  const keys = ['id', 'idempotency_key', 'order_date', 'item', 'supplier_id', 'business_unit', 'quantity', 'unit_price', 'line_total', 'recorded_at'];
  function operation(v) {
    if (!exact(v, keys) || !uuid(v.id) || !uuid(v.idempotency_key) || !timestamp(v.recorded_at)
      || !text(v.item) || !text(v.business_unit) || typeof v.supplier_id !== 'string' || !/^SUP-\d{3}$/.test(v.supplier_id)
      || typeof v.order_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.order_date) || v.order_date < '2023-01-01' || v.order_date > '2026-06-30'
      || !Number.isFinite(Date.parse(v.order_date)) || new Date(v.order_date).toISOString().slice(0, 10) !== v.order_date
      || !Number.isSafeInteger(v.quantity) || v.quantity < 1 || v.quantity > 1000000
      || typeof v.unit_price !== 'string' || !/^(0|[1-9]\d{0,8})(\.\d{1,6})?$/.test(v.unit_price) || !/[1-9]/.test(v.unit_price)
      || typeof v.line_total !== 'string' || !/^\d{1,15}(\.\d{1,6})?$/.test(v.line_total)) invalid();
    const micros = value => { const [whole, fraction = ''] = value.split('.'); return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0')); };
    if (micros(v.unit_price) * BigInt(v.quantity) !== micros(v.line_total)) invalid();
    return v;
  }
  const older = (a, b) => a.recorded_at < b.recorded_at || (a.recorded_at === b.recorded_at && a.id < b.id);
  const cursorKey = c => `${c.recorded_at}/${c.id}`;
  function page(d, after, previous) {
    if (!exact(d, ['contract', 'items', 'next_cursor']) || d.contract !== CONTRACT || !Array.isArray(d.items) || d.items.length > 20) invalid();
    const seen = new Set(previous.map(r => r.id)), seenKeys = new Set(previous.map(r => r.idempotency_key));
    let prior = after;
    for (const raw of d.items) {
      const r = operation(raw);
      if (seen.has(r.id) || seenKeys.has(r.idempotency_key) || (prior && !older(r, prior))) invalid();
      seen.add(r.id); seenKeys.add(r.idempotency_key); prior = r;
    }
    const c = d.next_cursor, last = d.items.at(-1);
    if (c !== null && (!exact(c, ['recorded_at', 'id']) || !timestamp(c.recorded_at) || !uuid(c.id)
      || d.items.length !== 20 || c.id !== last.id || c.recorded_at !== last.recorded_at || consumed.has(cursorKey(c)))) invalid();
    return d;
  }
  function status(words, state = '') { el.status.textContent = words; el.status.setAttribute('data-state', state); }
  function controls() {
    el.load.disabled = busy; el.more.disabled = busy || !cursor;
    el.load.textContent = busy ? 'Consultando…' : 'Consultar / atualizar';
    el.rows.setAttribute('aria-busy', String(busy));
  }
  const dateLabel = value => value.split('-').reverse().join('/');
  const money = value => value.replace('.', ','); // Keep every decimal; currency is unknown.
  function render() {
    const query = el.search.value.trim().toLocaleLowerCase('pt-BR');
    const visible = rows.filter(r => [r.item, r.supplier_id, r.business_unit].some(v => v.toLocaleLowerCase('pt-BR').includes(query)));
    el.rows.replaceChildren();
    for (const r of visible) {
      const tr = document.createElement('tr');
      for (const value of [dateLabel(r.order_date), r.item, r.supplier_id, r.business_unit, String(r.quantity), money(r.unit_price), money(r.line_total)]) {
        const td = document.createElement('td'); td.textContent = value; tr.appendChild(td);
      }
      const td = document.createElement('td'), button = document.createElement('button');
      button.type = 'button'; button.className = 'purchase-secondary'; button.textContent = 'Ver detalhes';
      button.setAttribute('aria-label', `Ver detalhes de ${r.item}, operação ${r.id}`);
      button.addEventListener('click', () => details(r)); td.appendChild(button); tr.appendChild(td); el.rows.appendChild(tr);
    }
    el.count.textContent = `${visible.length} exibidas de ${rows.length} compras carregadas nesta consulta. ${query && !visible.length ? 'Nenhuma correspondência entre os registros carregados.' : ''}`;
  }
  async function request(path, controller) {
    controllers.add(controller); const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetch(path, { method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal });
      if (response.status !== 200) throw Error('COMMUNICATION');
      let data; try { data = await response.json(); } catch { invalid(); }
      if (data?.contract !== CONTRACT) invalid(); return data;
    } finally { clearTimeout(timer); controllers.delete(controller); }
  }
  function errorText(error) { return error.message === 'INVALID_RESPONSE' ? 'Resposta inválida do serviço.' : 'Não foi possível comunicar com a API local.'; }
  function closeDetails() { detailVersion += 1; detailController?.abort(); el.details.hidden = true; el['detail-values'].replaceChildren(); }
  async function load(more) {
    if (busy || closed || (more && !cursor)) return;
    busy = true; const token = generation; controls(); closeDetails();
    status(more ? 'Carregando mais compras…' : 'Consultando a primeira página; os registros anteriores serão preservados se houver falha.', 'pending');
    const after = more ? cursor : null;
    const params = new URLSearchParams({ limit: '20' });
    if (after) { params.set('after_recorded_at', after.recorded_at); params.set('after_id', after.id); }
    try {
      const d = await request(`${BASE}?${params}`, new AbortController());
      if (closed || token !== generation) return;
      // A refresh starts a new cursor chain only after a valid first page is received.
      const oldConsumed = [...consumed]; if (!more) consumed.clear();
      try { page(d, after, more ? rows : []); } catch (error) { for (const c of oldConsumed) consumed.add(c); throw error; }
      if (after) consumed.add(cursorKey(after));
      rows = more ? [...rows, ...d.items] : d.items; cursor = d.next_cursor;
      render(); status(rows.length ? 'Histórico disponível. Ordem de cadastro retornada pela API preservada.' : 'Nenhuma compra cadastrada encontrada.', 'success');
    } catch (error) { if (!closed && token === generation) status(`${errorText(error)} Os registros carregados foram preservados. Tente novamente por ação explícita.`, 'error'); }
    finally { busy = false; if (!closed) controls(); }
  }
  async function details(selected) {
    if (busy || closed) return;
    closeDetails(); const token = detailVersion; detailController = new AbortController();
    el.details.hidden = false; el['detail-status'].textContent = 'Consultando detalhes…'; el.details.focus();
    try {
      const d = await request(`${BASE}/${selected.id}`, detailController);
      if (closed || token !== detailVersion) return;
      if (!exact(d, ['contract', 'operation'])) invalid();
      const r = operation(d.operation);
      if (keys.some(k => r[k] !== selected[k])) invalid();
      for (const [label, value] of [['Identificador', r.id], ['Data comercial', dateLabel(r.order_date)], ['Material', r.item], ['Fornecedor (identificador)', r.supplier_id],
        ['Unidade de negócio', r.business_unit], ['Quantidade', r.quantity], ['Preço unitário da fonte', money(r.unit_price)], ['Valor total da fonte', money(r.line_total)], ['Data de cadastro (UTC)', r.recorded_at]]) {
        const div = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = label; dd.textContent = String(value); div.appendChild(dt); div.appendChild(dd); el['detail-values'].appendChild(div);
      }
      el['detail-status'].textContent = 'Detalhes da compra cadastrada. Nenhuma análise foi executada.';
    } catch (error) { if (!closed && token === detailVersion) el['detail-status'].textContent = errorText(error); }
  }
  el.load.addEventListener('click', () => load(false)); el.more.addEventListener('click', () => load(true));
  el.search.addEventListener('input', render); el.close.addEventListener('click', () => { closeDetails(); el.load.focus(); });
  window.addEventListener('pagehide', () => { closed = true; generation += 1; closeDetails(); for (const c of controllers) c.abort(); });
  window.addEventListener('pageshow', () => { closed = false; controls(); });
  controls();
})();
