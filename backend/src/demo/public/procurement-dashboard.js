(() => {
  'use strict';
  const SOURCE = 'fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21';
  const get = id => document.getElementById(`proc-dashboard-${id}`);
  const refresh = get('refresh');
  if (!refresh) return;
  const status = get('status');
  const format = n => n.toLocaleString('pt-BR');
  const validCount = n => Number.isSafeInteger(n) && n >= 0;
  const exact = (v, keys) => v && typeof v === 'object'
    && !Array.isArray(v) && Object.keys(v).length === keys.length
    && keys.every(k => Object.hasOwn(v, k));

  let controller;
  let generation = 0;
  let loaded = false;

  function validate(d) {
    if (!exact(d,['contract','origin','source_sha256','purchases','analyses'])
      || d.contract !== 'procurement-dashboard/1.0'
      || d.origin !== 'synthetic'
      || d.source_sha256 !== SOURCE) throw Error();
    const p = d.purchases, a = d.analyses;
    if (!exact(p,['total','imported','registered'])
      || !exact(a,['total','imported','registered','available','unavailable','distinct_operations'])
      || ![...Object.values(p),...Object.values(a)].every(validCount)
      || p.imported !== 47128
      || p.total !== p.imported + p.registered
      || a.total !== a.imported + a.registered
      || a.total !== a.available + a.unavailable
      || a.distinct_operations > Math.min(a.total,p.total)
      || (a.total === 0) !== (a.distinct_operations === 0)
      || (a.registered > 0 && p.registered === 0)) throw Error();
    return d;
  }

  function render(d) {
    const p = d.purchases, a = d.analyses;
    const values = {
      total:p.total, imported:p.imported, registered:p.registered,
      analyses:a.total, distinct:a.distinct_operations,
      available:a.available, unavailable:a.unavailable,
      'analysis-imported':a.imported,
      'analysis-registered':a.registered
    };
    for (const [key,value] of Object.entries(values))
      get(key).textContent = format(value);
    get('bar-imported').value = a.total ? a.imported/a.total*100 : 0;
    get('bar-registered').value = a.total ? a.registered/a.total*100 : 0;
  }

  async function load() {
    if (controller) return;
    const token = ++generation;
    controller = new AbortController();
    const current = controller;
    refresh.disabled = true;
    status.textContent = 'Consultando indicadores\u2026';
    const timer = setTimeout(() => current.abort(), 15000);
    try {
      const response = await fetch('/demo/procurement-integrated/dashboard', {
        method:'GET', cache:'no-store', credentials:'omit',
        redirect:'error', signal:current.signal
      });
      if (response.status !== 200) throw Error();
      const data = validate(await response.json());
      if (token !== generation || current.signal.aborted) return;
      render(data);
      loaded = true;
      status.textContent = 'Indicadores atualizados.';
    } catch {
      if (token === generation) status.textContent = loaded
        ? 'Falha na consulta. Os indicadores anteriores foram preservados.'
        : 'Indicadores indispon\u00edveis. Tente atualizar novamente.';
    } finally {
      clearTimeout(timer);
      if (token === generation) {
        controller = undefined;
        refresh.disabled = false;
      }
    }
  }

  function cancel() {
    generation++;
    controller?.abort();
    controller = undefined;
    refresh.disabled = false;
  }

  refresh.addEventListener('click',load);
  document.addEventListener('dashboard:view',event => {
    if (event.detail?.view === 'overview') void load();
    else cancel();
  });
  window.addEventListener('pagehide',cancel);
})();
