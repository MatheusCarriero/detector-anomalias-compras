import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaPg } from '@prisma/adapter-pg';
import { PurchaseModule } from '../src/purchases/purchase.module.js';
import { PurchaseRepository } from '../src/purchases/purchase-repository.js';
import { PRISMA_CLIENT } from '../src/prisma/prisma-client.provider.js';
import { configurePurchaseHttp } from '../src/purchases/purchase-http.js';
import { comparabilityFixture } from './purchase-comparability.fixture.js';

vi.mock('@prisma/adapter-pg', () => ({ PrismaPg: vi.fn(function () { throw new Error('Real PostgreSQL forbidden'); }) }));
vi.mock('node:child_process', () => { throw new Error('Model execution forbidden'); });
let app: NestExpressApplication;
let f: ReturnType<typeof comparabilityFixture>;
let purchases: ReturnType<typeof createPurchases>;
function createPurchases() {
  return { ...f.purchases,
    list: vi.fn<PurchaseRepository['list']>().mockResolvedValue({ ok: true, value: { items: [f.receipt], next_cursor: null } }),
    create: vi.fn(() => { throw new Error('Writes forbidden'); }) };
}
const get = (path: string) => request(app.getHttpServer()).get(path).set('Host', '127.0.0.1:3002');
const path = () => `/p4/purchases/${f.id}/history-diagnostics`;
beforeEach(async () => {
  vi.clearAllMocks(); f = comparabilityFixture(); purchases = createPurchases();
  const module = await Test.createTestingModule({ imports: [PurchaseModule] })
    .overrideProvider(PRISMA_CLIENT).useValue(f.client).overrideProvider(PurchaseRepository).useValue(purchases).compile();
  app = module.createNestApplication<NestExpressApplication>({ logger: false, bodyParser: false });
  configurePurchaseHttp(app); await app.init();
});
afterEach(async () => {
  await app.close(); expect(PrismaPg).not.toHaveBeenCalled(); expect(purchases.create).not.toHaveBeenCalled();
  expect(f.query.mock.calls.every(([sql]) => sql.sql.startsWith('SET ') || sql.sql.includes('p4_cmp_read'))).toBe(true);
});

it('integrates a read-only history diagnosis with existing receipt and metadata readers', async () => {
  const r = await get(path()).expect(200);
  expect(r.body).toMatchObject({ contract: 'p4-history-diagnostics/1.0', status: 'unavailable',
    target: { evidence: { id: f.id, content_sha256: f.receipt.content_sha256 }, metadata: { status: 'absent' } },
    coverage: { complete: false, scanned_receipts: 1, observed_candidates: 0 }, excluded_receipts: { self: 1 } });
  expect(r.body).not.toHaveProperty('score'); expect(r.body).not.toHaveProperty('median_unit_price');
  expect(r.headers['cache-control']).toBe('no-store');
});

it.each([['P4_NOT_FOUND', 404], ['P4_STORAGE_PERMISSION', 503], ['P4_STORAGE_BUSY', 503], ['P4_STORAGE_INTEGRITY', 500]] as const)(
  'keeps %s distinct from methodological unavailability', async (code, status) => {
    purchases.get.mockResolvedValue({ ok: false, error: { code } });
    const r = await get(path()).expect(status);
    expect(r.body.error).toBeDefined(); expect(r.body).not.toHaveProperty('status');
    expect(purchases.list).not.toHaveBeenCalled();
  });

it('sanitizes errors during the historical read instead of returning a successful partial report', async () => {
  purchases.list.mockRejectedValue(new Error('postgresql://SECRET@private'));
  const r = await get(path()).expect(503);
  expect(r.text).not.toContain('SECRET'); expect(r.body).not.toHaveProperty('coverage');
});

it('refuses additional inputs, malformed IDs, request bodies, foreign Host and Origin', async () => {
  await get(path() + '?verified=true').expect(400);
  await get('/p4/purchases/invalid/history-diagnostics').expect(400);
  await get(path()).send({ history: [] }).expect(400);
  await get(path()).set('Origin', 'https://foreign.test').expect(403);
  await get(path()).set('Host', 'foreign.test:3002').expect(403);
  await get(path()).set('X-Forwarded-For', '127.0.0.1').expect(403);
  expect(purchases.get).not.toHaveBeenCalled(); expect(purchases.list).not.toHaveBeenCalled();
});

it('exposes no POST operation for history diagnostics', async () => {
  await request(app.getHttpServer()).post(path()).set('Host', '127.0.0.1:3002')
    .set('X-P4-Local', 'p4-purchase/1.0').send({}).expect(404);
  expect(f.query).not.toHaveBeenCalled(); expect(purchases.get).not.toHaveBeenCalled();
});

it('preserves the prior price-review contract and keeps synthetic simulations independent', async () => {
  const original = await get(`/p4/purchases/${f.id}/price-analysis`).expect(200);
  expect(original.body).toMatchObject({ contract: 'p4-price-review/1.0', status: 'unavailable', history: 'not_assessed' });
  expect(purchases.list).not.toHaveBeenCalled();
  f.query.mockClear(); purchases.get.mockClear();
  const simulation = await get('/p4/price-analysis/simulation').expect(200);
  expect(simulation.body).toMatchObject({ unit_price: '60.00', median_unit_price: '50.000', percent_difference: '20.000000', references: 30 });
  expect(f.query).not.toHaveBeenCalled(); expect(purchases.get).not.toHaveBeenCalled(); expect(purchases.list).not.toHaveBeenCalled();
});
