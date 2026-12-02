/* Separate retrospective Procurement flow. Never submits a P4 purchase. */
(() => {
  'use strict';
  const CONTRACT = 'procurement-integrated/1.0';
  const SOURCE = 'fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21';
  const BASE = '/demo/procurement-integrated';
  const STORAGE = 'procurement-integrated.pending.v1';
  const FEATURES = ['price_to_item_median_90d', 'quantity_to_item_median_90d', 'item_price_relative_iqr_90d', 'supplier_item_lines_90d', 'business_unit_lines_90d'];
  const ids = ['catalog-status', 'catalog-retry', 'operation-form', 'operation-fields', 'item', 'supplier', 'business-unit', 'order-date', 'quantity', 'unit-price',
    'save', 'recover', 'new-operation', 'save-status', 'submission-key', 'receipt-empty', 'receipt', 'analysis-panel', 'history', 'analyze', 'analysis-status',
    'result', 'score', 'indicator', 'indicator-context', 'model-details', 'feature-result', 'feature-window', 'feature-support', 'features', 'item-statistics', 'history-result', 'history-summary', 'history-caption', 'history-rows'];
  const el = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
  let catalog = null; let pending = null; let confirmed = null; let busy = false; let conflict = false; let storageBlocked = false; let generation = 0; let closed = false;
  const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
  const text = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value
    && !Array.from(value).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
  const price = value => typeof value === 'string' && /^(0|[1-9]\d{0,8})(\.\d{1,6})?$/.test(value) && /[1-9]/.test(value);
  const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '2023-01-01' && value <= '2026-06-30'
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  const payloadKeys = ['contract', 'idempotency_key', 'order_date', 'item', 'supplier_id', 'business_unit', 'quantity', 'unit_price'];
  function validPayload(p) {
    return exact(p, payloadKeys) && p.contract === CONTRACT && uuid(p.idempotency_key) && date(p.order_date) && text(p.item) && text(p.business_unit)
      && typeof p.supplier_id === 'string' && /^SUP-\d{3}$/.test(p.supplier_id) && Number.isSafeInteger(p.quantity) && p.quantity >= 1 && p.quantity <= 1000000 && price(p.unit_price);
  }
  function moneyTotal(p) {
    const [whole, frac = ''] = p.unit_price.split('.'); const scale = 10n ** BigInt(frac.length);
    const total = (BigInt(whole) * scale + BigInt(frac || '0')) * BigInt(p.quantity);
    return frac ? `${total / scale}.${(total % scale).toString().padStart(frac.length, '0')}` : total.toString();
  }
  const normalizeMoney = value => value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
  function receipt(value) {
    const keys = ['id', 'recorded_at', ...payloadKeys.filter(k => k !== 'contract'), 'line_total'];
    if (!exact(value, keys) || !uuid(value.id) || typeof value.recorded_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.recorded_at)
      || !Number.isFinite(Date.parse(value.recorded_at)) || new Date(value.recorded_at).toISOString() !== value.recorded_at) throw Error('INVALID_RESPONSE');
    const p = Object.fromEntries(payloadKeys.map(k => [k, k === 'contract' ? CONTRACT : value[k]]));
    if (!validPayload(p) || !pending || payloadKeys.some(k => p[k] !== pending[k]) || typeof value.line_total !== 'string' || !/^\d+(\.\d+)?$/.test(value.line_total)
      || normalizeMoney(value.line_total) !== normalizeMoney(moneyTotal(p))) throw Error('INVALID_RESPONSE');
    return value;
  }
  function message(target, words, state = '') { el[target].textContent = words; el[target].setAttribute('data-state', state); }
  function controls() {
    el['operation-fields'].disabled = busy || !catalog || !!pending || storageBlocked;
    el.save.disabled = busy || !catalog || !!confirmed || conflict || storageBlocked;
    el.save.textContent = busy && !confirmed ? 'Aguarde…' : confirmed ? 'Cadastro confirmado' : pending ? 'Reenviar o mesmo conteúdo' : 'Salvar operação sintética';
    el.recover.disabled = busy || !pending || !!confirmed || storageBlocked;
    el['new-operation'].disabled = busy || !confirmed || storageBlocked;
    el.analyze.disabled = busy || !confirmed; el.history.disabled = busy || !confirmed;
    el['catalog-retry'].disabled = busy;
    el['analysis-panel'].setAttribute('aria-busy', String(busy && !!confirmed));
    el['submission-key'].textContent = pending ? `Chave de idempotência: ${pending.idempotency_key}` : '';
  }
  function appendDetails(target, entries) {
    target.replaceChildren();
    for (const [label, value] of entries) {
      const wrap = document.createElement('div'); const term = document.createElement('dt'); const data = document.createElement('dd');
      term.textContent = label; data.textContent = String(value); wrap.appendChild(term); wrap.appendChild(data); target.appendChild(wrap);
    }
  }
  function confirm(value) {
    confirmed = receipt(value); conflict = false; generation += 1;
    el['receipt-empty'].hidden = true; el.receipt.hidden = false;
    appendDetails(el.receipt, [['Identificador', confirmed.id], ['Data comercial', confirmed.order_date], ['Material', confirmed.item], ['Fornecedor', confirmed.supplier_id],
      ['Unidade de negócio', confirmed.business_unit], ['Quantidade', confirmed.quantity], ['Preço unitário da fonte', confirmed.unit_price], ['Total da fonte', confirmed.line_total],
      ['Registrada em (UTC)', confirmed.recorded_at]]);
    message('save-status', 'Operação cadastrada com sucesso. O recibo permanece preservado mesmo se a análise falhar.', 'success');
  }
  const knownErrors = {
    PROC_CONFLICT: 'A chave identifica outro conteúdo. Não foi criada uma segunda operação; preserve a chave para investigação.',
    PROC_NOT_FOUND: 'A operação ainda não foi localizada. Você pode reenviar explicitamente o mesmo conteúdo e a mesma chave.',
    PROC_SOURCE_UNAVAILABLE: 'A fonte histórica não está publicada. A implantação e a importação controlada precisam ser concluídas.',
    PROC_INVALID: 'Dados recusados. Confira o período retrospectivo, o catálogo e os valores.',
    PROC_BUSY: 'Há outra análise em andamento. Aguarde e tente novamente por ação explícita.',
    PROC_ANALYSIS_TIMEOUT: 'A análise excedeu o prazo. Seu cadastro continua preservado.',
    PROC_ANALYSIS_UNAVAILABLE: 'A análise está indisponível. Verifique o ambiente Python isolado e o artefato autorizado.',
  };
  function errorMessage(error) { return knownErrors[error.message] || 'Não foi possível confirmar a resposta do serviço. Preserve a chave e consulte o envio antes de tentar novamente.'; }
  async function request(path, method = 'GET', body) {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const headers = method === 'POST' ? { 'Content-Type': 'application/json', 'X-P4-Local': 'p4-purchase/1.0' } : {};
      const response = await fetch(BASE + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal });
      const data = await response.json();
      if (!data || data.contract !== CONTRACT) throw Error('INVALID_RESPONSE');
      if (!response.ok) throw Error(typeof data.error?.code === 'string' && Object.hasOwn(knownErrors, data.error.code) ? data.error.code : 'REQUEST_FAILED');
      return { data, status: response.status };
    } finally { clearTimeout(timer); }
  }
  function options(target, entries, placeholder) {
    target.replaceChildren();
    for (const [value, label] of [['', placeholder], ...entries]) {
      const option = document.createElement('option'); option.value = value; option.textContent = label; target.appendChild(option);
    }
    target.value = '';
  }
  function suppliers() {
    const item = catalog?.items.find(i => i.item === el.item.value);
    options(el.supplier, (item?.suppliers || []).map(s => [s.supplier_id, `${s.supplier_name} (${s.supplier_id})`]), 'Selecione um fornecedor');
  }
  function fillPending() {
    if (!pending) return;
    el.item.value = pending.item; suppliers(); el.supplier.value = pending.supplier_id; el['business-unit'].value = pending.business_unit;
    el['order-date'].value = pending.order_date; el.quantity.value = String(pending.quantity); el['unit-price'].value = pending.unit_price;
  }
  async function loadCatalog() {
    if (busy || closed) return; busy = true; controls(); const token = generation;
    message('catalog-status', 'Carregando catálogo importado…');
    try {
      const { data: d, status } = await request('/catalog');
      if (closed || token !== generation) return;
      if (status !== 200 || d.source_sha256 !== SOURCE || d.published !== true || d.origin !== 'synthetic' || d.monetary_unit !== 'unspecified_source_unit'
        || d.start_date !== '2023-01-01' || d.end_date !== '2026-06-30' || !Array.isArray(d.items) || !d.items.length || d.items.length > 50
        || !Array.isArray(d.business_units) || !d.business_units.length || d.business_units.some(v => !text(v))
        || d.items.some(i => !text(i.item) || !Array.isArray(i.suppliers) || !i.suppliers.length || i.suppliers.some(s => !/^SUP-\d{3}$/.test(s.supplier_id) || !text(s.supplier_name)))
        || new Set(d.items.map(i => i.item)).size !== d.items.length) throw Error('INVALID_RESPONSE');
      catalog = d; options(el.item, d.items.map(i => [i.item, i.item]), 'Selecione um material');
      options(el['business-unit'], d.business_units.map(v => [v, v]), 'Selecione uma unidade'); suppliers(); fillPending();
      message('catalog-status', 'Catálogo publicado disponível. Os fornecedores são específicos de cada material.', 'success');
    } catch (error) { if (!closed && token === generation) message('catalog-status', errorMessage(error), 'error'); }
    finally { busy = false; if (!closed) controls(); }
  }
  function newPayload() {
    if (!/^[1-9]\d{0,6}$/.test(el.quantity.value)) throw Error('PROC_INVALID');
    const p = { contract: CONTRACT, idempotency_key: crypto.randomUUID(), order_date: el['order-date'].value,
      item: el.item.value, supplier_id: el.supplier.value, business_unit: el['business-unit'].value, quantity: Number(el.quantity.value), unit_price: el['unit-price'].value };
    if (!validPayload(p) || !catalog.items.some(i => i.item === p.item && i.suppliers.some(s => s.supplier_id === p.supplier_id)) || !catalog.business_units.includes(p.business_unit)) throw Error('PROC_INVALID');
    const encoded = JSON.stringify(p); sessionStorage.setItem(STORAGE, encoded);
    if (sessionStorage.getItem(STORAGE) !== encoded) throw Error('STORAGE');
    return Object.freeze(p);
  }
  async function save(event) {
    event.preventDefault(); if (busy || confirmed || conflict || !catalog || storageBlocked || closed) return;
    try { if (!pending) pending = newPayload(); }
    catch (error) { message('save-status', error.message === 'PROC_INVALID' ? errorMessage(error) : 'Não foi possível preservar a chave nesta aba. Nenhum envio foi iniciado.', 'error'); return; }
    busy = true; controls(); el.save.textContent = 'Cadastrando…'; const token = generation;
    message('save-status', 'Enviando uma única operação. Não feche esta aba durante a confirmação.', 'pending');
    try {
      const { data, status } = await request('/operations', 'POST', pending);
      if (closed || token !== generation) return;
      if (![200, 201].includes(status) || data.outcome !== (status === 201 ? 'created' : 'replay')) throw Error('INVALID_RESPONSE');
      confirm(data.operation);
    } catch (error) {
      if (!closed && token === generation) { conflict = error.message === 'PROC_CONFLICT'; message('save-status', errorMessage(error), 'error'); }
    } finally { busy = false; if (!closed) controls(); }
  }
  async function recover() {
    if (busy || !pending || confirmed || storageBlocked || closed) return;
    busy = true; controls(); const token = generation; message('save-status', 'Consultando somente a chave já preservada…', 'pending');
    try {
      const { data, status } = await request(`/operations/by-key/${pending.idempotency_key}`);
      if (closed || token !== generation) return;
      if (status !== 200) throw Error('INVALID_RESPONSE'); confirm(data.operation);
    } catch (error) { if (!closed && token === generation) message('save-status', errorMessage(error), 'error'); }
    finally { busy = false; if (!closed) controls(); }
  }
  const reasonLabels = { partial_window: 'janela histórica inicial incompleta', insufficient_history: 'menos de 20 referências para uma estatística necessária',
    zero_iqr: 'dispersão IQR igual a zero', zero_denominator: 'referência com denominador zero', missing_history: 'histórico ausente' };
  function validIndicator(indicator, analysisStatus, model) {
    if (!exact(indicator, ['label', 'value', 'scale', 'method', 'status', 'reason', 'interpretation', 'reference'])
      || indicator.label !== 'Indicador de risco estimado (0–100)' || indicator.scale !== '0-100'
      || indicator.method !== 'empirical_midrank_percentile' || typeof indicator.interpretation !== 'string') return false;
    if (indicator.status === 'available') {
      const reference = indicator.reference;
      return analysisStatus === 'available' && typeof indicator.value === 'number' && Number.isFinite(indicator.value)
        && indicator.value >= 0 && indicator.value <= 100 && indicator.reason === null
        && exact(reference, ['calibration_id', 'period_start', 'period_end_exclusive', 'sample_count',
          'blind_holdout', 'previously_explored', 'source_sha256', 'model_sha256'])
        && reference.calibration_id === 'procurement_v2_if_validation_2025_percentile_v1'
        && reference.period_start === '2025-01-01' && reference.period_end_exclusive === '2026-01-01'
        && Number.isSafeInteger(reference.sample_count) && reference.sample_count >= 1000
        && reference.blind_holdout === false && reference.previously_explored === true
        && reference.source_sha256 === SOURCE && reference.model_sha256 === model?.sha256;
    }
    return indicator.status === 'unavailable' && indicator.value === null && indicator.reference === null
      && ['analysis_unavailable', 'reference_unavailable'].includes(indicator.reason)
      && (analysisStatus === 'unavailable' ? indicator.reason === 'analysis_unavailable' : indicator.reason === 'reference_unavailable');
  }
  function renderAnalysis(d) {
    if (d.operation_id !== confirmed.id || d.action !== 'analyze' || d.source_sha256 !== SOURCE || d.origin !== 'synthetic' || d.retrospective !== true
      || !['available', 'unavailable'].includes(d.status) || JSON.stringify(d.feature_names) !== JSON.stringify(FEATURES)
      || d.window?.end !== confirmed.order_date || d.window?.end_exclusive !== true || typeof d.window.start !== 'string'
      || !Number.isSafeInteger(d.support?.window) || d.support.window < 0 || !Number.isSafeInteger(d.support.item) || d.support.item < 0
      || !validIndicator(d.indicator, d.status, d.model)) throw Error('INVALID_RESPONSE');
    if (d.status === 'available' && (!Array.isArray(d.values) || d.values.length !== 5 || d.values.some(v => typeof v !== 'number' || !Number.isFinite(v))
      || typeof d.score !== 'number' || !Number.isFinite(d.score) || typeof d.model?.id !== 'string' || !/^[a-f0-9]{64}$/.test(d.model.sha256))) throw Error('INVALID_RESPONSE');
    if (d.status === 'unavailable' && (d.score !== null || d.values !== null || d.model !== null || !d.unavailability || typeof d.unavailability !== 'object')) throw Error('INVALID_RESPONSE');
    el['feature-result'].hidden = false; el.features.replaceChildren();
    el['feature-window'].textContent = `Janela: ${d.window.start} até ${d.window.end}, sem incluir a data da operação. Fonte histórica sintética.`;
    el['feature-support'].textContent = `${d.support.window} linhas históricas na janela; ${d.support.item} do material. Mínimo de 20 referências para estatísticas do material.`;
    for (let i = 0; i < FEATURES.length; i += 1) {
      const row = document.createElement('tr');
      for (const value of [FEATURES[i], d.values ? String(d.values[i]) : 'Indisponível']) { const cell = document.createElement('td'); cell.textContent = value; row.appendChild(cell); }
      el.features.appendChild(row);
    }
    const stats = d.diagnostics?.item?.unit_price;
    appendDetails(el['item-statistics'], stats ? [['Mediana histórica do preço', stats.median], ['IQR do preço', stats.iqr], ['MAD do preço', stats.mad]] : [['Estatísticas do material', 'Indisponíveis']]);
    if (d.status === 'available') {
      el.result.hidden = false; el.score.textContent = String(d.score);
      if (d.indicator.status === 'available') {
        el.indicator.textContent = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(d.indicator.value) + ' / 100';
        const reference = d.indicator.reference;
        el['indicator-context'].textContent = 'Percentil relativo a ' + reference.sample_count.toLocaleString('pt-BR')
          + ' scores elegíveis de 2025. A referência já foi explorada na EDA e não é um holdout cego. Não representa probabilidade de fraude.';
      } else {
        el.indicator.textContent = 'Indisponível';
        el['indicator-context'].textContent = 'O score bruto foi calculado, mas a distribuição de referência não pôde ser validada. Nenhum percentil foi inventado.';
      }
      appendDetails(el['model-details'], [['Modelo', d.model.id], ['SHA-256 do modelo', d.model.sha256], ['SHA-256 do histórico consultado', d.history_sha256], ['Snapshot (UTC)', d.snapshot_at]]);
      message('analysis-status', 'Análise retrospectiva concluída e armazenada sobre fonte sintética. O indicador é um percentil estatístico, não uma probabilidade ou decisão automática.', 'success');
    } else {
      el.result.hidden = true; const reasons = [...new Set(FEATURES.map(f => d.unavailability[f]).filter(Boolean))];
      message('analysis-status', `Análise indisponível: ${reasons.map(r => reasonLabels[r] || 'referência estatística indisponível').join('; ')}. Nenhum score foi calculado. Resultado armazenado.`, 'pending');
    }
  }
  function renderHistory(d) {
    if (d.source_sha256 !== SOURCE || d.source_count !== 47128 || d.published !== true || d.operation?.id !== confirmed.id
      || !Array.isArray(d.history) || d.history.length !== d.history_count || d.history.length > 47128 || d.window?.end !== confirmed.order_date
      || typeof d.window.start !== 'string' || d.history.some(r => !r.original || r.original.order_date < d.window.start || r.original.order_date >= confirmed.order_date)) throw Error('INVALID_RESPONSE');
    el['history-result'].hidden = false; el['history-rows'].replaceChildren();
    const shown = d.history.slice(0, 50);
    el['history-summary'].textContent = `Snapshot ${d.snapshot_at}. Janela [${d.window.start}, ${d.window.end}): ${d.history_count} linhas da fonte. Novos cadastros são excluídos das referências.`;
    el['history-caption'].textContent = `Exibindo ${shown.length} de ${d.history_count} referências retornadas integralmente pela consulta. A tabela limita apenas a exibição a 50 linhas.`;
    for (const r of shown) {
      const row = document.createElement('tr');
      for (const value of [`${r.original.po_id} / ${r.occurrence}`, r.original.order_date, r.original.item, r.original.supplier_id, r.original.unit_price, r.original.quantity]) {
        const cell = document.createElement('td'); cell.textContent = String(value); row.appendChild(cell);
      }
      el['history-rows'].appendChild(row);
    }
    message('analysis-status', 'Histórico consultado. Nenhuma inferência foi executada nesta consulta.', 'success');
  }
  async function inspect(action) {
    if (busy || !confirmed || closed) return;
    busy = true; controls(); const token = generation; const id = confirmed.id;
    if (action === 'analysis') { el.result.hidden = true; el['feature-result'].hidden = true; }
    message('analysis-status', action === 'analysis' ? 'Preparando features e solicitando análise…' : 'Consultando histórico anterior à data comercial…', 'pending');
    try {
      const { data, status } = await request(`/operations/${id}/${action}`, action === 'analysis' ? 'POST' : 'GET', action === 'analysis' ? {} : undefined);
      if (closed || token !== generation || confirmed?.id !== id) return;
      if (status !== 200) throw Error('INVALID_RESPONSE');
      if (action === 'analysis') renderAnalysis(data); else renderHistory(data);
    } catch (error) { if (!closed && token === generation) message('analysis-status', `${errorMessage(error)} O recibo do cadastro não foi alterado.${action === 'analysis' ? ' Gravação não confirmada; consulte a última análise no histórico antes de repetir.' : ''}`, 'error'); }
    finally { busy = false; if (!closed) controls(); }
  }
  el.item.addEventListener('change', () => { if (!pending && !busy) suppliers(); });
  el['operation-form'].addEventListener('submit', save); el.recover.addEventListener('click', recover);
  el['catalog-retry'].addEventListener('click', loadCatalog);
  el.history.addEventListener('click', () => inspect('history')); el.analyze.addEventListener('click', () => inspect('analysis'));
  el['new-operation'].addEventListener('click', () => {
    if (busy || !confirmed || closed) return;
    try { sessionStorage.removeItem(STORAGE); if (sessionStorage.getItem(STORAGE) !== null) throw Error(); }
    catch { message('save-status', 'Não foi possível liberar a chave desta aba. O recibo foi preservado.', 'error'); return; }
    pending = null; confirmed = null; conflict = false; generation += 1; el['operation-form'].reset(); suppliers();
    for (const id of ['receipt', 'result', 'feature-result', 'history-result']) el[id].hidden = true;
    el['receipt-empty'].hidden = false; message('save-status', 'Preencha uma nova operação. Nenhum envio foi iniciado.');
    message('analysis-status', 'A análise só acontece após seu clique.'); controls(); el.item.focus();
  });
  window.addEventListener('pagehide', () => { closed = true; generation += 1; });
  window.addEventListener('pageshow', () => {
    if (!closed) return;
    closed = false; busy = false; generation += 1; controls();
    if (pending && !confirmed) message('save-status', 'Envio preservado. Consulte a chave antes de reenviar; nada foi repetido automaticamente.', 'pending');
  });
  try {
    const saved = sessionStorage.getItem(STORAGE);
    if (saved !== null) {
      const p = JSON.parse(saved); if (!validPayload(p)) throw Error(); pending = Object.freeze(p);
      message('save-status', 'Existe um envio preservado nesta aba. Consulte a chave antes de reenviar; nenhuma requisição foi repetida automaticamente.', 'pending');
    }
  } catch { storageBlocked = true; message('save-status', 'A chave preservada não pôde ser validada. Nenhum cadastro será enviado; confira o armazenamento desta aba.', 'error'); }
  controls(); void loadCatalog();
})();
