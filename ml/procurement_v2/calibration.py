"""Percentile calibration for the fixed Procurement V2 Isolation Forest.

The indicator is an empirical percentile of -score_samples against a frozen,
out-of-fit 2025 reference population. It is not a fraud probability, accuracy
metric, approval rule, or classification threshold.
"""
import bisect
import hashlib
import json
import math
from pathlib import Path

from ml.procurement_v2.batch import BATCH_VERSION, MATRIX_FEATURES
from ml.procurement_v2.features import CONTRACT_VERSION

CALIBRATION_CONTRACT = "procurement-score-calibration/1.0"
CALIBRATION_ID = "procurement_v2_if_validation_2025_percentile_v1"
CALIBRATION_METHOD = "empirical_midrank_percentile"
INDICATOR_LABEL = "Indicador de risco estimado (0–100)"
SCORE_CONVENTION = "-score_samples"
SCORE_SEMANTICS = "statistical_anomaly"
MIN_REFERENCE_SCORES = 1000
REFERENCE_PERIOD = {
    "name": "validation_2025",
    "start": "2025-01-01",
    "end_exclusive": "2026-01-01",
}
SOURCE_SHA256 = "fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21"
SOURCE_COUNT = 47128
SOURCE_ORIGIN = "synthetic"
MONETARY_UNIT = "unspecified_source_unit"
REFERENCE_FIT_PERIOD = "development"
REFERENCE_PREVIOUSLY_EXPLORED = True
_REFERENCE_PATH = Path(__file__).resolve().parent / "artifacts" / "calibration_v1" / "reference_scores.json"
_REFERENCE_LIMIT = 16 * 1024 * 1024

# Set only after a locally generated reference has been inspected and reviewed.
# A sidecar checksum is deliberately not accepted as a trust anchor.
TRUSTED_REFERENCE_SHA256 = "8a377c74bdcb4f99923aa3ee424fad28c6da44da8a28584036f9ec589c2d923a"


class CalibrationError(ValueError):
    """Sanitized calibration contract or integrity failure."""


def _hash(value):
    return type(value) is str and len(value) == 64 and all(c in "0123456789abcdef" for c in value)


def _finite_nonnegative(value, code):
    if type(value) not in (int, float):
        raise CalibrationError(code)
    try:
        number = float(value)
    except (OverflowError, ValueError):
        raise CalibrationError(code) from None
    if not math.isfinite(number) or number < 0:
        raise CalibrationError(code)
    return number


def _scores(values, *, minimum=None):
    minimum = MIN_REFERENCE_SCORES if minimum is None else minimum
    if type(values) is not list or len(values) < minimum:
        raise CalibrationError("reference_population")
    result = []
    previous = None
    for value in values:
        number = _finite_nonnegative(value, "reference_scores")
        if previous is not None and number < previous:
            raise CalibrationError("reference_order")
        result.append(number)
        previous = number
    return result


def build_reference_document(scores, *, model_id, model_sha256, metadata_sha256,
                             eligible_scores, feature_names):
    """Build deterministic provenance metadata from already computed scores."""
    values = _scores(scores)
    if (model_id != "procurement_v2_isolation_forest_p5_9_v1"
            or not _hash(model_sha256) or not _hash(metadata_sha256)
            or type(eligible_scores) is not int or eligible_scores != len(values)
            or list(feature_names) != list(MATRIX_FEATURES)):
        raise CalibrationError("reference_provenance")
    return {
        "contract": CALIBRATION_CONTRACT,
        "calibration_id": CALIBRATION_ID,
        "indicator_label": INDICATOR_LABEL,
        "method": CALIBRATION_METHOD,
        "tie_method": "midrank",
        "score_convention": SCORE_CONVENTION,
        "score_semantics": SCORE_SEMANTICS,
        "source": {
            "sha256": SOURCE_SHA256,
            "rows": SOURCE_COUNT,
            "origin": SOURCE_ORIGIN,
            "monetary_unit": MONETARY_UNIT,
        },
        "model": {
            "id": model_id,
            "sha256": model_sha256,
            "metadata_sha256": metadata_sha256,
        },
        "features": {
            "contract": CONTRACT_VERSION,
            "batch_contract": BATCH_VERSION,
            "names": list(MATRIX_FEATURES),
        },
        "reference_population": {
            "period": dict(REFERENCE_PERIOD),
            "eligible_scores": len(values),
            "fit_period": REFERENCE_FIT_PERIOD,
            "blind_holdout": False,
            "previously_explored": REFERENCE_PREVIOUSLY_EXPLORED,
        },
        "scores": values,
    }


