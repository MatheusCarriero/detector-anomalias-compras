"""Independent offline tests for the imported snapshot boundary (03.2.2)."""
import copy
import hashlib
import io
import json
from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from ml.procurement_v2 import calibration
from ml.procurement_v2 import integrated as m
from ml.procurement_v2 import integrated_runner as runner
from ml.procurement_v2.batch import MATRIX_FEATURES, prepare_batch
from ml.procurement_v2.features import FeatureValidationError


def raw(number, day, price=100, quantity=2, po_id=None):
    return dict(zip(m.COLUMNS, [po_id or f'PO-{number:05d}', day, day, day,
        'SUP-016', 'Supplier', 'Country', 'Category', 'Material', 'Unit',
        str(price), str(quantity), str(price * quantity), '30', 'true', 'false'], strict=True))


def entry(number, day, price=100, quantity=2, occurrence=1, po_id=None):
    return {'line_number': number, 'occurrence': occurrence,
            'original': raw(number, day, price, quantity, po_id)}


def snapshot(day='2026-06-30', count=20):
    start = (date.fromisoformat(day) - timedelta(days=90)).isoformat()
    history = [entry(i+1, start, 80+i, 2) for i in range(count)]
    op = entry(40000, day, 120, 2)
    op['id'] = f'{m.SOURCE_SHA256}:40000'
    return {'contract': 'procurement-imported-snapshot/1.0', 'origin': 'imported',
        'source_sha256': m.SOURCE_SHA256, 'source_count': 47128, 'published': True,
        'operation': op, 'history': history, 'history_count': count,
        'window': {'start': start, 'end': day}, 'snapshot_at': '2026-12-01T20:00:00.000Z'}


def coverage():
    source = m.source_identity()
    return {**{k: source[k] for k in ('source_id', 'source_version', 'entity_namespace')},
            'start_date': m.START_DATE, 'end_date': m.END_DATE, 'complete': True}


def batch_result(s):
    entries = s['history'] + [s['operation']]
    b = prepare_batch([m._raw(e['original']) for e in entries], source=m.source_identity(), coverage=coverage())
    matches = [op for op in b['operations'] if op['feature_result']['operation_id'] == s['operation']['original']['po_id']]
    assert len(matches) == 1
    return matches[0]


@pytest.mark.parametrize('day', ['2026-01-01', '2026-03-11', '2026-06-30'])
@pytest.mark.parametrize('count', [0, 19, 20, 25])
def test_batch_equivalence(day, count):
    s = snapshot(day, count)
    before = copy.deepcopy(s)
    r = m.prepare_imported_snapshot(s)
    b = batch_result(s)
    assert s == before
    f = b['feature_result']
    assert r['contract'] == 'procurement-imported-analysis/1.0'
    assert r['action'] == 'analyze-imported'
    assert r['operation_origin'] == 'imported' and r['origin'] == 'synthetic'
    assert r['operation_id'] == s['operation']['id']
    assert r['source_sha256'] == m.SOURCE_SHA256 and r['retrospective'] is True
    assert r['snapshot_at'] == s['snapshot_at'] and r['history_count'] == count
    assert r['feature_names'] == list(MATRIX_FEATURES)
    assert r['status'] == ('eligible' if b['eligible'] else 'unavailable')
    assert r['values'] == ([f['features'][n] for n in MATRIX_FEATURES] if b['eligible'] else None)
    for key in ('window', 'coverage', 'support', 'diagnostics', 'unavailability'):
        assert r[key] == f[key]
    assert r['score'] is None and r['model'] is None
    canonical = json.dumps(s['history'], ensure_ascii=True, sort_keys=True, separators=(',', ':'))
    assert r['history_sha256'] == hashlib.sha256(canonical.encode('ascii')).hexdigest()


def change(s, path, value):
    target = s
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value


@pytest.mark.parametrize('path,value', [
    (('contract',), 'procurement-integrated/1.0'), (('origin',), 'registered'),
    (('source_sha256',), '0'*64), (('source_count',), 47128.0), (('published',), 1),
    (('snapshot_at',), '2026-12-01'), (('snapshot_at',), '2026-02-30T20:00:00.000Z'),
    (('history_count',), 19), (('history_count',), 20.0), (('history',), None),
    (('window','start'), '2026-04-02'), (('window','end'), '2026-07-01'),
    (('operation','id'), '40000'), (('operation','id'), m.SOURCE_SHA256+':40001'),
    (('operation','line_number'), 0), (('operation','line_number'), 47129),
    (('operation','line_number'), True), (('operation','occurrence'), 0),
    (('operation','occurrence'), 40001), (('operation','occurrence'), True),
    (('operation','original','quantity'), '0'), (('operation','original','quantity'), 2),
    (('operation','original','unit_price'), 'NaN'), (('operation','original','unit_price'), '0'),
    (('operation','original','line_total'), '241'), (('operation','original','supplier_id'), 'invalid'),
    (('operation','original','order_date'), '2025-12-31'), (('operation','original','order_date'), '2026-07-01'),
    (('history',0,'line_number'), 40000), (('history',1,'line_number'), 1),
    (('history',0,'occurrence'), 2), (('history',0,'original','order_date'), '2026-03-31'),
    (('history',0,'original','order_date'), '2026-06-30'), (('history',0,'original','order_date'), '2026-07-01'),
    (('history',0,'original','line_total'), '999'), (('history',0,'original','quantity'), '1.5'),
])
def test_invalid_snapshot(path, value):
    s = snapshot(); change(s, path, value)
    with pytest.raises(m.IntegratedError):
        m.prepare_imported_snapshot(s)


