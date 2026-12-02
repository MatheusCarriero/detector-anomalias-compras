import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const CONTRACT = 'procurement-unified-history/1.0';
const SOURCE = 'fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21';
const BASE = '/demo/procurement-integrated/history';
const common = { contract: CONTRACT, source_sha256: SOURCE, source_origin: 'synthetic', monetary_unit: 'unspecified_source_unit' };
const filters = (overrides: Record<string, string | null> = {}) => ({ origin: 'all', date_from: null, date_to: null, item: null, supplier_id: null, business_unit: null, search: null, ...overrides });
const uuid = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const line = (n: number, origin = 'imported') => ({ origin, id: origin === 'imported' ? `${SOURCE}:${String(n).padStart(5, '0')}` : uuid(n), order_date: '2026-06-30', item: 'PCB Assembly', supplier_id: 'SUP-023', business_unit: 'Corporate', quantity: 3, unit_price: origin === 'imported' ? '0.123456789' : '0.10', line_total: origin === 'imported' ? '0.370370367' : '0.30' });
const first = () => [...Array.from({length: 5}, (_, i) => line(5 - i, 'registered')), ...Array.from({length: 15}, (_, i) => line(47128 - i))];
const second = () => Array.from({length: 20}, (_, i) => line(47113 - i));
const cursor = (r: ReturnType<typeof line>, f = filters()) => ({ contract: CONTRACT, source_sha256: SOURCE, filters: f, order_date: r.order_date, origin: r.origin, id: r.id });
const page = (items = first(), f = filters(), counts = {total: 47133, imported: 47128, registered: 5}, next = items.length === 20 && counts.total > 20 ? cursor(items[19], f) : null) => ({...common, filters: f, counts, items, next_cursor: next});
const empty = (f = filters({search: 'missing'})) => page([], f, {total:0, imported:0, registered:0});
function detail(r: ReturnType<typeof line>) {
  if (r.origin === 'registered') { const {origin: _origin, ...op} = r; return {...common, origin:r.origin, id:r.id, operation:{...op, recorded_at:'2026-12-01T03:32:43.954Z', idempotency_key:uuid(999)}}; }
  const {id: _id, origin: _origin, ...o} = r;
  return {...common, origin:r.origin, id:r.id, line_number:Number(r.id.slice(65)), occurrence:1, original:{...o, quantity:String(o.quantity), po_id:'PO-001', promised_delivery_date:'2026-07-05', actual_delivery_date:'', supplier_name:'Supplier', supplier_country:'Germany', category:'Electronics', payment_terms:'Net 45', on_contract:'True', quality_rejected:'False'}};
}
const response = (data: unknown, status = 200) => ({status, json: async () => data});
class Element {
  textContent = ''; value = ''; disabled = false; hidden = false; type = ''; className = '';
  children: Element[] = []; attributes = new Map<string,string>(); listeners = new Map<string,() => unknown>(); focus = vi.fn();
  set innerHTML(_value: string) { throw Error('Unsafe HTML'); }
  replaceChildren() { this.children=[]; this.textContent=''; }
  appendChild(child: Element) { this.children.push(child); }
  setAttribute(k:string,v:string) { this.attributes.set(k,v); }
  addEventListener(k:string,fn:()=>unknown) { this.listeners.set(k,fn); }
  async emit(k='click') { await this.listeners.get(k)?.(); }
}
const text = (e:Element):string => e.textContent + e.children.map(text).join(' ');
function setup() {
  const html=readFileSync(new URL('./public/index.html',import.meta.url),'utf8').split('<template id="legacy-dashboard">')[0];
  const elements=Object.fromEntries([...html.matchAll(/id="proc-history-([^"]+)"/g)].map(m=>[m[1],new Element()]));
  elements.origin.value='all'; elements.details.hidden=true;
  const fetch=vi.fn(); const events=new Map<string,()=>void>();
  runInNewContext(readFileSync(new URL('./public/procurement-history.js',import.meta.url),'utf8'),{document:{getElementById:(id:string)=>elements[id.replace('proc-history-','')],createElement:()=>new Element()},window:{addEventListener:(k:string,fn:()=>void)=>events.set(k,fn)},fetch,AbortController,URLSearchParams,setTimeout,clearTimeout});
  return {elements,fetch,events,detail:(row=0)=>elements.rows.children[row].children.at(-1)!.children[0].emit(),async load(data:unknown=page()){fetch.mockResolvedValueOnce(response(data));await elements.load.emit();},async filter(k:string,v:string){elements[k].value=v;await elements[k].emit('input');}};
}
beforeEach(()=>vi.useFakeTimers());
afterEach(()=>{expect(vi.getTimerCount()).toBe(0);vi.useRealTimers();});

it('waits for explicit action and only queries the unified local proxy',async()=>{const s=setup();expect(s.fetch).not.toHaveBeenCalled();await s.load();expect(s.fetch).toHaveBeenCalledExactlyOnceWith(`${BASE}?limit=20`,expect.objectContaining({method:'GET',credentials:'omit',redirect:'error',cache:'no-store'}));expect(s.elements.rows.children).toHaveLength(20);expect(text(s.elements.rows)).toContain('Importada');expect(text(s.elements.rows)).toContain('Cadastrada');expect(text(s.elements.rows)).toContain('0,370370367');expect(s.elements.count.textContent).toContain('47.133');});
it('requests next and previous pages without accumulating table rows',async()=>{const s=setup();await s.load();s.fetch.mockResolvedValueOnce(response(page(second())));await s.elements.more.emit();const url=new URL(s.fetch.mock.calls[1][0] as string,'http://127.0.0.1:3001');expect(JSON.parse(url.searchParams.get('cursor')!)).toEqual(cursor(first()[19]));expect(s.elements.rows.children).toHaveLength(20);expect(s.elements.count.textContent).toContain('Página 2');expect(s.elements.previous.disabled).toBe(false);s.fetch.mockResolvedValueOnce(response(page()));await s.elements.previous.emit();expect(s.fetch.mock.calls[2][0]).toBe(`${BASE}?limit=20`);expect(s.elements.count.textContent).toContain('Página 1');expect(s.elements.previous.disabled).toBe(true);});
it('applies global search on the server and resets pagination',async()=>{const s=setup();await s.load();await s.filter('search','PCB & %');expect(s.fetch).toHaveBeenCalledTimes(1);expect(s.elements.more.disabled).toBe(true);expect(s.elements.rows.children).toHaveLength(20);const f=filters({search:'PCB & %'});await s.load(empty(f));const u=new URL(s.fetch.mock.calls[1][0] as string,'http://127.0.0.1:3001');expect(u.searchParams.get('search')).toBe('PCB & %');expect(u.searchParams.has('cursor')).toBe(false);expect(s.elements.rows.children).toHaveLength(0);expect(s.elements.count.textContent).toContain('0 registros');});
it('combines all filters and clears them only on explicit action',async()=>{const s=setup();const f=filters({origin:'registered',date_from:'2026-06-30',date_to:'2026-06-30',item:'PCB Assembly',supplier_id:'SUP-023',business_unit:'Corporate',search:'PCB'});for(const [k,v] of Object.entries(f))await s.filter(k.replaceAll('_','-'),v!);await s.load(page([line(1,'registered')],f,{total:1,imported:0,registered:1}));const u=new URL(s.fetch.mock.calls[0][0] as string,'http://127.0.0.1:3001');for(const [k,v] of Object.entries(f))expect(u.searchParams.get(k)).toBe(v);await s.elements.clear.emit();expect(s.fetch).toHaveBeenCalledTimes(1);expect(s.elements.origin.value).toBe('all');expect(s.elements.search.value).toBe('');await s.load();expect(s.fetch.mock.calls[1][0]).toBe(`${BASE}?limit=20`);});
it.each([['supplier-id','wrong'],['date-from','2025-02-30'],['search','a'.repeat(201)],['origin','unknown']])('rejects invalid filter %s before HTTP',async(k,v)=>{const s=setup();await s.filter(k,v);await s.elements.load.emit();expect(s.fetch).not.toHaveBeenCalled();expect(s.elements.status.textContent).toContain('Filtros inválidos');});
it('rejects inverted dates before HTTP',async()=>{const s=setup();await s.filter('date-from','2026-01-01');await s.filter('date-to','2025-12-31');await s.elements.load.emit();expect(s.fetch).not.toHaveBeenCalled();});
it.each([
  {...page(),contract:'procurement-integrated/1.0'}, {...page(),source_sha256:'0'.repeat(64)}, {...page(),monetary_unit:'BRL'},
  {...page(),counts:{total:0,imported:0,registered:0},items:[],next_cursor:null},
  {...page(),counts:{total:47134,imported:47128,registered:5}}, {...page(),filters:filters({search:'other'})},
  {...page(),items:[...first().slice(0,19),first()[0]]}, {...page(),items:[...first()].reverse()},
  {...page(),items:[{...first()[0],line_total:'0.31'},...first().slice(1)]},
  {...page(),items:[{...first()[0],quantity:0},...first().slice(1)]},
  {...page(),items:[{...first()[0],order_date:'2026-02-30'},...first().slice(1)]},
  {...page(),next_cursor:cursor(first()[0])}, {...page(),next_cursor:null}, {...page(),unexpected:true},
])('rejects malformed response %# and preserves prior page',async data=>{const s=setup();await s.load();await s.load(data);expect(s.elements.status.textContent).toContain('Resposta inválida');expect(s.elements.rows.children).toHaveLength(20);});
it('rejects a repeated page and preserves cursor for retry',async()=>{const s=setup();await s.load();s.fetch.mockResolvedValueOnce(response(page()));await s.elements.more.emit();expect(s.elements.status.textContent).toContain('Resposta inválida');s.fetch.mockResolvedValueOnce(response(page(second())));await s.elements.more.emit();expect(s.fetch.mock.calls[1][0]).toBe(s.fetch.mock.calls[2][0]);expect(s.elements.count.textContent).toContain('Página 2');});
it('retains last valid page and applied filters on failure',async()=>{const s=setup();await s.load();await s.filter('search','test');s.fetch.mockRejectedValueOnce(Error('private database url'));await s.elements.load.emit();expect(s.elements.status.textContent).not.toContain('private');expect(s.elements.rows.children).toHaveLength(20);expect(s.elements.count.textContent).toContain('Filtros aplicados: Todas');expect(s.elements.more.disabled).toBe(true);await s.load(empty(filters({search:'test'})));expect(s.elements.rows.children).toHaveLength(0);});
it('blocks concurrent requests',async()=>{const s=setup();let finish!:(v:unknown)=>void;s.fetch.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));const pending=s.elements.load.emit();await s.elements.load.emit();await s.elements.more.emit();expect(s.fetch).toHaveBeenCalledTimes(1);finish(response(page()));await pending;expect(s.elements.load.disabled).toBe(false);});
it.each([0,5])('retrieves and renders both detail origins, as text only: row %s',async i=>{const s=setup();const rows=first();rows[i]={...rows[i],item:'<img src=x onerror=alert(1)>'};await s.load(page(rows));s.fetch.mockResolvedValueOnce(response(detail(rows[i])));await s.detail(i);expect(s.fetch.mock.calls[1][0]).toBe(`${BASE}/${rows[i].origin}/${encodeURIComponent(rows[i].id)}`);expect(text(s.elements['detail-values'])).toContain(rows[i].item);expect(text(s.elements['detail-values'])).toContain(rows[i].id);expect(s.elements['detail-status'].textContent).toContain('Nenhuma análise');expect(text(s.elements['detail-values'])).toContain(i===5?'PO-001':'Data de cadastro');for(const call of s.fetch.mock.calls)expect(call[1]).toMatchObject({method:'GET'});});
it('rejects mismatched details without changing the list',async()=>{const s=setup();await s.load();s.fetch.mockResolvedValueOnce(response(detail(first()[1])));await s.detail();expect(s.elements['detail-status'].textContent).toContain('Resposta inválida');expect(s.elements['detail-values'].children).toHaveLength(0);expect(s.elements.rows.children).toHaveLength(20);});
it('discards older details after selecting another row',async()=>{const s=setup();await s.load();let finish!:(v:unknown)=>void;s.fetch.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));const pending=s.detail();s.fetch.mockResolvedValueOnce(response(detail(first()[1])));await s.detail(1);expect((s.fetch.mock.calls[1][1] as {signal:AbortSignal}).signal.aborted).toBe(true);finish(response(detail(first()[0])));await pending;expect(text(s.elements['detail-values'])).toContain(first()[1].id);expect(text(s.elements['detail-values'])).not.toContain(first()[0].id);});
it('closing details invalidates late results',async()=>{const s=setup();await s.load();let finish!:(v:unknown)=>void;s.fetch.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));const pending=s.detail();await s.elements.close.emit();finish(response(detail(first()[0])));await pending;expect(s.elements.details.hidden).toBe(true);expect(s.elements['detail-values'].children).toHaveLength(0);});
it.each([403,404,500])('sanitizes HTTP %s errors',async code=>{const s=setup();s.fetch.mockResolvedValueOnce(response({secret:'private'},code));await s.elements.load.emit();expect(s.elements.status.textContent).toContain('comunicar');expect(s.elements.status.textContent).not.toContain('private');});
it('rejects malformed JSON',async()=>{const s=setup();s.fetch.mockResolvedValueOnce({status:200,json:async()=>{throw SyntaxError('private');}});await s.elements.load.emit();expect(s.elements.status.textContent).toContain('Resposta inválida');});
it('aborts a timed-out request and permits retry',async()=>{const s=setup();s.fetch.mockImplementationOnce((_url:string,o:{signal:AbortSignal})=>new Promise((_resolve,reject)=>o.signal.addEventListener('abort',()=>reject(Error('aborted')))));const pending=s.elements.load.emit();await vi.advanceTimersByTimeAsync(45000);await pending;expect(s.elements.load.disabled).toBe(false);expect(s.elements.status.textContent).toContain('comunicar');await s.load();expect(s.elements.rows.children).toHaveLength(20);});
it.each([false,true])('discards requests on pagehide even after restoration %s',async restore=>{const s=setup();let finish!:(v:unknown)=>void;s.fetch.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));const pending=s.elements.load.emit();s.events.get('pagehide')!();if(restore)s.events.get('pageshow')!();finish(response(page()));await pending;expect(s.elements.rows.children).toHaveLength(0);});

