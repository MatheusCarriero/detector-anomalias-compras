"""Separate retrospective integration. No database, training or IO on import.

Snapshots come ONLY from the trusted internal PostgreSQL reader, not an HTTP
upload. Their hash identifies observed bytes; it does not authenticate an
arbitrary caller. Only the administrative import reads the fixed CSV.
"""
import csv
import hashlib
import importlib.util
import io
import json
import math
import re
import sys
from datetime import date, datetime, timedelta
from decimal import Decimal, localcontext
from pathlib import Path

CONTRACT = "procurement-integrated/1.0"
IMPORTED_SNAPSHOT_CONTRACT = "procurement-imported-snapshot/1.0"
IMPORTED_ANALYSIS_CONTRACT = "procurement-imported-analysis/1.0"
SOURCE_SHA256 = "fba22a467e5dd800a0af960930d2ca5e2ecbd9d2bc747e37304867d8d031ae21"
SOURCE_COUNT = 47128
START_DATE, END_DATE = "2023-01-01", "2026-06-30"
COLUMNS = ("po_id", "order_date", "promised_delivery_date", "actual_delivery_date",
           "supplier_id", "supplier_name", "supplier_country", "category", "item",
           "business_unit", "unit_price", "quantity", "line_total", "payment_terms",
           "on_contract", "quality_rejected")
_CSV = Path(__file__).resolve().parents[2] / "data/external/procurement_spend/purchase_orders.csv"


class IntegratedError(ValueError):
    pass


def _check(ok, code="SNAPSHOT_INVALID"):
    if not ok:
        raise IntegratedError(code)


def _shape(obj, keys):
    _check(type(obj) is dict and set(obj) == set(keys))


def _day(value):
    _check(type(value) is str and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value))
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise IntegratedError("DATE_INVALID") from None


