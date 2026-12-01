"""Database-snapshot adapter tests: no database, file source or real estimator."""

import copy
import hashlib
import json
from datetime import date, timedelta
from decimal import Decimal
from types import SimpleNamespace

import pytest

from ml.procurement_v2 import calibration, integrated
from ml.procurement_v2.batch import MATRIX_FEATURES
from ml.procurement_v2.features import prepare_features


def raw_row(index=1, day="2025-01-02", price="50.00", quantity="2"):
    return {
        "po_id": f"PO-FIXTURE-{index}", "order_date": day,
        "promised_delivery_date": "2025-02-01", "actual_delivery_date": "2025-02-02",
        "supplier_id": "SUP-001", "supplier_name": "Synthetic supplier",
        "supplier_country": "Synthetic country", "category": "Synthetic material",
        "item": "Fixture material (unit)", "business_unit": "Manufacturing",
        "unit_price": price, "quantity": quantity,
        "line_total": str(Decimal(price) * int(quantity)), "payment_terms": "Net 30",
        "on_contract": "True", "quality_rejected": "False",
    }


@pytest.fixture
def snapshot():
    rows = [{"line_number": i, "occurrence": 1,
             "original": raw_row(i, (date(2025, 1, 1) + timedelta(days=i)).isoformat())}
            for i in range(1, 31)]
    return {
        "source_sha256": integrated.SOURCE_SHA256, "source_count": 47128, "published": True,
        "operation": {"id": "11111111-1111-4111-8111-111111111111",
                      "idempotency_key": "22222222-2222-4222-8222-222222222222",
                      "order_date": "2025-02-01", "item": "Fixture material (unit)",
                      "supplier_id": "SUP-001", "business_unit": "Manufacturing",
                      "quantity": 2, "unit_price": "60.00", "line_total": "120.00",
                      "recorded_at": "2026-11-29T10:00:00.000Z"},
        "history": rows, "history_count": 30,
        "window": {"start": "2024-11-03", "end": "2025-02-01"},
        "snapshot_at": "2026-11-29T10:00:01.000Z",
    }


def fake_artifact(score=0.42):
    calls = []
    model = SimpleNamespace(artifact_id="fixture-model", model_sha256="a" * 64)

    def scoring(values, *, feature_names):
        calls.append((values, feature_names))
        return score

    model.score = scoring
    return SimpleNamespace(ARTIFACT_ID=model.artifact_id, TRUSTED_MODEL_SHA256=model.model_sha256,
                           TRUSTED_METADATA_SHA256="b" * 64, load_baseline=lambda: model), calls


def test_canonical_preparation_and_feature_order_without_model_or_source_reads(snapshot, monkeypatch):
    monkeypatch.setattr(integrated, "_artifact", lambda: pytest.fail("model forbidden"))
    monkeypatch.setattr(integrated, "_read_source_bytes", lambda: pytest.fail("CSV forbidden"))
    result = integrated.prepare_snapshot(snapshot)
    assert result["status"] == "eligible"
    assert result["feature_names"] == list(MATRIX_FEATURES)
    assert result["values"] == [1.2, 1.0, 0.0, 30, 30]
    assert result["support"] == {"window": 30, "item": 30, "supplier": 30,
                                 "supplier_item": 30, "business_unit": 30}
    assert result["diagnostics"]["item"]["unit_price"]["median"] == 50
    assert result["unavailability"]["price_iqr_distance_90d"] == "zero_iqr"
    assert result["origin"] == "synthetic" and result["retrospective"] is True


def test_same_canonical_calculator_for_database_and_original_source_projection(snapshot):
    source = integrated.source_identity()
    identity = {key: source[key] for key in ("source_id", "source_version", "entity_namespace")}
    history = [{**identity, **{k: e["original"][k] for k in
                             ("po_id", "order_date", "supplier_id", "item", "business_unit")},
                "quantity": int(e["original"]["quantity"]),
                "unit_price": Decimal(e["original"]["unit_price"]),
                "line_total": Decimal(e["original"]["line_total"])} for e in snapshot["history"]]
    operation = {**identity, "po_id": "new:" + snapshot["operation"]["id"],
                 **{k: snapshot["operation"][k] for k in ("order_date", "supplier_id", "item", "business_unit", "quantity")},
                 "unit_price": Decimal("60.00"), "line_total": Decimal("120.00")}
    expected = prepare_features(operation, history, source=source,
                                coverage={**identity, "start_date": "2023-01-01", "end_date": "2026-06-30", "complete": True})
    result = integrated.prepare_snapshot(snapshot)
    assert result["values"] == [expected["features"][name] for name in MATRIX_FEATURES]
    assert result["diagnostics"] == expected["diagnostics"]
    assert result["unavailability"] == expected["unavailability"]


