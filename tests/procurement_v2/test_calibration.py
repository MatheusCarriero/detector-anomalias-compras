"""Percentile calibration contract tests; no real artifact, CSV, database or fit."""
import hashlib
import json

import pytest

from ml.procurement_v2 import calibration


def reference(scores=None):
    scores = list(range(1000)) if scores is None else scores
    return calibration.build_reference_document(
        scores,
        model_id="procurement_v2_isolation_forest_p5_9_v1",
        model_sha256="a" * 64,
        metadata_sha256="b" * 64,
        eligible_scores=len(scores),
        feature_names=calibration.MATRIX_FEATURES,
    )


def test_reference_document_has_explicit_non_probability_semantics():
    document = reference()
    assert document["indicator_label"] == "Indicador de risco estimado (0–100)"
    assert document["method"] == "empirical_midrank_percentile"
    assert document["score_convention"] == "-score_samples"
    assert document["score_semantics"] == "statistical_anomaly"
    assert document["reference_population"]["blind_holdout"] is False
    assert document["reference_population"]["previously_explored"] is True
    assert "probability" not in document["score_semantics"]


def test_midrank_percentile_handles_below_inside_ties_and_above(monkeypatch):
    monkeypatch.setattr(calibration, "MIN_REFERENCE_SCORES", 4)
    values = [0.1, 0.2, 0.2, 0.4]
    assert calibration.percentile_rank(0.0, values) == 0.0
    assert calibration.percentile_rank(0.1, values) == 12.5
    assert calibration.percentile_rank(0.2, values) == 50.0
    assert calibration.percentile_rank(0.3, values) == 75.0
    assert calibration.percentile_rank(0.4, values) == 87.5
    assert calibration.percentile_rank(0.5, values) == 100.0


@pytest.mark.parametrize("score", [True, False, "0.2", None, float("nan"), float("inf"), -0.1])
def test_invalid_target_scores_are_rejected(monkeypatch, score):
    monkeypatch.setattr(calibration, "MIN_REFERENCE_SCORES", 2)
    with pytest.raises(calibration.CalibrationError, match="target_score"):
        calibration.percentile_rank(score, [0.1, 0.2])


@pytest.mark.parametrize("scores", [
    [], [0.1], [0.2, 0.1], [0.1, float("nan")], [0.1, float("inf")],
    [0.1, -0.1], [True, 0.2], ["0.1", 0.2],
])
def test_invalid_reference_scores_are_rejected(monkeypatch, scores):
    monkeypatch.setattr(calibration, "MIN_REFERENCE_SCORES", 2)
    with pytest.raises(calibration.CalibrationError):
        calibration.percentile_rank(0.15, scores)


def test_reference_document_rejects_changed_provenance():
    document = reference()
    document["model"]["sha256"] = "c" * 64
    with pytest.raises(calibration.CalibrationError, match="reference_model"):
        calibration.validate_reference_document(
            document, model_id="procurement_v2_isolation_forest_p5_9_v1",
            model_sha256="a" * 64, metadata_sha256="b" * 64,
        )


def test_reference_document_rejects_blind_holdout_claim():
    document = reference()
    document["reference_population"]["blind_holdout"] = True
    with pytest.raises(calibration.CalibrationError, match="reference_population"):
        calibration.validate_reference_document(
            document, model_id="procurement_v2_isolation_forest_p5_9_v1",
            model_sha256="a" * 64, metadata_sha256="b" * 64,
        )


def test_make_indicator_is_traceable_and_not_a_probability():
    document = reference()
    indicator = calibration.make_indicator(1000.0, document)
    assert indicator["label"] == "Indicador de risco estimado (0–100)"
    assert indicator["scale"] == "0-100"
    assert indicator["method"] == "empirical_midrank_percentile"
    assert indicator["status"] == "available"
    assert indicator["reason"] is None
    assert indicator["value"] == 100.0
    assert indicator["reference"]["sample_count"] == 1000
    assert indicator["reference"]["blind_holdout"] is False
    assert "não representa probabilidade de fraude" in indicator["interpretation"]


def test_loader_refuses_unconfigured_hash_before_file_access(monkeypatch):
    monkeypatch.setattr(calibration, "TRUSTED_REFERENCE_SHA256", None)
    monkeypatch.setattr(calibration, "_REFERENCE_PATH", None)
    with pytest.raises(calibration.CalibrationError, match="reference_trust_not_configured"):
        calibration.load_reference(
            model_id="procurement_v2_isolation_forest_p5_9_v1",
            model_sha256="a" * 64, metadata_sha256="b" * 64,
        )


def test_loader_rejects_tampered_reference(tmp_path, monkeypatch):
    path = tmp_path / "reference_scores.json"
    path.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(calibration, "_REFERENCE_PATH", path)
    monkeypatch.setattr(calibration, "TRUSTED_REFERENCE_SHA256", "a" * 64)
    with pytest.raises(calibration.CalibrationError, match="reference_hash"):
        calibration.load_reference(
            model_id="procurement_v2_isolation_forest_p5_9_v1",
            model_sha256="a" * 64, metadata_sha256="b" * 64,
        )


def test_loader_accepts_exact_pinned_document(tmp_path, monkeypatch):
    document = reference()
    payload = (json.dumps(document, ensure_ascii=True, allow_nan=False, sort_keys=True,
                          separators=(",", ":")) + "\n").encode()
    path = tmp_path / "reference_scores.json"
    path.write_bytes(payload)
    monkeypatch.setattr(calibration, "_REFERENCE_PATH", path)
    monkeypatch.setattr(calibration, "TRUSTED_REFERENCE_SHA256", hashlib.sha256(payload).hexdigest())
    loaded = calibration.load_reference(
        model_id="procurement_v2_isolation_forest_p5_9_v1",
        model_sha256="a" * 64, metadata_sha256="b" * 64,
    )
    assert loaded == document


def test_unavailable_indicator_never_invents_a_value():
    indicator = calibration.unavailable_indicator("reference_unavailable")
    assert indicator["label"] == "Indicador de risco estimado (0–100)"
    assert indicator["status"] == "unavailable"
    assert indicator["value"] is None
    assert indicator["reference"] is None
    assert indicator["reason"] == "reference_unavailable"
