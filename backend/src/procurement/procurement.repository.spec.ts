import { ProcurementRepository } from './procurement.repository.js';
import { analysisFixture } from '../../test/fixtures/procurement-integrated.js';
import { PROCUREMENT_CONTRACT } from './procurement-contract.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';

function fixture(){
  const f=analysisFixture();const {id:_id,recorded_at:_at,line_total:_total,...fields}=f.snapshot.operation;
  const input={contract:PROCUREMENT_CONTRACT,...fields};
  const raw=vi.fn().mockResolvedValue([{result:f.snapshot.operation}]);
  const transaction=vi.fn(async(work:(tx:unknown)=>Promise<unknown>,_access:string)=>work({$queryRaw:raw}));
  return {...f,input,raw,transaction,repo:new ProcurementRepository({transaction} as unknown as PrismaService)};
}
it('persists exact money only via the authorized function and commits before success',async()=>{
  const f=fixture();f.raw.mockResolvedValue([{result:{outcome:'created',operation:f.snapshot.operation}}]);
  expect(await f.repo.create(f.input)).toMatchObject({ok:true,value:{outcome:'created',operation:{line_total:'180.00'}}});
  expect(f.transaction.mock.calls[0][1]).toBe('write');
  const query=f.raw.mock.calls[0][0] as Prisma.Sql;
  expect(query.sql).toBe('SELECT procurement.v1_create(?::jsonb) AS result');expect(JSON.parse(query.values[0] as string)).toEqual(f.input);
});
it('returns replay; a conflicting key stays conflict and is never retried',async()=>{
  const f=fixture();f.raw.mockResolvedValueOnce([{result:{outcome:'replay',operation:f.snapshot.operation}}]);
  expect(await f.repo.create(f.input)).toMatchObject({ok:true,value:{outcome:'replay'}});
  f.raw.mockRejectedValueOnce({code:'23505',message:'secret'});
  expect(await f.repo.create({...f.input,quantity:4})).toEqual({ok:false,error:{code:'PROC_CONFLICT'}});expect(f.raw).toHaveBeenCalledTimes(2);
});
it('treats an uncertain transaction completion as failure without returning a receipt',async()=>{
  const f=fixture();f.transaction.mockRejectedValue(new Error('private COMMIT connection'));
  expect(await f.repo.create(f.input)).toEqual({ok:false,error:{code:'PROC_STORAGE'}});expect(f.transaction).toHaveBeenCalledOnce();
});
it('queries by ID/key with read access and preserves missing versus technical failure',async()=>{
  const f=fixture();expect(await f.repo.get(f.snapshot.operation.id)).toMatchObject({ok:true});
  expect(await f.repo.getByKey(f.input.idempotency_key)).toMatchObject({ok:true});
  f.raw.mockResolvedValueOnce([{result:null}]);expect(await f.repo.get(f.snapshot.operation.id)).toEqual({ok:false,error:{code:'PROC_NOT_FOUND'}});
  expect(f.transaction.mock.calls.every(c=>c[1]==='read')).toBe(true);
});
it.each([['42501','PROC_PERMISSION'],['23514','PROC_INTEGRITY'],['55000','PROC_SOURCE_UNAVAILABLE'],['57014','PROC_BUSY'],['08006','PROC_STORAGE']])('sanitizes SQLSTATE %s',async(code,expected)=>{
  const f=fixture();f.raw.mockRejectedValue({code,message:'postgresql://secret'});
  expect(await f.repo.snapshot(f.snapshot.operation.id)).toEqual({ok:false,error:{code:expected}});
});
it('retrieves the complete immutable snapshot in exactly one authorized query',async()=>{
  const f=fixture();f.raw.mockResolvedValue([{result:f.snapshot}]);
  expect(await f.repo.snapshot(f.snapshot.operation.id)).toEqual({ok:true,value:f.snapshot});
  expect(f.raw).toHaveBeenCalledOnce();expect(f.raw.mock.calls[0][0].sql).toBe('SELECT procurement.v1_snapshot(?::uuid) AS result');
});
it.each(['count','same_day','repeated_line','window','source','time','extra'])('rejects malformed snapshot: %s',async(type)=>{
  const f=fixture(),s=structuredClone(f.snapshot);
  if(type==='count')s.history_count--;if(type==='same_day')s.history[0].original.order_date=s.operation.order_date;
  if(type==='repeated_line')s.history[1].line_number=s.history[0].line_number;if(type==='window')s.window.start='2024-10-24';
  if(type==='source')s.source_sha256='0'.repeat(64);if(type==='time')s.snapshot_at='2020-01-01T00:00:00.000Z';if(type==='extra')Object.assign(s,{secret:true});
  f.raw.mockResolvedValue([{result:s}]);expect(await f.repo.snapshot(s.operation.id)).toEqual({ok:false,error:{code:'PROC_INTEGRITY'}});
});
it('rejects invalid inputs before any transaction, including future dates and monetary rounding',async()=>{
  const f=fixture();for(const input of [{...f.input,order_date:'2026-07-01'},{...f.input,unit_price:60},{...f.input,quantity:0}])expect(await f.repo.create(input)).toMatchObject({ok:false});
  expect(await f.repo.get('invalid')).toMatchObject({ok:false});
  expect(await f.repo.list(20,{id:f.snapshot.operation.id,recorded_at:'2026-02-31T00:00:00.000Z'})).toMatchObject({ok:false});expect(f.transaction).not.toHaveBeenCalled();
});
it('validates pagination associations without exposing arbitrary table access',async()=>{
  const f=fixture(),op=f.snapshot.operation,cursor={id:op.id,recorded_at:op.recorded_at};
  f.raw.mockResolvedValue([{result:{items:[op],next_cursor:cursor}}]);expect(await f.repo.list(1)).toMatchObject({ok:true,value:{next_cursor:cursor}});
  f.raw.mockResolvedValue([{result:{items:[op],next_cursor:{...cursor,id:f.input.idempotency_key}}}]);expect(await f.repo.list(1)).toEqual({ok:false,error:{code:'PROC_INTEGRITY'}});
});
