import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PrismaService } from '../prisma/prisma.service.js';
import { ProcurementRepository } from './procurement.repository.js';
import type { ImportedSnapshot } from './procurement.repository.js';
import { ProcurementPython } from './procurement-python.js';
import { ProcurementController } from './procurement.controller.js';
import { ProcurementIntegratedProxy, procurementRoute } from '../demo/procurement-integrated-proxy.js';
import { analysisFixture } from '../../test/fixtures/procurement-integrated.js';

const SOURCE = 'fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21';
const ID = `${SOURCE}:47128`;
const LEGACY = 'procurement-integrated/1.0';
const PATH = `/procurement/history/imported/${ID}/analysis`;
const DEMO = `/demo/procurement-integrated/history/imported/${ID}/analysis`;
const err = (code: string) => ({ok:false,error:{code}});
function fixture() {
  const old = analysisFixture();
  const history = old.snapshot.history.map(h=>({...h, original:{...h.original,order_date:h.original.order_date.replace('2025','2026')}}));
  const snapshot: ImportedSnapshot = {
    contract:'procurement-imported-snapshot/1.0',origin:'imported',source_sha256:SOURCE,source_count:47128,published:true,
    snapshot_at:'2026-12-01T20:00:00.000Z',history,history_count:history.length,
    window:{start:'2025-10-25',end:'2026-01-23'},operation:{id:ID,line_number:47128,occurrence:1,
      original:{...history[0].original,po_id:'SYNTH-CURRENT',order_date:'2026-01-23',unit_price:'60.00',line_total:'180.00'}}
  };
  const result = {...old.result,contract:'procurement-imported-analysis/1.0',action:'analyze-imported',operation_origin:'imported',operation_id:ID,
    snapshot_at:snapshot.snapshot_at,window:{...snapshot.window,end_exclusive:true},
    history_sha256:createHash('sha256').update(JSON.stringify(history,['line_number','occurrence','original',...Object.keys(history[0].original)].sort())).digest('hex')};
  return {snapshot,result};
}
function unavailableFixture() {
  const f=fixture(); f.snapshot.history=[]; f.snapshot.history_count=0;
  const result={...f.result,status:'unavailable',score:null,model:null,values:null,history_count:0,
    history_sha256:createHash('sha256').update('[]').digest('hex'),
    support:{window:0,item:0,supplier:0,supplier_item:0,business_unit:0},
    diagnostics:{item:{unit_price:null,quantity:null,line_total:null},supplier_item:{unit_price:null}},
    unavailability:{...f.result.unavailability,price_to_item_median_90d:'insufficient_history',price_iqr_distance_90d:'insufficient_history',
      item_price_relative_iqr_90d:'insufficient_history',quantity_to_item_median_90d:'insufficient_history',
      total_to_item_median_90d:'insufficient_history',price_to_supplier_item_median_90d:'insufficient_history'},
    indicator:{...f.result.indicator,status:'unavailable',value:null,reason:'analysis_unavailable',reference:null}};
  return {snapshot:f.snapshot,result};
}
function noReference() {
  const f=fixture();return {...f,result:{...f.result,indicator:{...f.result.indicator,status:'unavailable',value:null,reason:'reference_unavailable',reference:null}}};
}
function mutate<T>(value:T, path:(string|number)[], replacement:unknown): T {
  const copy=structuredClone(value); let parent=copy as unknown as Record<string|number,unknown>;
  for(const key of path.slice(0,-1)) parent=parent[key] as Record<string|number,unknown>;
  parent[path[path.length-1]]=replacement;
  return copy;
}
function repository(result:unknown) {
  const raw=vi.fn().mockResolvedValue([{result}]);
  const transaction=vi.fn(async(work:(tx:unknown)=>Promise<unknown>,_access:string)=>work({$queryRaw:raw}));
  return {raw,transaction,repo:new ProcurementRepository({transaction} as unknown as PrismaService)};
}
const snapshotCases: {path:(string|number)[]; value:unknown}[] = [
  {path:['contract'],value:LEGACY},{path:['origin'],value:'registered'},{path:['source_sha256'],value:'0'.repeat(64)},
  {path:['source_count'],value:'47128'},{path:['published'],value:1},{path:['history_count'],value:19},
  {path:['snapshot_at'],value:'2026-02-30T00:00:00.000Z'},{path:['window','start'],value:'2025-10-26'},
  {path:['operation','id'],value:`${SOURCE}:47127`},{path:['operation','line_number'],value:47127},
  {path:['operation','occurrence'],value:47129},{path:['operation','occurrence'],value:true},
  {path:['operation','original','order_date'],value:'2025-12-31'},{path:['operation','original','order_date'],value:'2026-07-01'},
  {path:['operation','original','quantity'],value:'3.0'},{path:['operation','original','quantity'],value:'03'},
  {path:['operation','original','unit_price'],value:'060.00'},{path:['operation','original','line_total'],value:'180.0000000'},
  {path:['operation','original','line_total'],value:'179.99'},{path:['operation','original','supplier_id'],value:'SUP-1'},
  {path:['operation','original','supplier_name'],value:'x'.repeat(501)},{path:['operation','original','supplier_name'],value:'x\u0000y'},
  {path:['history',0,'line_number'],value:47128},{path:['history',1,'line_number'],value:1},
  {path:['history',1,'occurrence'],value:2},{path:['history',0,'original','order_date'],value:'2026-01-23'},
  {path:['history',0,'original','order_date'],value:'2025-10-24'},{path:['history',0,'original','order_date'],value:'2026-01-24'},
  {path:['history',0,'original','line_total'],value:'150.0000000'},{path:['history',0,'original','quality_rejected'],value:false},
];
describe('imported analysis repository',()=>{
  it('calls only the parameterized approved read function and retains the original row',async()=>{
    const {snapshot}=fixture(),f=repository(snapshot);
    expect(await f.repo.importedSnapshot(ID)).toEqual({ok:true,value:snapshot});
    expect(f.transaction.mock.calls[0][1]).toBe('read');
    expect(f.raw.mock.calls[0][0].sql).toBe('SELECT procurement.v1_imported_snapshot(?::text) AS result');
    expect(f.raw.mock.calls[0][0].values).toEqual([ID]);
  });
  it.each([null,42,'bad',`${SOURCE}:00000`,`${SOURCE}:47129`,`${SOURCE}:0001`,ID+'\n',`' OR 1=1 --`])('rejects invalid id %# before database access',async id=>{
    const f=repository(fixture().snapshot);expect(await f.repo.importedSnapshot(id)).toEqual(err('PROC_INVALID'));expect(f.transaction).not.toHaveBeenCalled();
  });
  it.each(snapshotCases)('rejects invalid snapshot $path',async({path,value})=>{
    const f=repository(mutate(fixture().snapshot,path,value));expect(await f.repo.importedSnapshot(ID)).toEqual(err('PROC_INTEGRITY'));
  });
  it('rejects extra keys and reversed history',async()=>{
    const {snapshot}=fixture();
    for(const value of [{...snapshot,secret:1},{...snapshot,history:[...snapshot.history].reverse()},mutate(snapshot,['history',0,'original'],{...snapshot.history[0].original,secret:'x'})]){
      expect(await repository(value).repo.importedSnapshot(ID)).toEqual(err('PROC_INTEGRITY'));
    }
  });
  it('permits original prices above the registered receipt cap and preserves occurrences',async()=>{
    const {snapshot}=fixture();snapshot.operation.original.unit_price='1000000000.123456';snapshot.operation.original.line_total='3000000000.370368';
    snapshot.operation.occurrence=3;
    snapshot.history[1].original={...snapshot.history[0].original};snapshot.history[1].occurrence=2;
    expect(await repository(snapshot).repo.importedSnapshot(ID)).toEqual({ok:true,value:snapshot});
  });
  it('does not reinterpret a missing record or failed transaction as valid data',async()=>{
    expect(await repository(null).repo.importedSnapshot(ID)).toEqual(err('PROC_NOT_FOUND'));
    const f=repository(fixture().snapshot);f.transaction.mockImplementationOnce(async work=>{await work({$queryRaw:f.raw});throw Error('private commit failure');});
    expect(await f.repo.importedSnapshot(ID)).toEqual(err('PROC_STORAGE'));
  });
  it.each([['22023','PROC_INVALID'],['55000','PROC_SOURCE_UNAVAILABLE'],['42501','PROC_PERMISSION'],['57014','PROC_BUSY']])('maps SQL state %s safely',async(state,code)=>{
    const f=repository(null);f.raw.mockRejectedValueOnce({code:'P2010',meta:{driverAdapterError:{cause:{originalCode:state}}}});
    expect(await f.repo.importedSnapshot(ID)).toEqual(err(code));
  });
});
function request(path=DEMO,options:Partial<Request>={}):Request {
  return {method:'POST',originalUrl:path,query:{},body:{},headers:{host:'127.0.0.1:3001','x-p4-local':'p4-purchase/1.0','content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'},...options} as Request;
}
describe('imported analysis controller',()=>{
  function controller(){const {snapshot,result}=fixture();const importedSnapshot=vi.fn().mockResolvedValue({ok:true,value:snapshot});
    const runImported=vi.fn().mockResolvedValue(result),run=vi.fn(),status=vi.fn();
    const saveAnalysis=vi.fn().mockResolvedValue({ok:true,value:result});
    return {snapshot,result,importedSnapshot,runImported,run,status,saveAnalysis,res:{status} as unknown as Response,
      instance:new ProcurementController({importedSnapshot,saveAnalysis} as unknown as ProcurementRepository,{runImported,run} as unknown as ProcurementPython)};}
  it('exposes only the dedicated POST and calls the imported runner',async()=>{
    const f=controller();expect(Reflect.getMetadata('path',ProcurementController.prototype.analyzeImported)).toBe('history/imported/:id/analysis');
    expect(Reflect.getMetadata('method',ProcurementController.prototype.analyzeImported)).toBe(RequestMethod.POST);
    expect(await f.instance.analyzeImported(ID,request(PATH),f.res)).toEqual(f.result);expect(f.status).toHaveBeenCalledWith(200);
    expect(f.importedSnapshot).toHaveBeenCalledWith(ID);expect(f.runImported).toHaveBeenCalledWith(f.snapshot);expect(f.run).not.toHaveBeenCalled();
    expect(f.saveAnalysis).toHaveBeenCalledWith('imported',ID,f.result);
  });
  it('does not report success when saving fails',async()=>{
    const f=controller();f.saveAnalysis.mockResolvedValueOnce(err('PROC_STORAGE'));
    await expect(f.instance.analyzeImported(ID,request(PATH),f.res)).rejects.toMatchObject({status:503});
    expect(f.status).not.toHaveBeenCalled();
  });
  it.each([null,undefined,[],{extra:1},'{}',42])('rejects nonempty or invalid body %#',async body=>{
    const f=controller();await expect(f.instance.analyzeImported(ID,request(PATH,{body}),f.res)).rejects.toThrow('PROC_INVALID');expect(f.importedSnapshot).not.toHaveBeenCalled();
  });
  it('rejects query parameters and does not infer if the repository rejects the period',async()=>{
    const f=controller();await expect(f.instance.analyzeImported(ID,request(PATH+'?x=1',{query:{x:'1'}}),f.res)).rejects.toBeDefined();expect(f.importedSnapshot).not.toHaveBeenCalled();
    f.importedSnapshot.mockResolvedValueOnce(err('PROC_INVALID'));await expect(f.instance.analyzeImported(ID,request(PATH),f.res)).rejects.toMatchObject({status:400});expect(f.runImported).not.toHaveBeenCalled();
  });
});
const childMock=vi.hoisted(()=>vi.fn());
vi.mock('node:child_process',()=>({execFile:childMock}));
const transport=vi.hoisted(()=>vi.fn());
vi.mock('node:http',async importOriginal=>({...await importOriginal<typeof import('node:http')>(),request:transport}));
const resultCases:{path:(string|number)[];value:unknown}[]=[
  {path:['contract'],value:LEGACY},{path:['action'],value:'analyze'},{path:['operation_origin'],value:'registered'},{path:['origin'],value:'imported'},
  {path:['operation_id'],value:`${SOURCE}:47127`},{path:['source_sha256'],value:'0'.repeat(64)}, {path:['status'],value:['available']},
  {path:['snapshot_at'],value:'2026-02-30T00:00:00.000Z'},{path:['history_sha256'],value:'invalid'},{path:['history_count'],value:47128},
  {path:['window','start'],value:'2025-10-26'},{path:['window','end'],value:'2025-12-31'},{path:['window','end_exclusive'],value:false},
  {path:['coverage','status'],value:'partial_window'},{path:['feature_names',0],value:'unknown'},{path:['values',0],value:'1.2'},
  {path:['score'],value:null},{path:['support','window'],value:19},{path:['support','item'],value:19},
  {path:['diagnostics','item','unit_price','median'],value:-1},{path:['unavailability','price_to_item_median_90d'],value:'invalid'},
  {path:['model','sha256'],value:'0'.repeat(64)},{path:['indicator','value'],value:101},{path:['indicator','reference','sample_count'],value:13385},
  {path:['indicator','reference','blind_holdout'],value:true},{path:['indicator','reference','model_sha256'],value:'0'.repeat(64)}
];
describe('imported Python execution (mocked child)',()=>{
  let service:ProcurementPython;
  let child:EventEmitter & {stdin:EventEmitter & {end:ReturnType<typeof vi.fn>};kill:ReturnType<typeof vi.fn>};
  let done:(error:Error|null,stdout:string,stderr:string)=>void;
  beforeEach(()=>{service=new ProcurementPython();child=Object.assign(new EventEmitter(),{stdin:Object.assign(new EventEmitter(),{end:vi.fn()}),kill:vi.fn()});
    childMock.mockReset().mockImplementation((_exe,_args,_options,callback:typeof done)=>{done=callback;return child;});});
  afterEach(()=>{service.onModuleDestroy();child.emit('close');vi.unstubAllEnvs();});
  function finish(value:unknown){done(null,JSON.stringify(value),'');child.emit('close');}
  it('shares the fixed isolated executor and mutual lock with registered analysis',async()=>{
    const f=fixture();vi.stubEnv('DATABASE_URL','PRIVATE');const p=service.runImported(f.snapshot);
    expect(JSON.parse(child.stdin.end.mock.calls[0][0])).toEqual({contract:LEGACY,action:'analyze-imported',snapshot:f.snapshot});
    expect(childMock.mock.calls[0][1].slice(0,4)).toEqual(['-I','-B','-X','utf8']);expect(childMock.mock.calls[0][2].env).not.toHaveProperty('DATABASE_URL');
    await expect(service.run(analysisFixture().snapshot)).rejects.toThrow('PROC_BUSY');finish(f.result);await expect(p).resolves.toEqual(f.result);
    const old=analysisFixture();const q=service.run(old.snapshot);await expect(service.runImported(f.snapshot)).rejects.toThrow('PROC_BUSY');finish(old.result);await expect(q).resolves.toEqual(old.result);
  });
  it.each(resultCases)('rejects incompatible Python response $path',async({path,value})=>{
    const f=fixture();const p=service.runImported(f.snapshot);finish(mutate(f.result,path,value));await expect(p).rejects.toThrow('PROC_ANALYSIS_INVALID');
  });
  it('preserves unavailable analyses and scores without a calibration reference',async()=>{
    for(const f of [unavailableFixture(),noReference()]){const p=service.runImported(f.snapshot);finish(f.result);await expect(p).resolves.toEqual(f.result);}
  });
  it('recomputes the hash and requires exact snapshot association',async()=>{
    const f=fixture();for(const changed of [{...f.result,history_sha256:'0'.repeat(64)},{...f.result,snapshot_at:'2026-12-01T20:00:01.000Z'}]){
      const p=service.runImported(f.snapshot);finish(changed);await expect(p).rejects.toThrow('PROC_ANALYSIS_INVALID');
    }
  });
});
function upstream(body:unknown,status=200){transport.mockImplementationOnce((_options:unknown,onResponse:(response:unknown)=>void)=>{
  const incoming=Object.assign(new EventEmitter(),{headers:{'content-type':'application/json'},statusCode:status,destroy:vi.fn()});
  return Object.assign(new EventEmitter(),{destroy:vi.fn(),end:vi.fn(()=>queueMicrotask(()=>{onResponse(incoming);incoming.emit('data',Buffer.from(JSON.stringify(body)));incoming.emit('end');}))});
});}
describe('imported analysis proxy (mocked HTTP)',()=>{
  let proxy:ProcurementIntegratedProxy;
  beforeEach(()=>{transport.mockReset();proxy=new ProcurementIntegratedProxy();});afterEach(()=>proxy.onModuleDestroy());
  it('forwards only the dedicated local POST with a fixed empty body and required header',async()=>{
    const f=fixture();upstream(f.result);expect(procurementRoute(request())).toEqual({path:PATH,method:'POST',body:'{}'});
    expect(await proxy.forward(request())).toEqual({status:200,body:f.result});
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({hostname:'127.0.0.1',port:3002,path:PATH,method:'POST',headers:expect.objectContaining({'X-P4-Local':'p4-purchase/1.0','Content-Length':2})}),expect.any(Function));
  });
  it('accepts encoded canonical identity',async()=>{const f=fixture();upstream(f.result);expect(await proxy.forward(request(DEMO.replace(ID,encodeURIComponent(ID))))).toEqual({status:200,body:f.result});});
  it.each(['GET','PUT','DELETE','PATCH','HEAD','OPTIONS'])('rejects method %s',method=>{expect(()=>proxy.forward(request(DEMO,{method}))).toThrow();expect(transport).not.toHaveBeenCalled();});
  it.each([DEMO+'?x=1',DEMO.replace(ID,'bad'),DEMO.replace(ID,`${SOURCE}:47129`),DEMO.replace('/imported/','/registered/'),DEMO.replace('/analysis',''),DEMO.replace(ID,'%ZZ')])('rejects invalid route %#',path=>{expect(()=>proxy.forward(request(path))).toThrow();expect(transport).not.toHaveBeenCalled();});
  it.each([{}, {host:'127.0.0.1:3001','content-type':'application/json'}, {host:'127.0.0.1:3001','x-p4-local':'p4-purchase/1.0','content-type':'text/plain'}, {host:'127.0.0.1:3001','x-p4-local':'p4-purchase/1.0','content-type':'application/json',origin:'https://example.com'}])('rejects unauthorized headers %#',headers=>{expect(()=>proxy.forward(request(DEMO,{headers}))).toThrow();expect(transport).not.toHaveBeenCalled();});
  it.each([null,[],{extra:1}])('rejects invalid body %#',body=>{expect(()=>proxy.forward(request(DEMO,{body}))).toThrow();expect(transport).not.toHaveBeenCalled();});
  it.each(resultCases)('rejects invalid upstream scientific response $path',async({path,value})=>{
    upstream(mutate(fixture().result,path,value));await expect(proxy.forward(request())).rejects.toMatchObject({status:502});
  });
  it('forwards unavailable analyses and available scores without manufacturing a percentile',async()=>{
    for(const f of [unavailableFixture(),noReference()]){upstream(f.result);expect(await proxy.forward(request())).toEqual({status:200,body:f.result});}
  });
  it('rejects extra fields and non-200 success responses',async()=>{
    upstream({...fixture().result,secret:'private'});await expect(proxy.forward(request())).rejects.toMatchObject({status:502});
    upstream(fixture().result,201);await expect(proxy.forward(request())).rejects.toMatchObject({status:502});
  });
  it('propagates sanitized period and missing-record errors',async()=>{
    for(const [code,status] of [['PROC_INVALID',400],['PROC_NOT_FOUND',404]] as const){upstream({contract:LEGACY,error:{code,message:'private database error'}},status);
      await expect(proxy.forward(request())).rejects.toMatchObject({status,response:expect.objectContaining({error:expect.objectContaining({code})})});}
  });
});
