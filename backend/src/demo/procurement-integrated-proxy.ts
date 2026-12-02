import { All, Controller, Get, Inject, Injectable, Req, Res, UseFilters } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import type { Request, Response } from 'express';
import { request as httpRequest } from 'node:http';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { fileURLToPath } from 'node:url';
import { checkLocalPurchaseRequest } from '../purchases/purchase-http.js';
import { PROCUREMENT_CONTRACT, object, prepareOperation, validUuid } from '../procurement/procurement-contract.js';
import { ProcurementHttpError, ProcurementHttpFilter } from '../procurement/procurement-http.js';
import { parseUnifiedQuery, unifiedIdentity, readUnifiedList, readUnifiedDetail } from '../procurement/procurement-unified-contract.js';
import { readProcurementOperation } from '../procurement/procurement.repository.js';
import { readDashboard } from '../procurement/procurement-dashboard.js';
import { readLatestAnalysis } from '../procurement/procurement-analysis-storage.js';
import { readImportedAnalysis } from '../procurement/procurement-python.js';

function invalid(): never { throw new ProcurementHttpError('PROC_INVALID'); }
export function procurementRoute(r: Request) {
  if (r.headers.host !== '127.0.0.1:3001' || (r.headers.origin !== undefined && r.headers.origin !== 'http://127.0.0.1:3001')) {
    throw new ProcurementHttpError('PROC_LOCAL_ONLY');
  }
  checkLocalPurchaseRequest({ method:r.method,body:r.body,socket:r.socket,headers:{...r.headers,host:'127.0.0.1:3002',
    ...(r.headers.origin===undefined?{}:{origin:'http://127.0.0.1:3002'})} } as Request);
  const u=new URL(r.originalUrl,'http://127.0.0.1:3001');
  if(u.origin!=='http://127.0.0.1:3001'||u.hash||!u.pathname.startsWith('/demo/procurement-integrated/')) invalid();
  const path=u.pathname.replace('/demo/procurement-integrated','/procurement');
  if(path==='/procurement/dashboard') {
    if(r.method!=='GET'||u.search)invalid();
    return {path,method:'GET'};
  }
  const latest=/^\/procurement\/history\/([^/]+)\/([^/]+)\/analysis\/latest$/.exec(path);
  if(latest) {
    if(r.method!=='GET'||u.search)invalid();
    try { unifiedIdentity(decodeURIComponent(latest[1]),decodeURIComponent(latest[2])); } catch { invalid(); }
    return {path,method:'GET'};
  }
  const importedAnalysis=/^\/procurement\/history\/imported\/([^/]+)\/analysis$/.exec(path);
  if(importedAnalysis) {
    if(r.method!=='POST'||u.search)invalid();
    try { unifiedIdentity('imported',decodeURIComponent(importedAnalysis[1]));object(r.body as unknown,[]); }
    catch { invalid(); }
    return {path,method:'POST',body:'{}'};
  }
  if(path==='/procurement/history'||path.startsWith('/procurement/history/')) {
    if(r.method!=='GET')invalid();
    try {
      if(path==='/procurement/history')parseUnifiedQuery(u.search);
      else {
        if(u.search)invalid();
        const match=/^\/procurement\/history\/([^/]+)\/([^/]+)$/.exec(path);
        if(!match)invalid();unifiedIdentity(decodeURIComponent(match[1]),decodeURIComponent(match[2]));
      }
    } catch { invalid(); }
    return {path:path+u.search,method:'GET'};
  }
  if(r.method==='POST') {
    if(u.search) invalid();
    if(path==='/procurement/operations') { try{prepareOperation(r.body as unknown);}catch{invalid();} }
    else { const match=/^\/procurement\/operations\/([^/]+)\/analysis$/.exec(path);
      if(!match||!validUuid(match[1]))invalid();try{object(r.body as unknown,[]);}catch{invalid();} }
    const body=JSON.stringify(r.body);if(Buffer.byteLength(body)>1024)invalid();return {path,method:'POST',body};
  }
  if(path==='/procurement/operations') {
    const keys=[...u.searchParams.keys()];
    if(new Set(keys).size!==keys.length||keys.some(k=>!['limit','after_recorded_at','after_id'].includes(k)))invalid();
    const lim=u.searchParams.get('limit')??'20',at=u.searchParams.get('after_recorded_at'),id=u.searchParams.get('after_id');
    if(!/^(?:[1-9][0-9]?|100)$/.test(lim)||(at===null)!==(id===null)
      ||(at!==null&&(!validUuid(id)||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at)||!Number.isFinite(Date.parse(at))||new Date(at).toISOString()!==at)))invalid();
    return {path:path+u.search,method:'GET'};
  }
  if(u.search)invalid();
  const match=/^\/procurement\/operations\/(?:by-key\/)?([^/]+)(?:\/history)?$/.exec(path);
  if(path!=='/procurement/catalog'&&(!match||!validUuid(match[1])||path.includes('/by-key/')&&path.endsWith('/history')))invalid();
  return {path,method:'GET'};
}
function response(value:unknown,status:number,path:string) {
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error();
  const data=value as Record<string,unknown>;
  if(status!==200&&status!==201) {
    if(data.contract!==PROCUREMENT_CONTRACT)throw Error();
    const code=(data.error as {code?:unknown}|undefined)?.code;
    if(typeof code!=='string')throw Error();
    const known=['PROC_INVALID','PROC_NOT_FOUND','PROC_CONFLICT','PROC_SOURCE_UNAVAILABLE','PROC_PERMISSION','PROC_INTEGRITY','PROC_BUSY','PROC_STORAGE',
      'PROC_ANALYSIS_INVALID','PROC_ANALYSIS_TIMEOUT','PROC_ANALYSIS_UNAVAILABLE','PROC_LOCAL_ONLY'] as const;
    for(const k of known)if(k===code){const error=new ProcurementHttpError(k);if(error.getStatus()===status)throw error;}
    throw Error();
  }
  const url=new URL(path,'http://127.0.0.1:3002');
  if(url.pathname==='/procurement/dashboard') {
    try {
      if(status!==200||url.search)throw Error();
      return readDashboard(data);
    } catch { throw new ProcurementHttpError('PROC_INTEGRITY'); }
  }
  const latest=/^\/procurement\/history\/([^/]+)\/([^/]+)\/analysis\/latest$/.exec(url.pathname);
  if(latest) {
    try {
      if(status!==200||url.search)throw Error();
      return readLatestAnalysis(data,decodeURIComponent(latest[1]),decodeURIComponent(latest[2]));
    } catch { throw new ProcurementHttpError('PROC_INTEGRITY'); }
  }
  const importedAnalysis=/^\/procurement\/history\/imported\/([^/]+)\/analysis$/.exec(url.pathname);
  if(importedAnalysis) {
    try {
      const identity=unifiedIdentity('imported',decodeURIComponent(importedAnalysis[1]));
      if(status!==200||url.search)throw Error();
      return readImportedAnalysis(data,identity.id);
    } catch { throw new ProcurementHttpError('PROC_ANALYSIS_INVALID'); }
  }
  if(url.pathname==='/procurement/history'||url.pathname.startsWith('/procurement/history/')) {
    try {
      if(status!==200)throw Error();
      if(url.pathname==='/procurement/history')return readUnifiedList(data,parseUnifiedQuery(url.search));
      const match=/^\/procurement\/history\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if(!match||url.search)throw Error();
      return readUnifiedDetail(data,unifiedIdentity(decodeURIComponent(match[1]),decodeURIComponent(match[2])),readProcurementOperation);
    } catch { throw new ProcurementHttpError('PROC_INTEGRITY'); }
  }
  if(data.contract!==PROCUREMENT_CONTRACT)throw Error();
  // Only the dedicated local API can produce these bodies. Enforce its public
  // envelope; never relay debug/error fields or headers from the upstream.
  const keys=path==='/procurement/catalog'?['contract','source_sha256','published','origin','monetary_unit','start_date','end_date','items','business_units']
    :path.endsWith('/analysis')?['contract','action','status','source_sha256','operation_id','feature_names','values','window','coverage','support','diagnostics','unavailability','model','score','indicator','retrospective','origin','snapshot_at','history_count','history_sha256']
    :path.endsWith('/history')?['contract','source_sha256','source_count','published','operation','history','window','history_count','snapshot_at']
    :data.outcome!==undefined?['contract','outcome','operation']:data.items!==undefined?['contract','items','next_cursor']:['contract','operation'];
  object(data,keys);return data;
}
@Injectable()
export class ProcurementIntegratedProxy implements OnModuleDestroy {
  private closed=false;
  private pending=new Set<()=>void>();
  forward(input:Request):Promise<{status:number;body:unknown}> {
    const target=procurementRoute(input);
    if(this.closed||this.pending.size>=8)throw new ProcurementHttpError('PROC_BUSY');
    return new Promise((resolve,reject)=>{
      let req:ClientRequest|undefined,res:IncomingMessage|undefined,done=false;
      const finish=(error?:unknown,result?:{status:number;body:unknown})=>{
        if(done)return;done=true;clearTimeout(timer);this.pending.delete(cancel);
        if(error){req?.destroy();res?.destroy();reject(error instanceof ProcurementHttpError?error:new ProcurementHttpError('PROC_STORAGE'));}
        else resolve(result!);
      };
      const cancel=()=>finish(new ProcurementHttpError('PROC_STORAGE'));
      const timer=setTimeout(cancel,40000);timer.unref();this.pending.add(cancel);
      try{
        req=httpRequest({hostname:'127.0.0.1',port:3002,path:target.path,method:target.method,agent:false,
          headers:{Host:'127.0.0.1:3002',Accept:'application/json',...(target.body?{'Content-Type':'application/json','X-P4-Local':'p4-purchase/1.0','Content-Length':Buffer.byteLength(target.body)}:{})}},incoming=>{
            res=incoming;let size=0;const chunks:Buffer[]=[];
            if(!/^application\/json(?:;|$)/i.test(String(incoming.headers['content-type'])))return cancel();
            incoming.on('data',(data:Buffer)=>{size+=data.length;if(size>16*1024*1024)cancel();else chunks.push(data);});
            incoming.once('error',cancel);incoming.once('aborted',cancel);
            incoming.once('end',()=>{if(done)return;try{const status=incoming.statusCode??502;
              finish(undefined,{status,body:response(JSON.parse(Buffer.concat(chunks).toString('utf8')),status,target.path)});
            }catch(e){finish(e);}});
          });
        req.once('error',cancel);req.end(target.body);
      }catch{cancel();}
    });
  }
  onModuleDestroy(){this.closed=true;for(const cancel of this.pending)cancel();}
}
@Controller('demo/procurement-integrated')
@UseFilters(ProcurementHttpFilter)
export class ProcurementIntegratedProxyController {
  constructor(@Inject(ProcurementIntegratedProxy)private readonly proxy:ProcurementIntegratedProxy){}
  @All(['dashboard','catalog','history','history/:origin/:id','history/imported/:id/analysis','history/:origin/:id/analysis/latest','operations','operations/by-key/:key','operations/:id','operations/:id/history','operations/:id/analysis'])
  async forward(@Req()req:Request,@Res()res:Response){const result=await this.proxy.forward(req);
    res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).status(result.status).json(result.body);}
}
function asset(res:Response,name:'index.html'|'style.css'|'app.js') {
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
    'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
  res.sendFile(fileURLToPath(new URL(`./public/procurement-entry/${name}`,import.meta.url)));
}
@Controller('demo/procurement-new')
export class ProcurementEntryPageController {
  @Get()page(@Res()res:Response){asset(res,'index.html');}
  @Get('assets/style.css')style(@Res()res:Response){asset(res,'style.css');}
  @Get('assets/app.js')script(@Res()res:Response){asset(res,'app.js');}
}
