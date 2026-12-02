import { readDashboard } from './procurement-dashboard.js';
import { ProcurementRepository } from './procurement.repository.js';
import { ProcurementController } from './procurement.controller.js';
import { PROCUREMENT_SOURCE_SHA256 } from './procurement-contract.js';
import { procurementRoute } from '../demo/procurement-integrated-proxy.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { ProcurementPython } from './procurement-python.js';
import type { Request } from 'express';

const fixture = () => ({
  contract: 'procurement-dashboard/1.0',
  origin: 'synthetic',
  source_sha256: PROCUREMENT_SOURCE_SHA256,
  purchases: {total:47133,imported:47128,registered:5},
  analyses: {total:4,imported:2,registered:2,available:4,
    unavailable:0,distinct_operations:3},
});

it('accepts consistent dashboard indicators',()=>{
  expect(readDashboard(fixture())).toEqual(fixture());
});

it('accepts an empty analysis population',()=>{
  const d=fixture();
  d.analyses={total:0,imported:0,registered:0,available:0,
    unavailable:0,distinct_operations:0};
  expect(readDashboard(d)).toEqual(d);
});

it('rejects inconsistent purchase totals',()=>{
  const d=fixture();d.purchases.total++;
  expect(()=>readDashboard(d)).toThrow();
});

it('rejects inconsistent analysis totals',()=>{
  const d=fixture();d.analyses.available++;
  expect(()=>readDashboard(d)).toThrow();
});

it('rejects invalid distinct operation counts',()=>{
  const d=fixture();d.analyses.distinct_operations=5;
  expect(()=>readDashboard(d)).toThrow();
});

it('rejects an unknown source or extra fields',()=>{
  expect(()=>readDashboard({...fixture(),source_sha256:'invalid'})).toThrow();
  expect(()=>readDashboard({...fixture(),extra:true})).toThrow();
});

it('reads dashboard through the authorized SQL function',async()=>{
  const raw=vi.fn().mockResolvedValue([{result:fixture()}]);
  const transaction=vi.fn(async(work:(tx:unknown)=>Promise<unknown>,_access:string)=>work({$queryRaw:raw}));
  const repo=new ProcurementRepository({transaction} as unknown as PrismaService);
  expect(await repo.dashboard()).toEqual({ok:true,value:fixture()});
  expect(transaction.mock.calls[0][1]).toBe('read');
  expect(raw.mock.calls[0][0].sql).toBe('SELECT procurement.v1_dashboard() AS result');
});

it('queries the dashboard without executing inference',async()=>{
  const dashboard=vi.fn().mockResolvedValue({ok:true,value:fixture()});
  const run=vi.fn(),runImported=vi.fn();
  const c=new ProcurementController(
    {dashboard} as unknown as ProcurementRepository,
    {run,runImported} as unknown as ProcurementPython);
  expect(await c.dashboard({query:{}} as Request)).toEqual(fixture());
  expect(dashboard).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();
  expect(runImported).not.toHaveBeenCalled();
  await expect(c.dashboard({query:{extra:'1'}} as unknown as Request)).rejects.toThrow();
  expect(dashboard).toHaveBeenCalledOnce();
});

it('allows only the dashboard GET route without parameters',()=>{
  const req={method:'GET',originalUrl:'/demo/procurement-integrated/dashboard',
    headers:{host:'127.0.0.1:3001'},
    socket:{remoteAddress:'127.0.0.1'}} as unknown as Request;
  expect(procurementRoute(req)).toEqual({path:'/procurement/dashboard',method:'GET'});
  expect(()=>procurementRoute({...req,method:'POST'} as unknown as Request)).toThrow();
  expect(()=>procurementRoute({...req,originalUrl:req.originalUrl+'?extra=1'} as unknown as Request)).toThrow();
});
