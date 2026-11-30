import { prepareOperation, PROCUREMENT_CONTRACT } from './procurement-contract.js';
const input = () => ({ contract: PROCUREMENT_CONTRACT, idempotency_key: '11111111-1111-4111-8111-111111111111',
  order_date: '2025-01-23', item: 'Copper Wire Rod (per ton)', supplier_id: 'SUP-001', business_unit: 'Manufacturing',
  quantity: 3, unit_price: '0.10' });
it('prepares exact decimal totals without changing the original price', () => {
  expect(prepareOperation(input())).toMatchObject({ unit_price: '0.10', line_total: '0.30', quantity: 3 });
});
it.each([null, {}, { ...input(), origin: 'P4' }, { ...input(), contract: 'p4-purchase/1.0' },
  { ...input(), unit_price: 0.1 }, { ...input(), unit_price: 'NaN' }, { ...input(), unit_price: '-1' },
  { ...input(), quantity: 1.5 }, { ...input(), order_date: '2026-07-01' }, { ...input(), order_date: '2025-02-29' },
  { ...input(), supplier_id: 'sup-obra' }, { ...input(), idempotency_key: 'bad' },
])('rejects incompatible, ambiguous or external input %#', value => {
  expect(() => prepareOperation(value)).toThrow('PROC_INVALID');
});
it('preserves legal decimal scale without rounding', () => {
  expect(prepareOperation({ ...input(), unit_price: '1.123456', quantity: 7 }).line_total).toBe('7.864192');
});