// Independent UI boundary tests. No Python process, database or real HTTP.
function analysisResult(r=first()[0]) {
  const names=['price_to_item_median_90d','quantity_to_item_median_90d','item_price_relative_iqr_90d','supplier_item_lines_90d','business_unit_lines_90d'];
  const stats={q1:0.1,median:0.1,q3:0.1,iqr:0,mad:0};
  const model={id:'procurement_v2_isolation_forest_p5_9_v1',sha256:'fa9f21654626307cf139574707fccae543d9f18ea6f6fa272b8c3053b34bc56d',metadata_sha256:'3a78f5014c24cbb3da3bf9e83955b6866b4d18d309fec50cf0efcb779f6a2ed1',score_convention:'-score_samples'};
  return {contract:'procurement-integrated/1.0',action:'analyze',status:'available',source_sha256:SOURCE,operation_id:r.id,feature_names:names,values:[1,1,0,20,20],window:{start:'2026-04-01',end:r.order_date,end_exclusive:true},coverage:{start_date:'2023-01-01',end_date:'2026-06-30',complete:true,status:'complete'},support:{window:20,item:20,supplier:20,supplier_item:20,business_unit:20},diagnostics:{item:{unit_price:stats,quantity:{...stats,q1:3,median:3,q3:3},line_total:{...stats,q1:0.3,median:0.3,q3:0.3}},supplier_item:{unit_price:stats}},unavailability:Object.fromEntries([...names,'price_iqr_distance_90d','total_to_item_median_90d','price_to_supplier_item_median_90d','supplier_lines_90d'].map(k=>[k,null as string|null])),model,score:0.5835436595600745,indicator:{label:'Indicador de risco estimado (0–100)',value:98.4237262811893,scale:'0-100',method:'empirical_midrank_percentile',status:'available',reason:null,interpretation:'Não representa probabilidade de fraude.',reference:{calibration_id:'procurement_v2_if_validation_2025_percentile_v1',period_start:'2025-01-01',period_end_exclusive:'2026-01-01',sample_count:13386,blind_holdout:false,previously_explored:true,source_sha256:SOURCE,model_sha256:model.sha256}},retrospective:true,origin:'synthetic',snapshot_at:'2026-12-01T04:00:00.000Z',history_count:20,history_sha256:'a'.repeat(64)};
}
async function selectedAnalysis(row=0) {const s=setup();await s.load();s.fetch.mockResolvedValueOnce(response(detail(first()[row])));await s.detail(row);return s;}
it('only analyzes a verified registered detail after explicit action',async()=>{const s=await selectedAnalysis();expect(s.fetch).toHaveBeenCalledTimes(2);expect(s.elements.analyze.disabled).toBe(false);expect(s.elements['analysis-panel'].hidden).toBe(false);s.fetch.mockResolvedValueOnce(response(analysisResult()));await s.elements.analyze.emit();expect(s.fetch.mock.calls[2][0]).toBe(`/demo/procurement-integrated/operations/${first()[0].id}/analysis`);expect(s.fetch.mock.calls[2][1]).toMatchObject({method:'POST',body:'{}',credentials:'omit',headers:{'Content-Type':'application/json','X-P4-Local':'p4-purchase/1.0'}});expect(text(s.elements['analysis-values'])).toContain('98,4');expect(text(s.elements['analysis-values'])).toContain('0,5835436595600745');expect(text(s.elements['analysis-values'])).toContain('01/04/2026');expect(s.elements['analysis-status'].textContent).toContain('Resultado armazenado');expect(s.elements.rows.children).toHaveLength(20);});
it('never analyzes an unverified detail',async()=>{const s=await selectedAnalysis(5);s.fetch.mockResolvedValueOnce(response(detail(first()[1])));await s.detail(0);await s.elements.analyze.emit();expect(s.fetch).toHaveBeenCalledTimes(3);expect(s.elements.analyze.disabled).toBe(true);expect(s.elements['analysis-panel'].hidden).toBe(true);});
it('preserves original score when calibration is unavailable',async()=>{const s=await selectedAnalysis();const d=analysisResult();s.fetch.mockResolvedValueOnce(response({...d,indicator:{...d.indicator,status:'unavailable',value:null,reason:'reference_unavailable',reference:null}}));await s.elements.analyze.emit();expect(text(s.elements['analysis-values'])).toContain('0,5835436595600745');expect(text(s.elements['analysis-values'])).not.toContain('98,4');expect(s.elements['analysis-status'].textContent).toContain('indicador indisponível');});
it('shows insufficient history without inventing a score or percentile',async()=>{const s=await selectedAnalysis();const d=analysisResult();s.fetch.mockResolvedValueOnce(response({...d,status:'unavailable',score:null,model:null,values:null,unavailability:{...d.unavailability,price_to_item_median_90d:'insufficient_history'},indicator:{...d.indicator,status:'unavailable',value:null,reason:'analysis_unavailable',reference:null}}));await s.elements.analyze.emit();expect(text(s.elements['analysis-values'])).toContain('Histórico insuficiente');expect(text(s.elements['analysis-values'])).not.toContain('98,4');expect(s.elements['analysis-status'].textContent).toContain('Nenhum score');});
it.each(['id','source','model','window','features','indicator','reference','support','score','extra'])('rejects malformed analysis %s',async kind=>{const s=await selectedAnalysis();const d=analysisResult();switch(kind){case 'id':d.operation_id=uuid(999);break;case 'source':d.source_sha256='0'.repeat(64);break;case 'model':d.model.sha256='0'.repeat(64);break;case 'window':d.window.start='2026-04-02';break;case 'features':d.feature_names.reverse();break;case 'indicator':d.indicator.value=101;break;case 'reference':d.indicator.reference.sample_count=1;break;case 'support':d.support.item=19;break;case 'score':d.score=Infinity;break;case 'extra':Object.assign(d,{private:'SECRET'});break;}s.fetch.mockResolvedValueOnce(response(d));await s.elements.analyze.emit();expect(s.elements['analysis-status'].textContent).toContain('Resposta inválida');expect(s.elements['analysis-values'].children).toHaveLength(0);expect(s.elements.rows.children).toHaveLength(20);});
it('prevents concurrent analysis clicks and allows retry after safe HTTP failure',async()=>{const s=await selectedAnalysis();let finish!:(v:unknown)=>void;s.fetch.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));const pending=s.elements.analyze.emit();await s.elements.analyze.emit();expect(s.fetch).toHaveBeenCalledTimes(3);finish(response({private:'SECRET'},503));await pending;expect(s.elements['analysis-status'].textContent).not.toContain('SECRET');expect(s.elements.analyze.disabled).toBe(false);s.fetch.mockResolvedValueOnce(response(analysisResult()));await s.elements.analyze.emit();expect(text(s.elements['analysis-values'])).toContain('98,4');});
it.each(['close','other','refresh','pagehide'])('discards pending analysis after %s',async action=>{const s=await selectedAnalysis();let finish!:(v:unknown)=>void;s.fetch.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));const pending=s.elements.analyze.emit();if(action==='close')await s.elements.close.emit();if(action==='other'){s.fetch.mockResolvedValueOnce(response(detail(first()[1])));await s.detail(1);}if(action==='refresh')await s.load();if(action==='pagehide'){s.events.get('pagehide')!();s.events.get('pageshow')!();}expect((s.fetch.mock.calls[2][1] as {signal:AbortSignal}).signal.aborted).toBe(true);finish(response(analysisResult()));await pending;expect(s.elements['analysis-values'].children).toHaveLength(0);});
it('aborts analysis on timeout without retrying automatically',async()=>{const s=await selectedAnalysis();s.fetch.mockImplementationOnce((_url:string,o:{signal:AbortSignal})=>new Promise((_resolve,reject)=>o.signal.addEventListener('abort',()=>reject(Error('aborted')))));const pending=s.elements.analyze.emit();await vi.advanceTimersByTimeAsync(45000);await pending;expect(s.fetch).toHaveBeenCalledTimes(3);expect(s.elements.analyze.disabled).toBe(false);expect(s.elements['analysis-status'].textContent).toContain('comunicar');});

