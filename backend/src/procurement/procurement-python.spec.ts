import { EventEmitter } from 'node:events';
import type { ProcurementSnapshot } from './procurement-contract.js';
import { ProcurementPython } from './procurement-python.js';
import { analysisFixture } from '../../test/fixtures/procurement-integrated.js';

const processMock = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('node:child_process', () => ({ execFile: processMock.execFile }));
type Complete = (error: (Error & { code?: string | number }) | null, stdout: string, stderr: string) => void;
let child: EventEmitter & { stdin: EventEmitter & { end: ReturnType<typeof vi.fn> }; kill: ReturnType<typeof vi.fn> };
let done: Complete;
let service: ProcurementPython;
beforeEach(() => {
  service = new ProcurementPython();
  child = Object.assign(new EventEmitter(), { stdin: Object.assign(new EventEmitter(), { end: vi.fn() }), kill: vi.fn(() => true) });
  processMock.execFile.mockReset().mockImplementation((_exe, _args, _options, callback: Complete) => { done = callback; return child; });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
function finish(value: unknown, error: Parameters<Complete>[0] = null) { done(error, JSON.stringify(value), ''); child.emit('close'); }

it('uses only the fixed isolated environment and runner, never exposes connection secrets', async () => {
  const f = analysisFixture(); vi.stubEnv('DATABASE_URL', 'SECRET'); vi.stubEnv('PYTHONPATH', 'untrusted');
  const pending = service.run(f.snapshot);
  const [exe, args, options] = processMock.execFile.mock.calls[0];
  expect(exe).toMatch(/[\\/]\.venv-procurement[\\/](Scripts[\\/]python.exe|bin[\\/]python)$/);
  expect(args.slice(0, 4)).toEqual(['-I', '-B', '-X', 'utf8']);
  expect(args[4]).toMatch(/[\\/]ml[\\/]procurement_v2[\\/]integrated_runner.py$/);
  expect(options).toMatchObject({ shell: false, windowsHide: true, maxBuffer: 65536 });
  expect(options.env).not.toHaveProperty('DATABASE_URL'); expect(options.env).not.toHaveProperty('PYTHONPATH');
  expect(JSON.parse(child.stdin.end.mock.calls[0][0])).toEqual({ contract: 'procurement-integrated/1.0', action: 'analyze', snapshot: f.snapshot });
  finish(f.result); await expect(pending).resolves.toEqual(f.result);
});
it('keeps concurrency locked until close, including timeout and late callbacks', async () => {
  vi.useFakeTimers(); const f = analysisFixture(); const pending = service.run(f.snapshot);
  const failure = expect(pending).rejects.toThrow('PROC_ANALYSIS_TIMEOUT');
  await expect(service.run(f.snapshot)).rejects.toThrow('PROC_BUSY');
  await vi.advanceTimersByTimeAsync(30000); await failure;
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  await expect(service.run(f.snapshot)).rejects.toThrow('PROC_BUSY');
  finish(f.result); const second = service.run(f.snapshot); finish(f.result); await expect(second).resolves.toEqual(f.result);
});
it('rejects a shutdown without retrying or releasing an unconfirmed child', async () => {
  const f = analysisFixture(); const p = service.run(f.snapshot); const rejected = expect(p).rejects.toThrow('PROC_ANALYSIS_UNAVAILABLE');
  service.onModuleDestroy(); await rejected; expect(child.kill).toHaveBeenCalledOnce();
  child.emit('close'); await expect(service.run(f.snapshot)).rejects.toThrow('PROC_ANALYSIS_UNAVAILABLE');
});
it.each(['association', 'model', 'feature_order', 'nan', 'history_identity', 'unknown_field','diagnostics','partial_window','support','indicator_range','indicator_source','indicator_status'])('rejects invalid %s responses', async variant => {
  const f = analysisFixture(); const result = structuredClone(f.result);
  if (variant === 'association') result.operation_id = '99999999-9999-4999-8999-999999999999';
  if (variant === 'model') result.model!.sha256 = '0'.repeat(64);
  if (variant === 'feature_order') result.feature_names.reverse();
  if (variant === 'nan') result.score = Infinity;
  if (variant === 'history_identity') result.history_sha256 = '0'.repeat(64);
  if (variant === 'unknown_field') Object.assign(result, { path: 'private' });
  if (variant === 'diagnostics') result.diagnostics.item.unit_price.median=NaN;
  if (variant === 'partial_window') result.coverage.status='partial_window';
  if (variant === 'support') result.support.item=19;
  if (variant === 'indicator_range') result.indicator.value=101;
  if (variant === 'indicator_source') result.indicator.reference.source_sha256='0'.repeat(64);
  if (variant === 'indicator_status') result.indicator.status='unknown';
  const p = service.run(f.snapshot); finish(result); await expect(p).rejects.toThrow('PROC_ANALYSIS_INVALID');
});
it('bounds input before spawn and sanitizes unavailable environment/model failures', async () => {
  const f = analysisFixture();
  await expect(service.run({ ...f.snapshot, oversized: 'x'.repeat(16 * 1024 * 1024) } as ProcurementSnapshot)).rejects.toThrow('PROC_ANALYSIS_INVALID');
  expect(processMock.execFile).not.toHaveBeenCalled();
  const p = service.run(f.snapshot); finish({ error: 'PRIVATE' }, Object.assign(new Error('SECRET'), { code: 'ENOENT' }));
  await expect(p).rejects.toThrow('PROC_ANALYSIS_UNAVAILABLE');
});
it('accepts unavailable without manufacturing a score, model or percentile', async () => {
  const f = analysisFixture(); const result = { ...f.result, status: 'unavailable', score: null, model: null, values: null,
    indicator: { ...f.result.indicator, status: 'unavailable', value: null, reason: 'analysis_unavailable', reference: null,
      interpretation: 'O indicador não está disponível; não representa probabilidade de fraude.' },
    unavailability: { ...f.result.unavailability, price_to_item_median_90d: 'insufficient_history' } };
  const p = service.run(f.snapshot); finish(result); await expect(p).resolves.toEqual(result);
});