def test_one_mock_score_no_sign_inversion_and_no_mutation(snapshot, monkeypatch):
    artifact, calls = fake_artifact()
    monkeypatch.setattr(integrated, "_artifact", lambda: artifact)
    before = copy.deepcopy(snapshot)
    result = integrated.analyze_snapshot(snapshot)
    assert result["status"] == "available" and result["score"] == 0.42
    assert calls == [([1.2, 1.0, 0.0, 30, 30], list(MATRIX_FEATURES))]
    assert result["model"] == {"id": "fixture-model", "sha256": "a" * 64,
                               "metadata_sha256": "b" * 64, "score_convention": "-score_samples"}
    assert snapshot == before


@pytest.mark.parametrize("count", [0, 19, 20])
def test_history_support_and_unavailable_never_loads_model(snapshot, monkeypatch, count):
    snapshot["history"] = snapshot["history"][:count]
    snapshot["history_count"] = count
    artifact, calls = fake_artifact()
    monkeypatch.setattr(integrated, "_artifact", lambda: artifact if count == 20 else pytest.fail("must not load"))
    result = integrated.analyze_snapshot(snapshot)
    assert result["status"] == ("available" if count == 20 else "unavailable")
    if count < 20:
        assert result["values"] is None and result["model"] is None and result["score"] is None
        assert result["unavailability"]["price_to_item_median_90d"] == "insufficient_history"
        assert result["indicator"]["status"] == "unavailable"
        assert result["indicator"]["reason"] == "analysis_unavailable"
        assert result["indicator"]["value"] is None
        assert calls == []


def test_partial_initial_window_is_unavailable(snapshot, monkeypatch):
    snapshot["operation"]["order_date"] = "2023-02-01"
    snapshot["window"] = {"start": "2022-11-03", "end": "2023-02-01"}
    snapshot["history"] = []
    snapshot["history_count"] = 0
    monkeypatch.setattr(integrated, "_artifact", lambda: pytest.fail("must not load"))
    result = integrated.analyze_snapshot(snapshot)
    assert result["status"] == "unavailable" and result["coverage"]["status"] == "partial_window"
    assert set(result["unavailability"].values()) == {"partial_window"}


@pytest.mark.parametrize("mutation", [
    lambda s: s.update(source_sha256="0" * 64),
    lambda s: s.update(published=False),
    lambda s: s.update(source_count=47127),
    lambda s: s.update(history_count=29),
    lambda s: s.update(snapshot_at="2026-11-29T09:00:00.000Z"),
    lambda s: s["operation"].update(currency="BRL"),
    lambda s: s["operation"].update(order_date="2026-11-29"),
    lambda s: s["operation"].update(order_date="2022-12-31"),
    lambda s: s["operation"].update(id="path/to/model"),
    lambda s: s["operation"].update(quantity=True),
    lambda s: s["operation"].update(unit_price="NaN"),
    lambda s: s["operation"].update(unit_price="1e2"),
    lambda s: s["operation"].update(line_total="120.01"),
    lambda s: s["window"].update(start="2024-11-04"),
    lambda s: s["history"][0]["original"].update(order_date="2025-02-01"),
    lambda s: s["history"][0]["original"].update(order_date="2025-02-02"),
    lambda s: s["history"][0]["original"].update(order_date="2024-11-02"),
    lambda s: s["history"][0]["original"].update(unit_price="49.00"),
    lambda s: s["history"][0].update(line_number=0),
    lambda s: s["history"][0].update(line_number=47129),
    lambda s: s["history"][0].update(occurrence=2),
    lambda s: s["history"][1].update(line_number=1),
])
def test_incompatible_snapshot_refused_before_model(snapshot, monkeypatch, mutation):
    monkeypatch.setattr(integrated, "_artifact", lambda: pytest.fail("model forbidden"))
    mutation(snapshot)
    with pytest.raises(integrated.IntegratedError):
        integrated.analyze_snapshot(snapshot)