// Imported analysis integration: the original history and registered tests remain.
function importedResult(r=first()[5]) {
  const start=new Date(r.order_date);start.setUTCDate(start.getUTCDate()-90);
  const d=analysisResult(r);
  return {...d,contract:'procurement-imported-analysis/1.0',action:'analyze-imported',operation_origin:'imported',window:{...d.window,start:start.toISOString().slice(0,10)}};
}
async function importedDay(day:string) {
  const s=setup();const r={...line(40863),order_date:day};const f=filters({origin:'imported',date_from:day,date_to:day});
  await s.filter('origin','imported');await s.filter('date-from',day);await s.filter('date-to',day);
  await s.load(page([r],f,{total:1,imported:1,registered:0}));s.fetch.mockResolvedValueOnce(response(detail(r)));await s.detail();return {s,r};
}
it.each(['2026-01-01','2026-03-11','2026-06-30'])('analyzes verified imported detail only on explicit action: %s',async day=>{
  const {s,r}=await importedDay(day);expect(s.fetch).toHaveBeenCalledTimes(2);expect(s.elements.analyze.disabled).toBe(false);expect(s.elements['analysis-panel'].hidden).toBe(false);
  s.fetch.mockResolvedValueOnce(response(importedResult(r)));await s.elements.analyze.emit();expect(s.fetch.mock.calls[2][0]).toBe(`${BASE}/imported/${encodeURIComponent(r.id)}/analysis`);
  expect(s.fetch.mock.calls[2][1]).toMatchObject({method:'POST',body:'{}',headers:{'Content-Type':'application/json','X-P4-Local':'p4-purchase/1.0'},credentials:'omit',redirect:'error',cache:'no-store'});
  expect(text(s.elements['analysis-values'])).toContain('98,4');expect(s.elements['analysis-status'].textContent).toContain('Resultado armazenado');
});
it.each(['2023-01-01','2024-12-31','2025-12-31'])('keeps older imported detail visible without inference: %s',async day=>{
  const {s}=await importedDay(day);expect(s.elements['detail-values'].children.length).toBeGreaterThan(0);expect(s.elements['analysis-panel'].hidden).toBe(true);expect(s.elements.analyze.disabled).toBe(true);expect(s.elements['detail-status'].textContent).toContain('01/01/2026');await s.elements.analyze.emit();expect(s.fetch).toHaveBeenCalledTimes(2);
});
it.each(['contract','action','origin','missingOrigin','id','source','window','model','score','indicator','reference','support','count','timestamp','hash','extra'])('rejects malformed imported analysis: %s',async kind=>{
  const s=await selectedAnalysis(5);const d=importedResult();
  switch(kind){case 'contract':d.contract='procurement-integrated/1.0';break;case 'action':d.action='analyze';break;case 'origin':d.operation_origin='registered';break;case 'missingOrigin':Reflect.deleteProperty(d,'operation_origin');break;case 'id':d.operation_id=first()[6].id;break;case 'source':d.source_sha256='0'.repeat(64);break;case 'window':d.window.start='2026-04-02';break;case 'model':d.model.sha256='0'.repeat(64);break;case 'score':d.score=Infinity;break;case 'indicator':d.indicator.value=101;break;case 'reference':d.indicator.reference.sample_count=1;break;case 'support':d.support.item=19;break;case 'count':d.history_count=47128;break;case 'timestamp':d.snapshot_at='invalid';break;case 'hash':d.history_sha256='bad';break;case 'extra':Object.assign(d,{private:'SECRET'});break;}
  s.fetch.mockResolvedValueOnce(response(d));await s.elements.analyze.emit();expect(s.elements['analysis-status'].textContent).toContain('Resposta inválida');expect(s.elements['analysis-values'].children).toHaveLength(0);
});
it('rejects imported contract for registered selection',async()=>{const s=await selectedAnalysis();s.fetch.mockResolvedValueOnce(response(importedResult(first()[0])));await s.elements.analyze.emit();expect(s.elements['analysis-status'].textContent).toContain('Resposta inválida');});
it('preserves imported score without calibration',async()=>{const s=await selectedAnalysis(5);const d=importedResult();s.fetch.mockResolvedValueOnce(response({...d,indicator:{...d.indicator,status:'unavailable',value:null,reason:'reference_unavailable',reference:null}}));await s.elements.analyze.emit();expect(text(s.elements['analysis-values'])).toContain('0,5835436595600745');expect(s.elements['analysis-status'].textContent).toContain('indicador indisponível');});
it('shows imported insufficient history without score',async()=>{const s=await selectedAnalysis(5);const d=importedResult();s.fetch.mockResolvedValueOnce(response({...d,status:'unavailable',score:null,values:null,model:null,unavailability:{...d.unavailability,price_to_item_median_90d:'insufficient_history'},indicator:{...d.indicator,status:'unavailable',value:null,reason:'analysis_unavailable',reference:null}}));await s.elements.analyze.emit();expect(text(s.elements['analysis-values'])).toContain('Histórico insuficiente');expect(s.elements['analysis-status'].textContent).toContain('Nenhum score');});
it('discards late imported analysis on registered selection',async()=>{const s=await selectedAnalysis(5);let finish!:(v:unknown)=>void;s.fetch.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));const pending=s.elements.analyze.emit();await s.elements.analyze.emit();expect(s.fetch).toHaveBeenCalledTimes(3);s.fetch.mockResolvedValueOnce(response(detail(first()[0])));await s.detail(0);expect((s.fetch.mock.calls[2][1] as {signal:AbortSignal}).signal.aborted).toBe(true);finish(response(importedResult()));await pending;expect(s.elements['analysis-values'].children).toHaveLength(0);expect(s.elements.analyze.disabled).toBe(false);});

