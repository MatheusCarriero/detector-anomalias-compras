"""One-shot offline CLI to build the pinned percentile reference."""
import json
import sys
from pathlib import Path


def main():
    root = str(Path(__file__).resolve().parents[2])
    if root not in sys.path:
        sys.path.insert(0, root)
    try:
        from ml.procurement_v2.calibration_builder import build_and_write
        result = build_and_write()
        code = 0
    except Exception:  # noqa: BLE001 - keep local paths and model details out of the CLI protocol.
        result = {
            "contract": "procurement-score-calibration/1.0",
            "status": "technical_error",
            "error": "CALIBRATION_BUILD",
        }
        code = 1
    sys.stdout.write(json.dumps(result, ensure_ascii=True, allow_nan=False, sort_keys=True) + "\n")
    return code


if __name__ == "__main__":
    raise SystemExit(main())
