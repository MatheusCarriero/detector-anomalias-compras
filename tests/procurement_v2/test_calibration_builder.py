"""Calibration builder tests use fixtures and never load the production model."""
from decimal import Decimal

import pytest

from ml.procurement_v2 import calibration_builder, integrated


def source_fixture():
    original = {
        "po_id": "PO-1", "order_date": "2025-01-02",
        "promised_delivery_date": "2025-01-10", "actual_delivery_date": "2025-01-09",
        "supplier_id": "SUP-001", "supplier_name": "Supplier",
        "supplier_country": "Synthetic", "category": "Packaging",
        "item": "Box", "business_unit": "Manufacturing",
        "unit_price": "10.00", "quantity": "2", "line_total": "20.00",
        "payment_terms": "Net 30", "on_contract": "True", "quality_rejected": "False",
    }
    return {
        "contract": integrated.CONTRACT, "action": "import-source",
        "source_sha256": integrated.SOURCE_SHA256, "row_count": integrated.SOURCE_COUNT,
        "rows": [{"line_number": i, "occurrence": 1, "original": {**original, "po_id": f"PO-{i}" }}
                 for i in range(1, integrated.SOURCE_COUNT + 1)],
    }


def test_source_rows_project_only_feature_contract_fields():
    rows, identity = calibration_builder._source_rows(source_fixture())
    row = rows[0]
    assert row["source_version"] == integrated.SOURCE_SHA256
    assert row["unit_price"] == Decimal("10.00")
    assert row["line_total"] == Decimal("20.00")
    assert row["quantity"] == 2
    assert row["category"] == "Packaging"
    assert set(row) == {
        "source_id", "source_version", "entity_namespace", "po_id", "order_date",
        "supplier_id", "item", "business_unit", "unit_price", "quantity", "line_total", "category",
    }
    assert identity["origin"] == "synthetic"


def test_source_rows_reject_wrong_source_contract():
    document = source_fixture()
    document["source_sha256"] = "0" * 64
    with pytest.raises(calibration_builder.calibration.CalibrationError):
        calibration_builder._source_rows(document)


def test_write_reference_refuses_overwrite(tmp_path, monkeypatch):
    directory = tmp_path / "calibration_v1"
    path = directory / "reference_scores.json"
    directory.mkdir()
    path.write_text("existing", encoding="utf-8")
    monkeypatch.setattr(calibration_builder.calibration, "_REFERENCE_PATH", path)
    document = {
        "reference_population": {"eligible_scores": 1000, "period": {"name": "validation_2025"}},
        "scores": [0.1] * 1000,
    }
    with pytest.raises(calibration_builder.calibration.CalibrationError, match="reference_exists"):
        calibration_builder.write_reference(document)
    assert path.read_text(encoding="utf-8") == "existing"