def test_duplicate_occurrences_retained_and_row_order_independent(snapshot):
    duplicate = copy.deepcopy(snapshot["history"][0])
    duplicate.update(line_number=31, occurrence=2)
    snapshot["history"].append(duplicate)
    snapshot["history_count"] = 31
    a = integrated.prepare_snapshot(snapshot)
    snapshot["history"].reverse()
    b = integrated.prepare_snapshot(snapshot)
    assert a == b and a["support"]["window"] == 31


def test_context_only_post_delivery_values_do_not_affect_features(snapshot):
    before = integrated.prepare_snapshot(snapshot)
    for row in snapshot["history"]:
        row["original"].update(actual_delivery_date="", quality_rejected="True", on_contract="False")
    after = integrated.prepare_snapshot(snapshot)
    assert before["values"] == after["values"]
    assert before["history_sha256"] != after["history_sha256"]


@pytest.mark.parametrize("score", [float("nan"), float("inf"), True, "0.42"])
def test_invalid_mock_score_is_technical_failure(snapshot, monkeypatch, score):
    artifact, _ = fake_artifact(score)
    monkeypatch.setattr(integrated, "_artifact", lambda: artifact)
    with pytest.raises(integrated.IntegratedError, match="MODEL_SCORE"):
        integrated.analyze_snapshot(snapshot)


def test_source_hash_is_checked_before_csv_parse(monkeypatch):
    monkeypatch.setattr(integrated, "_read_source_bytes", lambda: b"malformed,untrusted")
    with pytest.raises(integrated.IntegratedError, match="SOURCE_HASH"):
        integrated.import_source()


def test_import_preserves_original_text_and_occurrences_with_trusted_test_pin(monkeypatch):
    import csv
    import io

    row = raw_row()
    stream = io.StringIO(newline="")
    writer = csv.DictWriter(stream, fieldnames=integrated.COLUMNS)
    writer.writeheader()
    writer.writerows([row, row])
    payload = stream.getvalue().encode()
    monkeypatch.setattr(integrated, "_read_source_bytes", lambda: payload)
    monkeypatch.setattr(integrated, "SOURCE_SHA256", hashlib.sha256(payload).hexdigest())
    monkeypatch.setattr(integrated, "SOURCE_COUNT", 2)
    monkeypatch.setattr(integrated, "START_DATE", row["order_date"])
    monkeypatch.setattr(integrated, "END_DATE", row["order_date"])
    result = integrated.import_source()
    assert result["rows"] == [{"line_number": 1, "occurrence": 1, "original": row},
                               {"line_number": 2, "occurrence": 2, "original": row}]
    assert result["row_count"] == 2
    monkeypatch.setattr(integrated, "SOURCE_COUNT", 3)
    with pytest.raises(integrated.IntegratedError, match="SOURCE_COMPLETENESS"):
        integrated.import_source()


def test_snapshot_hash_covers_preserved_source_rows(snapshot):
    result = integrated.prepare_snapshot(snapshot)
    canonical = json.dumps(snapshot["history"], ensure_ascii=True, sort_keys=True, separators=(",", ":"))
    assert result["history_sha256"] == hashlib.sha256(canonical.encode("ascii")).hexdigest()


def test_model_identity_checked_before_scoring(snapshot, monkeypatch):
    artifact, calls = fake_artifact()
    model = artifact.load_baseline()
    model.model_sha256 = "c" * 64
    monkeypatch.setattr(integrated, "_artifact", lambda: artifact)
    with pytest.raises(integrated.IntegratedError, match="MODEL_IDENTITY"):
        integrated.analyze_snapshot(snapshot)
    assert calls == []


@pytest.mark.parametrize("quantity,price", [(1_000_001, "1.00"), (1, "1000000000")])
def test_operation_matches_server_numeric_limits(snapshot, quantity, price):
    snapshot["operation"].update(quantity=quantity, unit_price=price,
                                 line_total=str(Decimal(price) * quantity))
    with pytest.raises(integrated.IntegratedError):
        integrated.prepare_snapshot(snapshot)


