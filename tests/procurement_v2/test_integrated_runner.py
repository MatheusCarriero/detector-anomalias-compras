"""Internal CLI with mocked adapters and harmless isolated subprocesses only."""

import io
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from ml.procurement_v2 import integrated
from ml.procurement_v2 import integrated_runner as runner


def invoke(payload, *, args=()):
    out = io.StringIO()
    code = runner.main(io.BytesIO(payload if isinstance(payload, bytes) else json.dumps(payload).encode()), out, args)
    raw = out.getvalue()
    assert len(raw.splitlines()) == 1
    return code, json.loads(raw)


@pytest.fixture(autouse=True)
def forbid_actual_execution(monkeypatch):
    monkeypatch.setattr(integrated, "import_source", lambda: pytest.fail("source read forbidden"))
    monkeypatch.setattr(integrated, "analyze_snapshot", lambda value: pytest.fail("model execution forbidden"))


@pytest.mark.parametrize("payload", [b"{", b"{}\n{}", b"", b"\xff", b"[]", b"null",
    {"contract": runner.CONTRACT, "action": "fit"},
    {"contract": "unknown", "action": "import-source"},
    {"contract": runner.CONTRACT, "action": "analyze"},
    {"contract": runner.CONTRACT, "action": "analyze", "snapshot": []},
    {"contract": runner.CONTRACT, "action": "import-source", "path": "/tmp/model"},
    b'{"contract":"procurement-integrated/1.0","action":"import-source","action":"analyze"}',
    b'{"contract":"procurement-integrated/1.0","action":"analyze","snapshot":{"x":NaN}}',
])
def test_invalid_protocol_rejected_without_dispatch(payload):
    code, result = invoke(payload)
    assert code == 2 and result == {"contract": runner.CONTRACT, "status": "invalid_request", "error": "INTEGRATED_REQUEST"}


def test_arguments_and_bounded_input(monkeypatch):
    request = {"contract": runner.CONTRACT, "action": "import-source"}
    assert invoke(request, args=("--path",))[0] == 2
    monkeypatch.setattr(runner, "INPUT_LIMIT", 10)
    assert invoke(request)[0] == 2


@pytest.mark.parametrize("action", ["import-source", "analyze"])
def test_single_dispatch_and_deterministic_output(action, monkeypatch):
    calls = []

    def dispatch(*args):
        calls.append(args)
        print("internal debug path/password")
        print("internal stderr", file=sys.stderr)
        return {"contract": runner.CONTRACT, "status": "unavailable", "score": None}

    monkeypatch.setattr(integrated, "import_source" if action == "import-source" else "analyze_snapshot", dispatch)
    request = {"contract": runner.CONTRACT, "action": action}
    if action == "analyze":
        request["snapshot"] = {"fixture": True}
    first = invoke(request)
    assert first == invoke(request)
    assert first[0] == 0 and first[1]["score"] is None and len(calls) == 2


@pytest.mark.parametrize("error", [ValueError("model hash /secret/path"), integrated.IntegratedError("SOURCE_HASH"),
                                   OSError("password=secret"), RuntimeError("incompatible model")])
def test_adapter_failures_are_sanitized_technical_errors(error, monkeypatch):
    def fail():
        raise error
    monkeypatch.setattr(integrated, "import_source", fail)
    code, result = invoke({"contract": runner.CONTRACT, "action": "import-source"})
    assert code == 1 and result == {"contract": runner.CONTRACT, "status": "technical_error", "error": "INTEGRATED_EXECUTION"}


def test_output_limit_and_nonfinite_results(monkeypatch):
    request = {"contract": runner.CONTRACT, "action": "import-source"}
    monkeypatch.setattr(integrated, "import_source", lambda: {"result": "x" * 100})
    monkeypatch.setattr(runner, "OUTPUT_LIMIT", 50)
    assert invoke(request) == (1, {"contract": runner.CONTRACT, "status": "technical_error", "error": "INTEGRATED_OUTPUT"})
    monkeypatch.setattr(runner, "OUTPUT_LIMIT", 1000)
    monkeypatch.setattr(integrated, "import_source", lambda: {"score": float("nan")})
    assert invoke(request)[1]["error"] == "INTEGRATED_EXECUTION"


def test_discard_does_not_retain_diagnostics():
    sink = runner._Discard()
    assert sink.write("x" * 100_000) == 100_000
    assert vars(sink) == {}
    assert sink.flush() is None


def test_real_isolated_subprocess_rejects_request_without_model_or_dataset(tmp_path):
    script = Path(runner.__file__).resolve()
    env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "TEMP", "TMP") if key in os.environ}
    result = subprocess.run([sys.executable, "-I", "-B", str(script)], input=b'{"contract":"bad"}',
                            capture_output=True, cwd=tmp_path, env=env, timeout=20, check=False)
    assert result.returncode == 2 and result.stderr == b""
    assert json.loads(result.stdout)["error"] == "INTEGRATED_REQUEST"
    assert list(tmp_path.iterdir()) == []


def test_import_has_no_io_training_or_loading_side_effects(tmp_path):
    root = str(Path(runner.__file__).resolve().parents[2])
    code = f"""
import sys
sys.path.insert(0, {root!r})
from ml.procurement_v2 import integrated_runner, integrated
assert not any(m.startswith(('sklearn', 'joblib', 'ml.procurement_v2.artifact', 'ml.procurement_v2.baseline')) for m in sys.modules)
print('SAFE')
"""
    result = subprocess.run([sys.executable, "-I", "-B", "-c", code], capture_output=True,
                            cwd=tmp_path, timeout=20, check=False, text=True)
    assert result.returncode == 0 and result.stdout == "SAFE\n" and result.stderr == ""
    assert list(tmp_path.iterdir()) == []


def test_real_cli_can_prepare_unavailable_without_source_or_model(tmp_path):
    snapshot = {
        "source_sha256": integrated.SOURCE_SHA256, "source_count": 47128, "published": True,
        "operation": {"id": "11111111-1111-4111-8111-111111111111",
                      "idempotency_key": "22222222-2222-4222-8222-222222222222",
                      "order_date": "2025-02-01", "item": "Fixture material (unit)",
                      "supplier_id": "SUP-001", "business_unit": "Manufacturing",
                      "quantity": 2, "unit_price": "60.00", "line_total": "120.00",
                      "recorded_at": "2026-11-29T10:00:00.000Z"},
        "history": [], "history_count": 0,
        "window": {"start": "2024-11-03", "end": "2025-02-01"},
        "snapshot_at": "2026-11-29T10:00:01.000Z",
    }
    request = {"contract": runner.CONTRACT, "action": "analyze", "snapshot": snapshot}
    env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "TEMP", "TMP") if key in os.environ}
    result = subprocess.run([sys.executable, "-I", "-B", str(Path(runner.__file__).resolve())],
                            input=json.dumps(request), capture_output=True, text=True,
                            cwd=tmp_path, env=env, timeout=20, check=False)
    assert result.returncode == 0 and result.stderr == ""
    response = json.loads(result.stdout)
    assert response["status"] == "unavailable" and response["model"] is None and response["score"] is None
    assert response["support"]["item"] == 0
    assert response["unavailability"]["price_to_item_median_90d"] == "insufficient_history"
    assert list(tmp_path.iterdir()) == []
