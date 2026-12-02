import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { ProcurementController } from '../src/procurement/procurement.controller.js';
import { ProcurementRepository } from '../src/procurement/procurement.repository.js';
import { ProcurementPython } from '../src/procurement/procurement-python.js';
import { PROCUREMENT_CONTRACT, prepareOperation } from '../src/procurement/procurement-contract.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PurchaseLocalGuard, configurePurchaseHttp } from '../src/purchases/purchase-http.js';
import { ProcurementIntegratedProxy, ProcurementIntegratedProxyController, ProcurementEntryPageController } from '../src/demo/procurement-integrated-proxy.js';
import { analysisFixture } from './fixtures/procurement-integrated.js';
const upstream=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('node:http',async original=>({...await original<typeof import('node:http')>(),request:upstream.request}));
vi.mock('pg',()=>({Client:class{constructor(){throw Error('Database forbidden');}}}));
vi.mock('node:child_process',()=>({execFile:()=>{throw Error('Real inference forbidden');}}));
const local={Host:'127.0.0.1:3002',Origin:'http://127.0.0.1:3002','X-P4-Local':'p4-purchase/1.0'};
const demoLocal={...local,Host:'127.0.0.1:3001',Origin:'http://127.0.0.1:3001'};

describe('integrated API / real contract + repository, simulated SQL and Python',()=>{
  let app:NestExpressApplication;
  let original:unknown;
  let sqls:string[];
  let failure:string;
  let currentSnapshot:ReturnType<typeof analysisFixture>['snapshot'];
  let savedAnalyses:unknown[];
  const f=analysisFixture();const id=f.snapshot.operation.id;
  const {id:_id,recorded_at:_at,line_total:_total,...fields}=f.snapshot.operation;
  const payload={contract:PROCUREMENT_CONTRACT,...fields};
  const run=vi.fn();
  beforeEach(async()=>{
    currentSnapshot=f.snapshot;savedAnalyses=[];
    original=undefined;sqls=[];failure='';run.mockReset().mockResolvedValue(f.result);
    const prisma={transaction:async(work:(tx:unknown)=>Promise<unknown>,_access:string)=>work({$queryRaw:async(query:Prisma.Sql)=>{
      sqls.push(query.sql);if(failure)throw {code:failure,message:'PRIVATE'};
      if(query.sql.includes('v1_create')){
        const body=JSON.parse(query.values[0] as string);prepareOperation(body);
        if(original&&JSON.stringify(body)!==JSON.stringify(original))throw {code:'23505'};
        const outcome=original?'replay':'created';original=body;return [{result:{outcome,operation:f.snapshot.operation}}];
      }
      if(query.sql.includes('v1_snapshot'))return [{result:original&&query.values[0]===id?currentSnapshot:null}];
      if(query.sql.includes('v1_analysis_save')){
        const response=JSON.parse(query.values[0] as string);
        expect(response.operation_id).toBe(id);
        expect(original).toBeDefined();
        savedAnalyses.push(response);
        return [{result:{
          contract:'procurement-analysis-results/1.0',
          origin:'registered',
          operation_id:id,
          source_sha256:f.snapshot.source_sha256,
          analysis_id:'99999999-9999-4999-8999-999999999999',
          recorded_at:'2026-11-29T15:00:01.000Z',
          response
        }}];
      }
      if(query.sql.includes('v1_get'))return [{result:original&&[id,payload.idempotency_key].includes(query.values[0] as string)?f.snapshot.operation:null}];
      if(query.sql.includes('v1_list'))return [{result:{items:original?[f.snapshot.operation]:[],next_cursor:null}}];
      if(query.sql.includes('v1_catalog'))return [{result:{contract:PROCUREMENT_CONTRACT,source_sha256:f.snapshot.source_sha256,published:true,origin:'synthetic',
        monetary_unit:'unspecified_source_unit',start_date:'2023-01-01',end_date:'2026-06-30',business_units:['Manufacturing'],
        items:Array.from({length:50},(_,i)=>({item:`Item ${i}`,suppliers:[{supplier_id:'SUP-038',supplier_name:'Synthetic'}]}))}}];
      throw Error('unexpected SQL');
    }})};
    const module=await Test.createTestingModule({controllers:[ProcurementController],providers:[PurchaseLocalGuard,
      {provide:ProcurementRepository,useValue:new ProcurementRepository(prisma as unknown as PrismaService)},
      {provide:ProcurementPython,useValue:{run}}]}).compile();
    app=module.createNestApplication<NestExpressApplication>({logger:false,bodyParser:false});configurePurchaseHttp(app);await app.init();
  });
  afterEach(async()=>{await app.close();});
  const post=(body:unknown=payload)=>request(app.getHttpServer()).post('/procurement/operations').set(local).send(body as object);
  const get=(path:string)=>request(app.getHttpServer()).get('/procurement/'+path).set(local);
  it('catalog, exact creation, replay, conflict, retrieval and pagination',async()=>{
    await get('catalog').expect(200);
    expect((await post().expect(201)).body.outcome).toBe('created');expect((await post().expect(200)).body.outcome).toBe('replay');
    expect((await post({...payload,quantity:4}).expect(409)).body.error.code).toBe('PROC_CONFLICT');
    expect((await get('operations/'+id).expect(200)).body.operation.line_total).toBe('180.00');
    await get('operations/by-key/'+payload.idempotency_key).expect(200);expect((await get('operations?limit=20').expect(200)).body.items).toHaveLength(1);
    expect(run).not.toHaveBeenCalled();
  });
  it('fetches complete history; analysis failure never repeats or undoes the confirmed creation',async()=>{
    await post().expect(201);const writes=sqls.filter(s=>s.includes('v1_create')).length;
    const history=await get(`operations/${id}/history`).expect(200);expect(history.body.history).toHaveLength(20);
    run.mockRejectedValueOnce(Error('PROC_ANALYSIS_UNAVAILABLE'));
    await request(app.getHttpServer()).post(`/procurement/operations/${id}/analysis`).set(local).send({}).expect(503);
    expect((await get('operations/'+id).expect(200)).body.operation.id).toBe(id);
    expect(sqls.filter(s=>s.includes('v1_create'))).toHaveLength(writes);
    expect(savedAnalyses).toHaveLength(0);
    const result=await request(app.getHttpServer()).post(`/procurement/operations/${id}/analysis`).set(local).send({}).expect(200);
    expect(result.body.score).toBe(0.48);expect(run).toHaveBeenLastCalledWith(f.snapshot);
    expect(savedAnalyses).toEqual([f.result]);
  });
  it('preserves methodological unavailability without treating it as a failed registration',async()=>{
    await post().expect(201);
    const history=f.snapshot.history.slice(0,19);
    currentSnapshot={...f.snapshot,history,history_count:19};
    const unavailable={...f.result,
      status:'unavailable',score:null,values:null,model:null,
      history_count:19,
      history_sha256:createHash('sha256').update(JSON.stringify(history,
        ['line_number','occurrence','original',...Object.keys(history[0].original)].sort())).digest('hex'),
      support:{window:19,item:19,supplier:19,supplier_item:19,business_unit:19},
      unavailability:{...f.result.unavailability,
        price_to_item_median_90d:'insufficient_history',
        quantity_to_item_median_90d:'insufficient_history',
        item_price_relative_iqr_90d:'insufficient_history'},
      indicator:{...f.result.indicator,status:'unavailable',
        value:null,reason:'analysis_unavailable',reference:null}
    };
    run.mockResolvedValue(unavailable);
    const result=await request(app.getHttpServer()).post(`/procurement/operations/${id}/analysis`).set(local).send({}).expect(200);
    expect(result.body.status).toBe('unavailable');
    expect(result.body.indicator.value).toBeNull();
    expect(savedAnalyses).toEqual([unavailable]);
    await get('operations/'+id).expect(200);
  });
  it.each([{...payload,currency:'BRL'},{...payload,order_date:'2026-07-01'},{...payload,quantity:0},{...payload,unit_price:60}])('rejects incompatible input %# before SQL',async body=>{
    await post(body).expect(400);expect(sqls).toHaveLength(0);expect(run).not.toHaveBeenCalled();
  });
  it('rejects unauthorized analysis payloads and invalid identifiers without Python',async()=>{
    await post().expect(201);await request(app.getHttpServer()).post(`/procurement/operations/${id}/analysis`).set(local).send({values:[1,2,3,4,5]}).expect(400);
    await get('operations/invalid').expect(400);await get('operations?limit=2&limit=3').expect(400);expect(run).not.toHaveBeenCalled();
  });
  it('keeps missing, permission failure, loopback and same-origin protections',async()=>{
    await get('operations/'+id).expect(404);failure='42501';const denied=await get('operations/'+id).expect(503);expect(denied.text).not.toContain('PRIVATE');
    await request(app.getHttpServer()).post('/procurement/operations').set({...local,Origin:'https://evil.example'}).send(payload).expect(403);
    await request(app.getHttpServer()).post('/procurement/operations').set('Host',local.Host).send(payload).expect(403);
  });
});