def test_decimal_integrity_is_independent_of_callers_precision(snapshot):
    from decimal import localcontext

    with localcontext() as context:
        context.prec = 2
        snapshot["operation"].update(quantity=123, unit_price="0.123456", line_total="15.185088")
        result = integrated.prepare_snapshot(snapshot)
    assert result["status"] == "eligible"


@pytest.mark.parametrize("config", ["", "include-system-site-packages = true",
                                    "# include-system-site-packages = false",
                                    "include-system-site-packages = false\ninclude-system-site-packages = true"])
def test_isolation_rejects_global_or_misleading_environment(tmp_path, monkeypatch, config):
    (tmp_path / "pyvenv.cfg").write_text(config)
    monkeypatch.setattr(integrated.sys, "prefix", str(tmp_path))
    monkeypatch.setattr(integrated.sys, "base_prefix", str(tmp_path / "base"))
    with pytest.raises(integrated.IntegratedError, match="ENVIRONMENT_NOT_ISOLATED"):
        integrated._isolated_environment()


def test_isolation_checks_resolved_package_location(tmp_path, monkeypatch):
    (tmp_path / "pyvenv.cfg").write_text("include-system-site-packages = false\n")
    monkeypatch.setattr(integrated.sys, "prefix", str(tmp_path))
    monkeypatch.setattr(integrated.sys, "base_prefix", str(tmp_path / "base"))
    monkeypatch.setattr(integrated.sys, "path", [str(tmp_path), str(tmp_path / "Lib/site-packages")])
    monkeypatch.setattr(integrated.importlib.util, "find_spec", lambda name: SimpleNamespace(origin=str(tmp_path / f"Lib/site-packages/{name}/__init__.py")))
    integrated._isolated_environment()
    monkeypatch.setattr(integrated.importlib.util, "find_spec", lambda name: SimpleNamespace(origin=str(tmp_path.parent / "global/site-packages/x.py")))
    with pytest.raises(integrated.IntegratedError, match="ENVIRONMENT_NOT_ISOLATED"):
        integrated._isolated_environment()


def test_isolation_rejects_global_site_path_even_with_local_modules(tmp_path, monkeypatch):
    (tmp_path / "pyvenv.cfg").write_text("include-system-site-packages = false\n")
    monkeypatch.setattr(integrated.sys, "prefix", str(tmp_path))
    monkeypatch.setattr(integrated.sys, "base_prefix", str(tmp_path / "base"))
    monkeypatch.setattr(integrated.sys, "path", [str(tmp_path.parent / "global/site-packages")])
    with pytest.raises(integrated.IntegratedError, match="ENVIRONMENT_NOT_ISOLATED"):
        integrated._isolated_environment()



def test_indicator_is_calculated_from_the_pinned_reference(snapshot, monkeypatch):
    artifact, _ = fake_artifact()
    reference = {"fixture": "reference"}
    expected = {
        "label": calibration.INDICATOR_LABEL, "value": 87.5, "scale": "0-100",
        "method": calibration.CALIBRATION_METHOD, "status": "available", "reason": None,
        "interpretation": "Percentil do score estatístico em relação à população histórica de referência; não representa probabilidade de fraude.",
        "reference": {"sample_count": 13386},
    }
    calls = []
    monkeypatch.setattr(integrated, "_artifact", lambda: artifact)
    monkeypatch.setattr(calibration, "load_reference", lambda **kwargs: reference)
    monkeypatch.setattr(calibration, "make_indicator",
                        lambda score, document: calls.append((score, document)) or expected)

    result = integrated.analyze_snapshot(snapshot)

    assert result["score"] == 0.42
    assert result["indicator"] == expected
    assert calls == [(0.42, reference)]


def test_missing_reference_preserves_raw_score_but_marks_indicator_unavailable(snapshot, monkeypatch):
    artifact, _ = fake_artifact()
    monkeypatch.setattr(integrated, "_artifact", lambda: artifact)

    def missing_reference(**kwargs):
        raise calibration.CalibrationError("reference_hash")

    monkeypatch.setattr(calibration, "load_reference", missing_reference)
    result = integrated.analyze_snapshot(snapshot)

    assert result["status"] == "available"
    assert result["score"] == 0.42
    assert result["indicator"]["status"] == "unavailable"
    assert result["indicator"]["reason"] == "reference_unavailable"
    assert result["indicator"]["value"] is None