@pytest.mark.parametrize('path', [(), ('operation',), ('operation','original'), ('history',0), ('history',0,'original'), ('window',)])
def test_extra_keys_rejected(path):
    s = snapshot(); change(s, (*path, 'unexpected'), 'x')
    with pytest.raises(m.IntegratedError):
        m.prepare_imported_snapshot(s)


def test_missing_field_and_reordering():
    s = snapshot(); del s['operation']['original']['quality_rejected']
    with pytest.raises(m.IntegratedError): m.prepare_imported_snapshot(s)
    s = snapshot(); s['history'].reverse()
    with pytest.raises(m.IntegratedError): m.prepare_imported_snapshot(s)


def test_preserves_duplicate_observations_and_current_occurrence():
    s = snapshot(count=19)
    extra = copy.deepcopy(s['history'][-1]); extra.update(line_number=20, occurrence=2)
    s['history'].append(extra); s['history_count'] = 20
    s['operation']['occurrence'] = 2
    r = m.prepare_imported_snapshot(s)
    assert r['status'] == 'eligible' and r['support']['item'] == 20
    assert r['values'] == [batch_result(s)['feature_result']['features'][n] for n in MATRIX_FEATURES]
    s['history'][-1]['occurrence'] = 1
    with pytest.raises(m.IntegratedError): m.prepare_imported_snapshot(s)


def test_po_identity_conflicts_not_hidden():
    s = snapshot(); s['history'][0]['original']['po_id'] = s['operation']['original']['po_id']
    with pytest.raises(FeatureValidationError, match='current_operation_in_history'):
        m.prepare_imported_snapshot(s)
    s = snapshot(); s['history'][1]['original']['po_id'] = s['history'][0]['original']['po_id']; s['history'][1]['occurrence'] = 2
    with pytest.raises(FeatureValidationError, match='conflicting_identity'):
        m.prepare_imported_snapshot(s)


def test_context_outcomes_do_not_change_features():
    s = snapshot(); a = m.prepare_imported_snapshot(s)
    for e in s['history'] + [s['operation']]:
        e['original'].update(actual_delivery_date='2099-01-01', promised_delivery_date='2099-02-01', quality_rejected='changed', payment_terms='changed', on_contract='changed')
    b = m.prepare_imported_snapshot(s)
    for k in ('values', 'support', 'diagnostics', 'unavailability', 'status'):
        assert a[k] == b[k]
    assert a['history_sha256'] != b['history_sha256']


def test_imported_not_subject_to_manual_price_cap():
    s = snapshot(); s['operation']['original'].update(unit_price='1000000000', line_total='2000000000')
    assert m.prepare_imported_snapshot(s)['status'] == 'eligible'


def fake_artifact(monkeypatch, score=.5, wrong=False):
    calls = []
    def scoring(values, *, feature_names):
        calls.append((values, feature_names)); return score
    model = SimpleNamespace(artifact_id='wrong' if wrong else 'fixture-model', model_sha256='a'*64, score=scoring)
    artifact = SimpleNamespace(ARTIFACT_ID='fixture-model', TRUSTED_MODEL_SHA256='a'*64,
                               TRUSTED_METADATA_SHA256='b'*64, load_baseline=lambda: model)
    monkeypatch.setattr(m, '_artifact', lambda: artifact)
    return calls


def test_unavailable_never_loads_model(monkeypatch):
    def fail(): pytest.fail('model must not load')
    monkeypatch.setattr(m, '_artifact', fail)
    r = m.analyze_imported_snapshot(snapshot(count=19))
    assert r['status'] == 'unavailable' and r['score'] is None and r['values'] is None
    assert r['indicator'] == calibration.unavailable_indicator('analysis_unavailable')