describe('fixed same-origin proxy and page; upstream HTTP simulated',()=>{
  let app:NestExpressApplication;
  let reply:{status:number;body:unknown};
  beforeEach(async()=>{
    upstream.request.mockReset();reply={status:200,body:{contract:PROCUREMENT_CONTRACT,operation:analysisFixture().snapshot.operation}};
    upstream.request.mockImplementation((options:Record<string,unknown>,callback:(res:unknown)=>void)=>{
      expect(options.hostname).toBe('127.0.0.1');expect(options.port).toBe(3002);
      return Object.assign(new EventEmitter(),{destroy:vi.fn(),end:()=>queueMicrotask(()=>{
        const res=Object.assign(new EventEmitter(),{statusCode:reply.status,headers:{'content-type':'application/json'},destroy:vi.fn()});
        callback(res);res.emit('data',Buffer.from(JSON.stringify(reply.body)));res.emit('end');
      })});
    });
    const module=await Test.createTestingModule({controllers:[ProcurementIntegratedProxyController,ProcurementEntryPageController],providers:[ProcurementIntegratedProxy]}).compile();
    app=module.createNestApplication<NestExpressApplication>({logger:false});app.useBodyParser('json',{limit:'1kb',inflate:false});await app.init();
  });
  afterEach(async()=>app.close());
  it('serves only fixed assets without starting Python or PostgreSQL',async()=>{
    const page=await request(app.getHttpServer()).get('/demo/procurement-new').expect(200);
    expect(page.headers['content-security-policy']).toContain("connect-src 'self'");expect(page.text).toContain('operation-form');
    await request(app.getHttpServer()).get('/demo/procurement-new/assets/app.js').expect(200);expect(upstream.request).not.toHaveBeenCalled();
  });
  it('forwards fixed operation requests without cookies or incoming credentials',async()=>{
    const id=analysisFixture().snapshot.operation.id;
    await request(app.getHttpServer()).get('/demo/procurement-integrated/operations/'+id).set(demoLocal).set('Cookie','secret').expect(200);
    expect(upstream.request.mock.calls[0][0]).toMatchObject({path:'/procurement/operations/'+id,method:'GET',agent:false});
    expect(upstream.request.mock.calls[0][0].headers).not.toHaveProperty('Cookie');
  });
  it('rejects arbitrary targets, identifiers, origins, data and unavailable upstream',async()=>{
    const server=app.getHttpServer(),id=analysisFixture().snapshot.operation.id;
    await request(server).get('/demo/procurement-integrated/catalog?url=http://evil').set(demoLocal).expect(400);
    await request(server).get('/demo/procurement-integrated/operations/not-uuid').set(demoLocal).expect(400);
    await request(server).get('/demo/procurement-integrated/catalog').set({...demoLocal,Host:'localhost:3001'}).expect(403);
    await request(server).post(`/demo/procurement-integrated/operations/${id}/analysis`).set(demoLocal).send({path:'secret'}).expect(400);
    expect(upstream.request).not.toHaveBeenCalled();
    reply={status:500,body:{contract:PROCUREMENT_CONTRACT,error:{code:'UNKNOWN',message:'SECRET'}}};
    const result=await request(server).get('/demo/procurement-integrated/operations/'+id).set(demoLocal).expect(503);expect(result.text).not.toContain('SECRET');
  });
});
