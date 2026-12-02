import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function setup(pathname = '/', hash = '') {
  const ids = ['overview', 'purchases', 'history', 'procurement'];
  const elements = Object.fromEntries([...ids.map(n => `navigation-${n}`), 'overview', 'procurement-history', 'conteudo', 'screen-title', 'sidebar', 'menu-toggle'].map(id => {
    const attributes = new Map<string, string>();
    const listeners = new Map<string, (e?: unknown) => void>();
    return [id, { hidden: false, textContent: '', attributes, listeners, focus: vi.fn(),
      setAttribute: (k: string, v: string) => attributes.set(k, v),
      removeAttribute: (k: string) => attributes.delete(k),
      getAttribute: (k: string) => attributes.get(k),
      addEventListener: (k: string, fn: () => void) => listeners.set(k, fn) }];
  }));
  const location = { pathname, hash, replace: vi.fn() };
  const listeners = new Map<string, (e?: unknown) => void>();
  const events: unknown[] = [];
  const media = { matches: true, addEventListener: (name: string, fn: () => void) => listeners.set('media:' + name, fn) };
  const fetch = vi.fn(() => { throw new Error('Navigation cannot initiate requests'); });
  runInNewContext(readFileSync(new URL('./public/navigation.js', import.meta.url), 'utf8'), {
    document: { getElementById: (id: string) => elements[id],
      addEventListener: (k: string, fn: () => void) => listeners.set(k, fn),
      dispatchEvent: (e: unknown) => events.push(e) },
    window: { location, addEventListener: (k: string, fn: () => void) => listeners.set(k, fn),
      matchMedia: () => media },
    CustomEvent: class { constructor(public type: string, public options: unknown) {} }, fetch,
    get sessionStorage(): never { throw new Error('Navigation cannot change purchase submissions'); },
  });
  return { elements, location, listeners, fetch, events, media };
}

it.each([['', 'overview'], ['#visao-geral', 'overview'], ['#invoice', 'overview'], ['#interpretacao', 'overview'], ['#historico', 'history'], ['#unknown', 'overview']])('opens the requested screen %s', (hash, active) => {
  const s = setup('/', hash);
  expect(s.elements[`navigation-${active}`].attributes.get('aria-current')).toBe('page');
  const screen = { overview: 'overview', history: 'procurement-history' }[active]!;
  for (const id of ['overview', 'procurement-history']) expect(s.elements[id].hidden).toBe(id !== screen);
  expect(s.fetch).not.toHaveBeenCalled();
});

it('switches screens without replacing their state, and supports back/forward', () => {
  const s = setup(); const formScreen = s.elements['procurement-history'];
  formScreen.textContent = 'preserved history view';
  for (const hash of ['#historico', '#visao-geral', '#historico', '#visao-geral', '#historico']) {
    s.location.hash = hash; s.listeners.get('hashchange')!();
  }
  expect(s.elements['procurement-history']).toBe(formScreen);
  expect(formScreen.textContent).toBe('preserved history view');
  expect(s.elements['procurement-history'].hidden).toBe(false);
  expect(formScreen.focus).toHaveBeenCalled();
  expect(s.fetch).not.toHaveBeenCalled();
});

it.each(['/demo/procurement-v2', '/demo/procurement-v2/'])('marks the independent historical page %s', path => {
  const s = setup(path);
  expect(s.elements['navigation-procurement'].attributes.get('aria-current')).toBe('page');
  expect(s.elements['screen-title'].textContent).toBe('Análise de risco');
});

it('opens the mobile menu and returns focus on Escape', () => {
  const s = setup(); const toggle = s.elements['menu-toggle'];
  expect(s.elements.sidebar.hidden).toBe(true);
  toggle.listeners.get('click')!();
  expect(toggle.attributes.get('aria-expanded')).toBe('true');
  expect(s.elements.sidebar.hidden).toBe(false);
  expect(s.elements['navigation-overview'].focus).toHaveBeenCalled();
  s.listeners.get('keydown')!({ key: 'Escape' });
  expect(s.elements.sidebar.hidden).toBe(true);
  expect(toggle.focus).toHaveBeenCalled();
});