function latestResult(row=0) {
  const r=first()[row], d=r.origin==='imported'?importedResult(r):analysisResult(r);
  return {contract:'procurement-analysis-results/1.0',origin:r.origin,operation_id:r.id,source_sha256:SOURCE,
    items:[{analysis_id:uuid(1234),recorded_at:'2026-12-02T02:00:00.000Z',response:d}]};
}
it.each([0,5])('retrieves saved analysis without POST for row %s',async row=>{
  const s=await selectedAnalysis(row),r=first()[row];expect(s.elements.latest.disabled).toBe(false);
  s.fetch.mockResolvedValueOnce(response(latestResult(row)));await s.elements.latest.emit();
  expect(s.fetch).toHaveBeenCalledTimes(3);
  expect(s.fetch.mock.calls[2][0]).toBe(`${BASE}/${r.origin}/${encodeURIComponent(r.id)}/analysis/latest`);
  expect(s.fetch.mock.calls[2][1]).toMatchObject({method:'GET',credentials:'omit',cache:'no-store'});
  expect(s.fetch.mock.calls[2][1]).not.toHaveProperty('body');
  expect(text(s.elements['analysis-values'])).toContain('98,4');
  expect(text(s.elements['analysis-values'])).toContain('2026-12-02T02:00:00.000Z');
  expect(s.elements['analysis-status'].textContent).toContain('sem nova inferência');
});
it('shows empty saved history without triggering inference',async()=>{
  const s=await selectedAnalysis();s.fetch.mockResolvedValueOnce(response({...latestResult(),items:[]}));await s.elements.latest.emit();
  expect(s.fetch).toHaveBeenCalledTimes(3);expect(s.elements['analysis-status'].textContent).toContain('Nenhuma análise salva');
  expect(s.elements['analysis-values'].children).toHaveLength(0);
});
it.each(['id','time','origin','rows'])('rejects malformed saved result: %s',async kind=>{
  const s=await selectedAnalysis(),d=latestResult();
  if(kind==='id')d.items[0].analysis_id='invalid';if(kind==='time')d.items[0].recorded_at='2023-01-01T00:00:00.000Z';
  if(kind==='origin')d.origin='imported';if(kind==='rows')d.items.push(d.items[0]);
  s.fetch.mockResolvedValueOnce(response(d));await s.elements.latest.emit();expect(s.elements['analysis-status'].textContent).toContain('Resposta inválida');
  expect(s.elements['analysis-values'].children).toHaveLength(0);
});
it('blocks simultaneous inference and discards a late saved response on selection change',async()=>{
  const s=await selectedAnalysis();let finish!:(v:unknown)=>void;s.fetch.mockImplementationOnce(()=>new Promise(r=>{finish=r;}));
  const pending=s.elements.latest.emit();await s.elements.analyze.emit();expect(s.fetch).toHaveBeenCalledTimes(3);
  s.fetch.mockResolvedValueOnce(response(detail(first()[5])));await s.detail(5);
  expect((s.fetch.mock.calls[2][1] as {signal:AbortSignal}).signal.aborted).toBe(true);
  finish(response(latestResult()));await pending;expect(s.elements['analysis-values'].children).toHaveLength(0);
});
it('keeps saved analysis unavailable for ineligible imported periods',async()=>{
  const {s}=await importedDay('2025-12-31');expect(s.elements.latest.disabled).toBe(true);await s.elements.latest.emit();expect(s.fetch).toHaveBeenCalledTimes(2);
});

