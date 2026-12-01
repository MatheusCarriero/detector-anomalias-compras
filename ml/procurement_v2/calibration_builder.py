"""Offline builder for the fixed Procurement V2 percentile reference.

Reads only the pinned synthetic CSV and the already trusted, frozen model.
It does not fit, retrain, update the database, or overwrite an existing bundle.
"""
import hashlib
import json
from decimal import Decimal
from pathlib import Path

from ml.procurement_v2 import calibration, integrated
from ml.procurement_v2.batch import MATRIX_FEATURES, PERIODS, prepare_batch


def _source_rows(document):
    if (type(document) is not dict or document.get("contract") != integrated.CONTRACT
            or document.get("action") != "import-source"
            or document.get("source_sha256") != integrated.SOURCE_SHA256
            or document.get("row_count") != integrated.SOURCE_COUNT
            or type(document.get("rows")) is not list
            or len(document["rows"]) != integrated.SOURCE_COUNT):
        raise calibration.CalibrationError("source_contract")
    identity = integrated.source_identity()
    rows = []
    for entry in document["rows"]:
        if (type(entry) is not dict or set(entry) != {"line_number", "occurrence", "original"}
                or type(entry["line_number"]) is not int or type(entry["occurrence"]) is not int
                or type(entry["original"]) is not dict):
            raise calibration.CalibrationError("source_rows")
        raw = entry["original"]
        try:
            rows.append({
                **{key: identity[key] for key in ("source_id", "source_version", "entity_namespace")},
                "po_id": raw["po_id"],
                "order_date": raw["order_date"],
                "supplier_id": raw["supplier_id"],
                "item": raw["item"],
                "business_unit": raw["business_unit"],
                "unit_price": Decimal(raw["unit_price"]),
                "quantity": int(raw["quantity"]),
                "line_total": Decimal(raw["line_total"]),
                "category": raw["category"],
            })
        except (KeyError, TypeError, ValueError):
            raise calibration.CalibrationError("source_rows") from None
    return rows, identity


def build_reference():
    """Score eligible validation_2025 rows with the pinned model, without fitting."""
    integrated._isolated_environment()
    source_document = integrated.import_source()
    rows, identity = _source_rows(source_document)
    coverage = {
        **{key: identity[key] for key in ("source_id", "source_version", "entity_namespace")},
        "start_date": integrated.START_DATE,
        "end_date": integrated.END_DATE,
        "complete": True,
    }
    batch = prepare_batch(rows, source=identity, coverage=coverage)
    period = next((entry for entry in PERIODS if entry[0] == calibration.REFERENCE_PERIOD["name"]), None)
    if period is None or period[1:] != (
        calibration.REFERENCE_PERIOD["start"], calibration.REFERENCE_PERIOD["end_exclusive"],
    ):
        raise calibration.CalibrationError("reference_period")
    matrix = batch["matrices"][period[0]]
    eligible = batch["summary"][period[0]]["eligible"]
    if eligible != len(matrix["values"]) or eligible != len(matrix["trace"]):
        raise calibration.CalibrationError("reference_population")
    artifact = integrated._artifact()
    model = artifact.load_baseline()
    if (model.artifact_id != artifact.ARTIFACT_ID
            or model.model_sha256 != artifact.TRUSTED_MODEL_SHA256):
        raise calibration.CalibrationError("reference_model")
    scores = sorted(model.score_many(matrix["values"], feature_names=MATRIX_FEATURES))
    return calibration.build_reference_document(
        scores,
        model_id=artifact.ARTIFACT_ID,
        model_sha256=artifact.TRUSTED_MODEL_SHA256,
        metadata_sha256=artifact.TRUSTED_METADATA_SHA256,
        eligible_scores=eligible,
        feature_names=MATRIX_FEATURES,
    )


def write_reference(document):
    """Write once to the fixed ignored artifact path; never overwrite."""
    try:
        model = document["model"]
        calibration.validate_reference_document(
            document, model_id=model["id"], model_sha256=model["sha256"],
            metadata_sha256=model["metadata_sha256"],
        )
    except (KeyError, TypeError):
        raise calibration.CalibrationError("reference_document") from None
    payload = (
        json.dumps(document, ensure_ascii=True, allow_nan=False, sort_keys=True, separators=(",", ":")) + "\n"
    ).encode("utf-8")
    if len(payload) > calibration._REFERENCE_LIMIT:
        raise calibration.CalibrationError("reference_size")
    directory = calibration._REFERENCE_PATH.parent
    if directory.resolve() != directory.absolute():
        raise calibration.CalibrationError("reference_path")
    try:
        directory.mkdir(parents=True, exist_ok=False)
    except FileExistsError:
        raise calibration.CalibrationError("reference_exists") from None
    path = calibration._REFERENCE_PATH
    if path.resolve() != path.absolute():
        raise calibration.CalibrationError("reference_path")
    try:
        with path.open("xb") as stream:
            stream.write(payload)
            stream.flush()
    except OSError:
        raise calibration.CalibrationError("reference_write") from None
    return {
        "contract": calibration.CALIBRATION_CONTRACT,
        "status": "created",
        "path": path.relative_to(Path(__file__).resolve().parents[2]).as_posix(),
        "sha256": hashlib.sha256(payload).hexdigest(),
        "sample_count": document["reference_population"]["eligible_scores"],
        "period": document["reference_population"]["period"],
        "model_sha256": document["model"]["sha256"],
        "source_sha256": document["source"]["sha256"],
        "blind_holdout": False,
        "previously_explored": True,
    }


def build_and_write():
    return write_reference(build_reference())
