import { analysisFixture } from '../../test/fixtures/procurement-integrated.js';
import { ProcurementRepository } from './procurement.repository.js';
import { ProcurementController } from './procurement.controller.js';
import type { ProcurementPython } from './procurement-python.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { Request, Response } from 'express';
import { procurementRoute } from '../demo/procurement-integrated-proxy.js';
const {snapshot,result}=analysisFixture();
const id=snapshot.operation.id;
const item={analysis_id:'99999999-9999-4999-8999-999999999999',recorded_at:'2026-11-29T15:00:01.000Z',response:result};
const envelope={contract:'procurement-analysis-results/1.0',origin:'registered',operation_id:id,source_sha256:result.source_sha256};
const receipt={...envelope,...item};
function repo(value:unknown){
  const raw=vi.fn().mockResolvedValue([{result:value}]);
  const transaction=vi.fn(async(work:(tx:unknown)=>Promise<unknown>,_access:string)=>work({$queryRaw:raw}));
  return {raw,transaction,repository:new ProcurementRepository({transaction} as unknown as PrismaService)};
}
it('saves the exact scientific payload in a write transaction',async()=>{
  const f=repo(receipt);
  expect(await f.repository.saveAnalysis('registered',id,result)).toEqual({ok:true,value:result});
  expect(f.transaction.mock.calls[0][1]).toBe('write');
  expect(f.raw.mock.calls[0][0].sql).toBe('SELECT procurement.v1_analysis_save(?::jsonb) AS result');
  expect(JSON.parse(f.raw.mock.calls[0][0].values[0])).toEqual(result);
});
it('rejects a changed receipt and unconfirmed commit',async()=>{
  const f=repo({...receipt,response:{...result,score:0.9}});
  expect(await f.repository.saveAnalysis('registered',id,result)).toMatchObject({ok:false,error:{code:'PROC_INTEGRITY'}});
  f.transaction.mockRejectedValueOnce(Error('commit unknown'));
  expect(await f.repository.saveAnalysis('registered',id,result)).toMatchObject({ok:false,error:{code:'PROC_STORAGE'}});
});
it('reads latest without inference or a write',async()=>{
  const f=repo({...envelope,items:[item]});
  expect(await f.repository.latestAnalysis('registered',id)).toEqual({ok:true,value:{...envelope,items:[item]}});
  expect(f.transaction.mock.calls[0][1]).toBe('read');
  expect(f.raw.mock.calls[0][0].values).toEqual(['registered',id]);
});
it('distinguishes empty results from missing operation and rejects extra rows',async()=>{
  const f=repo({...envelope,items:[]});
  expect(await f.repository.latestAnalysis('registered',id)).toMatchObject({ok:true,value:{items:[]}});
  f.raw.mockResolvedValueOnce([{result:null}]);
  expect(await f.repository.latestAnalysis('registered',id)).toMatchObject({ok:false,error:{code:'PROC_NOT_FOUND'}});
  f.raw.mockResolvedValueOnce([{result:{...envelope,items:[item,item]}}]);
  expect(await f.repository.latestAnalysis('registered',id)).toMatchObject({ok:false,error:{code:'PROC_INTEGRITY'}});
});
it('only returns HTTP success after saving and does not infer on GET',async()=>{
  const saveAnalysis=vi.fn().mockResolvedValue({ok:true,value:result});
  const latestAnalysis=vi.fn().mockResolvedValue({ok:true,value:{...envelope,items:[item]}});
  const run=vi.fn().mockResolvedValue(result);
  const c=new ProcurementController({snapshot:vi.fn().mockResolvedValue({ok:true,value:snapshot}),saveAnalysis,latestAnalysis} as unknown as ProcurementRepository,{run} as unknown as ProcurementPython);
  const req={query:{},body:{}} as Request;const status=vi.fn();const res={status} as unknown as Response;
  expect(await c.analyze(id,req,res)).toEqual(result);
  expect(saveAnalysis).toHaveBeenCalledWith('registered',id,result);
  expect(await c.latestAnalysis('registered',id,req)).toEqual({...envelope,items:[item]});
  expect(run).toHaveBeenCalledTimes(1);expect(saveAnalysis).toHaveBeenCalledTimes(1);
  saveAnalysis.mockResolvedValueOnce({ok:false,error:{code:'PROC_STORAGE'}});status.mockClear();
  await expect(c.analyze(id,req,res)).rejects.toMatchObject({status:503});expect(status).not.toHaveBeenCalled();
});
it('routes latest only as a GET with no query',()=>{
  const path=`/demo/procurement-integrated/history/registered/${id}/analysis/latest`;
  const req={method:'GET',originalUrl:path,headers:{host:'127.0.0.1:3001'},socket:{remoteAddress:'127.0.0.1'}} as unknown as Request;
  expect(procurementRoute(req)).toEqual({path:path.replace('/demo/procurement-integrated','/procurement'),method:'GET'});
  expect(()=>procurementRoute({...req,originalUrl:path+'?limit=1'} as unknown as Request)).toThrow();
  expect(()=>procurementRoute({...req,method:'POST'} as unknown as Request)).toThrow();
});