def test_available_uses_shared_model_and_calibration(monkeypatch):
    calls = fake_artifact(monkeypatch)
    reference = object(); indicator = {'fixture': True}
    def load(**kwargs):
        assert kwargs == {'model_id':'fixture-model','model_sha256':'a'*64,'metadata_sha256':'b'*64}
        return reference
    def make(score, ref):
        assert score == .5 and ref is reference; return indicator
    monkeypatch.setattr(calibration, 'load_reference', load)
    monkeypatch.setattr(calibration, 'make_indicator', make)
    s = snapshot(); p = m.prepare_imported_snapshot(s); r = m.analyze_imported_snapshot(s)
    assert calls == [(p['values'], list(MATRIX_FEATURES))]
    assert r['status'] == 'available' and r['score'] == .5 and r['indicator'] == indicator
    assert r['model'] == {'id':'fixture-model','sha256':'a'*64,'metadata_sha256':'b'*64,'score_convention':'-score_samples'}


def test_missing_calibration_preserves_score(monkeypatch):
    fake_artifact(monkeypatch)
    def fail(**kwargs): raise calibration.CalibrationError('fixture')
    monkeypatch.setattr(calibration, 'load_reference', fail)
    r = m.analyze_imported_snapshot(snapshot())
    assert r['status'] == 'available' and r['score'] == .5
    assert r['indicator'] == calibration.unavailable_indicator('reference_unavailable')


@pytest.mark.parametrize('score,wrong', [(float('nan'),False),(float('inf'),False),(.5,True)])
def test_model_identity_and_score_guard(monkeypatch, score, wrong):
    fake_artifact(monkeypatch, score, wrong)
    with pytest.raises(m.IntegratedError): m.analyze_imported_snapshot(snapshot())


def registered(s):
    o = s['operation']['original']
    return {**{k:copy.deepcopy(s[k]) for k in ('source_sha256','source_count','published','history','history_count','window','snapshot_at')},
        'operation': {'id':'dfd8d067-5fd1-417b-b041-ca641a193301','idempotency_key':'f200e3bc-37f8-4ad5-ac9c-12f2ff750139',
        **{k:o[k] for k in ('order_date','item','supplier_id','business_unit','unit_price','line_total')},
        'quantity':int(o['quantity']),'recorded_at':'2026-12-01T19:00:00.000Z'}}


def test_registered_contract_preserved(monkeypatch):
    fake_artifact(monkeypatch)
    monkeypatch.setattr(calibration,'load_reference',lambda **kw: None)
    monkeypatch.setattr(calibration,'make_indicator',lambda score,ref: {'fixture':score})
    s = snapshot(); a = m.analyze_snapshot(registered(s)); b = m.analyze_imported_snapshot(s)
    assert a['contract'] == 'procurement-integrated/1.0' and a['action'] == 'analyze'
    assert 'operation_origin' not in a and a['operation_id'] != b['operation_id']
    assert set(b) == set(a) | {'operation_origin'}
    for k in set(a) - {'contract','action','operation_id'}: assert a[k] == b[k]


def run(payload):
    out = io.StringIO(); code = runner.main(io.BytesIO(payload), out)
    return code, json.loads(out.getvalue())


@pytest.mark.parametrize('action,func', [('analyze','analyze_snapshot'),('analyze-imported','analyze_imported_snapshot'),('import-source','import_source')])
def test_runner_dispatch(monkeypatch, action, func):
    expected = {'fixture':action}; calls=[]
    def fake(*args): calls.append(args); return expected
    monkeypatch.setattr(m,func,fake)
    request = {'contract':m.CONTRACT,'action':action}
    if action != 'import-source': request['snapshot'] = {'fixture':1}
    assert run(json.dumps(request).encode()) == (0, expected)
    assert calls == ([({'fixture':1},)] if action != 'import-source' else [()])


@pytest.mark.parametrize('payload', [
    b'{"contract":"procurement-integrated/1.0","action":"analyze-imported"}',
    b'{"contract":"procurement-integrated/1.0","action":"analyze-imported","snapshot":null}',
    b'{"contract":"procurement-integrated/1.0","action":"analyze-imported","snapshot":{},"extra":1}',
    b'{"contract":"procurement-integrated/1.0","action":"analyze-imported","snapshot":{"x":1,"x":2}}',
    b'{"contract":"procurement-integrated/1.0","action":"analyze-imported","snapshot":{"x":NaN}}',
    b'{"contract":"procurement-imported-analysis/1.0","action":"analyze-imported","snapshot":{}}',
])
def test_invalid_runner_requests(payload):
    assert run(payload) == (2, {'contract':m.CONTRACT,'status':'invalid_request','error':'INTEGRATED_REQUEST'})


def test_runner_sanitizes_errors(monkeypatch):
    def fail(s): raise RuntimeError('secret path')
    monkeypatch.setattr(m,'analyze_imported_snapshot',fail)
    payload = json.dumps({'contract':m.CONTRACT,'action':'analyze-imported','snapshot':{}}).encode()
    assert run(payload) == (1, {'contract':m.CONTRACT,'status':'technical_error','error':'INTEGRATED_EXECUTION'})