it('announces the overview after deferred scripts are ready, without running analysis', () => {
  const s = setup(); s.listeners.get('DOMContentLoaded')!();
  expect(s.events).toContainEqual({ type: 'dashboard:view', options: { detail: { view: 'overview' } } });
  expect(s.fetch).not.toHaveBeenCalled();
});

it('keeps the current screen when using the skip link', () => {
  const s = setup('/', '#historico');
  s.location.hash = '#conteudo'; s.listeners.get('hashchange')!();
  expect(s.elements['procurement-history'].hidden).toBe(false);
  expect(s.elements.overview.hidden).toBe(true);
});
it('closes the mobile menu when choosing the already active screen', () => {
  const s = setup('/demo/procurement-new');
  s.elements['menu-toggle'].listeners.get('click')!();
  s.elements['navigation-purchases'].listeners.get('click')!();
  expect(s.elements.sidebar.hidden).toBe(true);
  expect(s.elements.conteudo.focus).toHaveBeenCalled();
});

it('redirects old P4 bookmarks without submitting or analyzing anything', () => {
  const s = setup('/', '#compras');
  expect(s.location.replace).toHaveBeenCalledExactlyOnceWith('/demo/procurement-new');
  expect(s.fetch).not.toHaveBeenCalled();
  expect(s.events).toEqual([]);
});

it.each(['/demo/procurement-new', '/demo/procurement-new/'])('identifies the new purchase page %s', path => {
  const s = setup(path);
  expect(s.elements['navigation-purchases'].attributes.get('aria-current')).toBe('page');
  expect(s.elements['navigation-procurement'].attributes.has('aria-current')).toBe(false);
  expect(s.elements['screen-title'].textContent).toBe('Nova compra');
  expect(s.fetch).not.toHaveBeenCalled();
});

it('preserves native navigation to another page', () => {
  const s = setup();
  const preventDefault = vi.fn();
  s.elements['navigation-purchases'].listeners.get('click')!({ preventDefault });
  expect(preventDefault).not.toHaveBeenCalled();
  expect(s.fetch).not.toHaveBeenCalled();
});

it('keeps legacy markup inert and excludes legacy scripts from the dashboard', () => {
  const html = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  const legacy = html.match(/<template id="legacy-dashboard">([\s\S]*?)<\/template>/);
  expect(legacy).not.toBeNull();
  expect(legacy![1]).toContain('id="invoice-screen"');
  expect(legacy![1]).toContain('id="purchase-form"');
  const active = html.replace(legacy![0], '');
  expect(active).not.toMatch(/id="(?:invoice-screen|purchase-form|purchase-save)"/);
  expect(html).not.toMatch(/<script\b[^>]*src="\/demo\/assets\/(?:app|purchase)\.js"/);
  expect(active).toContain('src="/demo/assets/navigation.js"');
  expect(active).toContain('Indicadores de compras');
  expect(active).toContain('src="/demo/assets/procurement-dashboard.js"');
  expect(active).toContain('id="proc-dashboard-refresh"');
  expect(active).toContain('id="proc-dashboard-total"');
  expect(active).not.toContain('Indicadores do Dashboard indispon\u00edveis');
  expect(active).toContain('id="proc-history-load"');
  for (const file of ['index.html', 'procurement/index.html', 'procurement-entry/index.html']) {
    const page = readFileSync(new URL('./public/' + file, import.meta.url), 'utf8');
    const nav = page.match(/<nav class="module-nav"[\s\S]*?<\/nav>/)![0];
    expect(nav).not.toMatch(/Invoice|Supplier|P4|Análise de faturas|Nova operação Procurement/);
    for (const href of ['/#visao-geral', '/demo/procurement-new', '/#historico', '/demo/procurement-v2']) {
      expect(nav).toContain('href="' + href + '"');
    }
  }
});
it('keeps the sidebar visible on desktop and closes it when returning to mobile', () => {
  const s = setup();
  s.media.matches = false;
  s.listeners.get('media:change')!();
  expect(s.elements.sidebar.hidden).toBe(false);
  expect(s.elements['menu-toggle'].attributes.get('aria-expanded')).toBe('false');
  s.media.matches = true;
  s.listeners.get('media:change')!();
  expect(s.elements.sidebar.hidden).toBe(true);
  expect(s.fetch).not.toHaveBeenCalled();
});