def validate_reference_document(document, *, model_id, model_sha256, metadata_sha256):
    """Validate exact schema and provenance before using reference scores."""
    expected_keys = {
        "contract", "calibration_id", "indicator_label", "method", "tie_method",
        "score_convention", "score_semantics", "source", "model", "features",
        "reference_population", "scores",
    }
    if type(document) is not dict or set(document) != expected_keys:
        raise CalibrationError("reference_structure")
    if (document["contract"] != CALIBRATION_CONTRACT
            or document["calibration_id"] != CALIBRATION_ID
            or document["indicator_label"] != INDICATOR_LABEL
            or document["method"] != CALIBRATION_METHOD
            or document["tie_method"] != "midrank"
            or document["score_convention"] != SCORE_CONVENTION
            or document["score_semantics"] != SCORE_SEMANTICS):
        raise CalibrationError("reference_contract")
    if document["source"] != {
        "sha256": SOURCE_SHA256, "rows": SOURCE_COUNT,
        "origin": SOURCE_ORIGIN, "monetary_unit": MONETARY_UNIT,
    }:
        raise CalibrationError("reference_source")
    if document["model"] != {
        "id": model_id, "sha256": model_sha256, "metadata_sha256": metadata_sha256,
    }:
        raise CalibrationError("reference_model")
    if document["features"] != {
        "contract": CONTRACT_VERSION, "batch_contract": BATCH_VERSION,
        "names": list(MATRIX_FEATURES),
    }:
        raise CalibrationError("reference_features")
    population = document["reference_population"]
    if population != {
        "period": REFERENCE_PERIOD, "eligible_scores": len(document["scores"])
        if type(document["scores"]) is list else None,
        "fit_period": REFERENCE_FIT_PERIOD, "blind_holdout": False,
        "previously_explored": REFERENCE_PREVIOUSLY_EXPLORED,
    }:
        raise CalibrationError("reference_population")
    return _scores(document["scores"])


def percentile_rank(score, reference_scores):
    """Return a 0–100 empirical midrank percentile; never a probability."""
    target = _finite_nonnegative(score, "target_score")
    values = _scores(reference_scores)
    lower = bisect.bisect_left(values, target)
    upper = bisect.bisect_right(values, target)
    return 100.0 * (lower + (upper - lower) / 2.0) / len(values)


def make_indicator(score, reference_document):
    """Return a presentation-safe indicator with its calibration provenance."""
    values = _scores(reference_document["scores"])
    indicator = percentile_rank(score, values)
    population = reference_document["reference_population"]
    return {
        "label": INDICATOR_LABEL,
        "value": indicator,
        "scale": "0-100",
        "method": CALIBRATION_METHOD,
        "status": "available",
        "reason": None,
        "interpretation": (
            "Percentil do score estatístico em relação à população histórica de referência; "
            "não representa probabilidade de fraude."
        ),
        "reference": {
            "calibration_id": CALIBRATION_ID,
            "period_start": population["period"]["start"],
            "period_end_exclusive": population["period"]["end_exclusive"],
            "sample_count": population["eligible_scores"],
            "blind_holdout": population["blind_holdout"],
            "previously_explored": population["previously_explored"],
            "source_sha256": reference_document["source"]["sha256"],
            "model_sha256": reference_document["model"]["sha256"],
        },
    }


def unavailable_indicator(reason):
    """Represent an unavailable percentile without fabricating a numeric value."""
    if reason not in ("analysis_unavailable", "reference_unavailable"):
        raise CalibrationError("indicator_reason")
    return {
        "label": INDICATOR_LABEL,
        "value": None,
        "scale": "0-100",
        "method": CALIBRATION_METHOD,
        "status": "unavailable",
        "reason": reason,
        "interpretation": (
            "O indicador não está disponível; não representa probabilidade de fraude."
        ),
        "reference": None,
    }


def load_reference(*, model_id, model_sha256, metadata_sha256):
    """Load only a fixed, hash-pinned local reference; never trust a sidecar."""
    expected = TRUSTED_REFERENCE_SHA256
    if not _hash(expected):
        raise CalibrationError("reference_trust_not_configured")
    path = _REFERENCE_PATH
    if path.resolve() != path.absolute():
        raise CalibrationError("reference_path")
    try:
        with path.open("rb") as stream:
            payload = stream.read(_REFERENCE_LIMIT + 1)
    except OSError:
        raise CalibrationError("reference_unavailable") from None
    if len(payload) > _REFERENCE_LIMIT:
        raise CalibrationError("reference_size")
    if hashlib.sha256(payload).hexdigest() != expected:
        raise CalibrationError("reference_hash")
    def unique_pairs(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("duplicate_key")
            result[key] = value
        return result

    try:
        document = json.loads(
            payload.decode("utf-8"),
            object_pairs_hook=unique_pairs,
            parse_constant=lambda _: (_ for _ in ()).throw(ValueError()),
        )
    except (ValueError, UnicodeError):
        raise CalibrationError("reference_json") from None
    validate_reference_document(
        document, model_id=model_id, model_sha256=model_sha256,
        metadata_sha256=metadata_sha256,
    )
    return document