def _instant(value):
    _check(type(value) is str and re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z", value))
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise IntegratedError("DATE_INVALID") from None


def _decimal(value):
    _check(type(value) is str and len(value) <= 32 and re.fullmatch(r"(0|[1-9]\d*)(\.\d{1,6})?", value))
    number = Decimal(value)
    _check(number.is_finite() and number > 0)
    return number


def source_identity():
    return {"source_id": "procurement-spend", "source_version": SOURCE_SHA256,
            "entity_namespace": "procurement-spend-synthetic", "origin": "synthetic",
            "monetary_unit": "unspecified_source_unit",
            "temporal_assumption": "available_at_order_no_revisions"}


def _projection(row):
    _check(type(row["quantity"]) is int and 0 < row["quantity"] <= 1_000_000)
    _day(row["order_date"])
    for key in ("po_id", "supplier_id", "item", "business_unit"):
        _check(type(row[key]) is str and 0 < len(row[key]) <= 200 and row[key].strip() == row[key])
    price, total = _decimal(row["unit_price"]), _decimal(row["line_total"])
    with localcontext() as ctx:
        ctx.prec = 64
        _check(price * row["quantity"] == total)
    return {**{k: source_identity()[k] for k in ("source_id", "source_version", "entity_namespace")},
            **{k: row[k] for k in ("po_id", "order_date", "supplier_id", "item", "business_unit", "quantity")},
            "unit_price": price, "line_total": total}


def _raw(row):
    _shape(row, COLUMNS)
    _check(all(type(v) is str and len(v) <= 500 and "\x00" not in v for v in row.values()))
    _check(re.fullmatch(r"[1-9]\d*", row["quantity"]))
    return _projection({**row, "quantity": int(row["quantity"])})


def _read_source_bytes():
    _check(_CSV.resolve() == _CSV.absolute(), "SOURCE_PATH")
    try:
        with _CSV.open("rb") as stream:
            data = stream.read(16 * 1024 * 1024 + 1)
    except OSError:
        raise IntegratedError("SOURCE_UNAVAILABLE") from None
    _check(len(data) <= 16 * 1024 * 1024, "SOURCE_LIMIT")
    return data


def import_source():
    payload = _read_source_bytes()
    _check(hashlib.sha256(payload).hexdigest() == SOURCE_SHA256, "SOURCE_HASH")
    reader = csv.DictReader(io.StringIO(payload.decode("utf-8-sig"), newline=""), strict=True)
    _check(tuple(reader.fieldnames or ()) == COLUMNS, "SOURCE_SCHEMA")
    rows, counts, days = [], {}, []
    for index, original in enumerate(reader, 1):
        _raw(original)
        _check(START_DATE <= original["order_date"] <= END_DATE, "SOURCE_COVERAGE")
        key = (original["po_id"], original["order_date"])
        counts[key] = counts.get(key, 0) + 1
        rows.append({"line_number": index, "occurrence": counts[key], "original": original})
        days.append(original["order_date"])
    _check(len(rows) == SOURCE_COUNT and min(days) == START_DATE and max(days) == END_DATE, "SOURCE_COMPLETENESS")
    return {"contract": CONTRACT, "action": "import-source", "source_sha256": SOURCE_SHA256,
            "row_count": len(rows), "start_date": START_DATE, "end_date": END_DATE, "rows": rows}


def prepare_snapshot(snapshot):
    from ml.procurement_v2.batch import MATRIX_FEATURES
    from ml.procurement_v2.features import prepare_features

    _shape(snapshot, ("source_sha256", "source_count", "published", "operation", "history", "window", "history_count", "snapshot_at"))
    _check(snapshot["source_sha256"] == SOURCE_SHA256 and snapshot["source_count"] == SOURCE_COUNT and snapshot["published"] is True)
    op = snapshot["operation"]
    _shape(op, ("id", "idempotency_key", "order_date", "item", "supplier_id", "business_unit", "quantity", "unit_price", "line_total", "recorded_at"))
    for key in ("id", "idempotency_key"):
        _check(type(op[key]) is str and re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", op[key]))
    _check(_decimal(op["unit_price"]) < Decimal(1000000000))
    _check(type(op["supplier_id"]) is str and re.fullmatch(r"SUP-[0-9]{3}", op["supplier_id"]))
    _check(_instant(op["recorded_at"]) <= _instant(snapshot["snapshot_at"]))
    cutoff = _day(op["order_date"])
    _check(START_DATE <= op["order_date"] <= END_DATE, "RETROSPECTIVE_ONLY")
    start = (cutoff - timedelta(days=90)).isoformat()
    _check(snapshot["window"] == {"start": start, "end": op["order_date"]})
    history = snapshot["history"]
    _check(type(history) is list and type(snapshot["history_count"]) is int
           and len(history) == snapshot["history_count"] <= SOURCE_COUNT)
    for entry in history:
        _shape(entry, ("line_number", "occurrence", "original"))
        _check(type(entry["line_number"]) is int)
    projected, counts, seen = [], {}, set()
    for entry in sorted(history, key=lambda e: e["line_number"]):
        _shape(entry, ("line_number", "occurrence", "original"))
        number = entry["line_number"]
        _check(type(number) is int and 1 <= number <= SOURCE_COUNT and number not in seen)
        seen.add(number)
        row = _raw(entry["original"])
        _check(start <= row["order_date"] < op["order_date"] and START_DATE <= row["order_date"] <= END_DATE)
        key = (row["po_id"], row["order_date"])
        counts[key] = counts.get(key, 0) + 1
        _check(type(entry["occurrence"]) is int and entry["occurrence"] == counts[key])
        projected.append(row)
    source = source_identity()
    coverage = {**{k: source[k] for k in ("source_id", "source_version", "entity_namespace")},
                "start_date": START_DATE, "end_date": END_DATE, "complete": True}
    prepared = prepare_features(_projection({**op, "po_id": "new:" + op["id"]}), projected, source=source, coverage=coverage)
    values = [prepared["features"][name] for name in MATRIX_FEATURES]
    eligible = all(v is not None for v in values)
    canonical = json.dumps(sorted(history, key=lambda e: e["line_number"]), ensure_ascii=True, sort_keys=True, separators=(",", ":"))
    return {"contract": CONTRACT, "action": "analyze", "status": "eligible" if eligible else "unavailable",
            "source_sha256": SOURCE_SHA256, "operation_id": op["id"], "feature_names": list(MATRIX_FEATURES),
            "values": values if eligible else None, "window": prepared["window"], "coverage": prepared["coverage"],
            "support": prepared["support"], "diagnostics": prepared["diagnostics"], "unavailability": prepared["unavailability"],
            "model": None, "score": None, "retrospective": True, "origin": "synthetic",
            "snapshot_at": snapshot["snapshot_at"], "history_count": len(history),
            "history_sha256": hashlib.sha256(canonical.encode("ascii")).hexdigest()}


def _imported_line(entry, *, operation=False):
    keys = ("line_number", "occurrence", "original")
    _shape(entry, (*keys, "id") if operation else keys)
    number, occurrence = entry["line_number"], entry["occurrence"]
    _check(type(number) is int and 1 <= number <= SOURCE_COUNT)
    # An occurrence cannot exceed the number of source lines preceding it,
    # including itself. The current day's multiplicity is not in the window.
    _check(type(occurrence) is int and 1 <= occurrence <= number)
    if operation:
        _check(type(entry["id"]) is str and entry["id"] == f"{SOURCE_SHA256}:{number:05d}")
    # Reuse the original CSV import contract, not the manual receipt contract.
    row = _raw(entry["original"])
    _check(START_DATE <= row["order_date"] <= END_DATE)
    _check(re.fullmatch(r"SUP-[0-9]{3}", row["supplier_id"]))
    _check(row["unit_price"] < Decimal("1e15"))
    return row


def prepare_imported_snapshot(snapshot):
    """Prepare trusted SQL source lines without manufacturing a registered receipt.

    Completeness is asserted by the trusted SQL reader and published source;
    a window hash is not independent proof against an arbitrary caller omitting
    lines. Scientific identity conflicts deliberately remain preparation errors.
    """
    from ml.procurement_v2.batch import MATRIX_FEATURES
    from ml.procurement_v2.features import prepare_features

    _shape(snapshot, ("contract", "origin", "source_sha256", "source_count", "published",
                      "operation", "history", "history_count", "window", "snapshot_at"))
    _check(snapshot["contract"] == IMPORTED_SNAPSHOT_CONTRACT and snapshot["origin"] == "imported")
    _check(type(snapshot["source_sha256"]) is str and snapshot["source_sha256"] == SOURCE_SHA256
           and type(snapshot["source_count"]) is int and snapshot["source_count"] == SOURCE_COUNT
           and snapshot["published"] is True)
    _instant(snapshot["snapshot_at"])
    op = snapshot["operation"]
    current = _imported_line(op, operation=True)
    cutoff = _day(current["order_date"])
    _check("2026-01-01" <= current["order_date"] <= END_DATE, "PROC_IMPORTED_PERIOD_INELIGIBLE")
    start = (cutoff - timedelta(days=90)).isoformat()
    _shape(snapshot["window"], ("start", "end"))
    _check(snapshot["window"] == {"start": start, "end": current["order_date"]})
    history = snapshot["history"]
    _check(type(history) is list and type(snapshot["history_count"]) is int
           and len(history) == snapshot["history_count"] < SOURCE_COUNT)
    projected, counts = [], {}
    previous_number = 0
    for entry in history:
        row = _imported_line(entry)
        number = entry["line_number"]
        # Reject reordered or repeated line identities instead of repairing SQL output.
        _check(number > previous_number and number != op["line_number"])
        previous_number = number
        _check(start <= row["order_date"] < current["order_date"])
        key = (row["po_id"], row["order_date"])
        counts[key] = counts.get(key, 0) + 1
        _check(entry["occurrence"] == counts[key])
        projected.append(row)
    source = source_identity()
    coverage = {**{k: source[k] for k in ("source_id", "source_version", "entity_namespace")},
                "start_date": START_DATE, "end_date": END_DATE, "complete": True}
    prepared = prepare_features(current, projected, source=source, coverage=coverage)
    values = [prepared["features"][name] for name in MATRIX_FEATURES]
    eligible = all(v is not None for v in values)
    canonical = json.dumps(sorted(history, key=lambda e: e["line_number"]), ensure_ascii=True,
                           sort_keys=True, separators=(",", ":"))
    return {"contract": IMPORTED_ANALYSIS_CONTRACT, "action": "analyze-imported",
            "status": "eligible" if eligible else "unavailable", "operation_origin": "imported",
            "source_sha256": SOURCE_SHA256, "operation_id": op["id"], "feature_names": list(MATRIX_FEATURES),
            "values": values if eligible else None, "window": prepared["window"], "coverage": prepared["coverage"],
            "support": prepared["support"], "diagnostics": prepared["diagnostics"], "unavailability": prepared["unavailability"],
            "model": None, "score": None, "retrospective": True, "origin": "synthetic",
            "snapshot_at": snapshot["snapshot_at"], "history_count": len(history),
            "history_sha256": hashlib.sha256(canonical.encode("ascii")).hexdigest()}


def _isolated_environment():
    """Check actual package resolution, not just a possibly misleading cfg line."""
    prefix = Path(sys.prefix).resolve()
    cfg = prefix / "pyvenv.cfg"
    _check(prefix != Path(sys.base_prefix).resolve() and cfg.is_file(), "ENVIRONMENT_NOT_ISOLATED")
    try:
        flags = [line.split("=", 1)[1].strip().lower() for line in cfg.read_text().splitlines()
                 if "=" in line and line.split("=", 1)[0].strip().lower() == "include-system-site-packages"]
        _check(flags == ["false"], "ENVIRONMENT_NOT_ISOLATED")
        for path in sys.path:
            if path and any(part.lower() in ("site-packages", "dist-packages") for part in Path(path).parts):
                _check(Path(path).resolve().is_relative_to(prefix), "ENVIRONMENT_NOT_ISOLATED")
        for name in ("numpy", "pandas", "sklearn", "scipy", "joblib", "threadpoolctl"):
            spec = importlib.util.find_spec(name)
            _check(spec is not None and spec.origin is not None
                   and Path(spec.origin).resolve().is_relative_to(prefix), "ENVIRONMENT_NOT_ISOLATED")
    except (OSError, ImportError, ValueError) as error:
        if isinstance(error, IntegratedError):
            raise
        raise IntegratedError("ENVIRONMENT_NOT_ISOLATED") from None


def _artifact():
    # Enforced only on actual model loading, never by weakening scientific pins.
    _isolated_environment()
    from ml.procurement_v2 import artifact
    return artifact


def analyze_snapshot(snapshot):
    return _analyze_prepared(prepare_snapshot(snapshot))


def analyze_imported_snapshot(snapshot):
    return _analyze_prepared(prepare_imported_snapshot(snapshot))


def _analyze_prepared(result):
    from ml.procurement_v2 import calibration

    if result["status"] == "unavailable":
        result["indicator"] = calibration.unavailable_indicator("analysis_unavailable")
        return result
    artifact = _artifact()
    model = artifact.load_baseline()
    _check(model.artifact_id == artifact.ARTIFACT_ID and model.model_sha256 == artifact.TRUSTED_MODEL_SHA256,
           "MODEL_IDENTITY")
    score = model.score(result["values"], feature_names=result["feature_names"])
    _check(type(score) in (float, int) and math.isfinite(score), "MODEL_SCORE")
    try:
        reference = calibration.load_reference(
            model_id=artifact.ARTIFACT_ID,
            model_sha256=artifact.TRUSTED_MODEL_SHA256,
            metadata_sha256=artifact.TRUSTED_METADATA_SHA256,
        )
        indicator = calibration.make_indicator(score, reference)
    except calibration.CalibrationError:
        # Preserve the raw anomaly score; never manufacture a percentile when
        # the local reference is absent or fails its pinned integrity contract.
        indicator = calibration.unavailable_indicator("reference_unavailable")
    result.update(status="available", score=score, model={"id": artifact.ARTIFACT_ID,
                  "sha256": artifact.TRUSTED_MODEL_SHA256, "metadata_sha256": artifact.TRUSTED_METADATA_SHA256,
                  "score_convention": "-score_samples"}, indicator=indicator)
    return result
