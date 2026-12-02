"""Bounded one-request internal CLI; no paths, commands or network supplied."""
import contextlib
import json
import sys
from pathlib import Path

CONTRACT = "procurement-integrated/1.0"
INPUT_LIMIT = 16 * 1024 * 1024
OUTPUT_LIMIT = 32 * 1024 * 1024


class _Discard:
    """Do not retain diagnostics from libraries or expose them on the protocol."""

    def write(self, text):
        return len(text)

    def flush(self):
        pass


def _pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate")
        result[key] = value
    return result


def _request(stdin, args):
    payload = stdin.read(INPUT_LIMIT + 1)
    if len(payload) > INPUT_LIMIT or args:
        raise ValueError("limit")
    req = json.loads(payload, object_pairs_hook=_pairs, parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
    if type(req) is not dict or req.get("contract") != CONTRACT or req.get("action") not in ("import-source", "analyze", "analyze-imported"):
        raise ValueError("contract")
    analysis = req["action"] in ("analyze", "analyze-imported")
    keys = {"contract", "action"} | ({"snapshot"} if analysis else set())
    if set(req) != keys or (analysis and type(req["snapshot"]) is not dict):
        raise ValueError("fields")
    return req


def main(stdin=None, stdout=None, args=()):
    stdin = sys.stdin.buffer if stdin is None else stdin
    stdout = sys.stdout if stdout is None else stdout
    result, exit_code = {"contract": CONTRACT, "status": "invalid_request", "error": "INTEGRATED_REQUEST"}, 2
    try:
        req = _request(stdin, args)
    except (ValueError, TypeError, RecursionError, OverflowError):
        stdout.write(json.dumps(result, sort_keys=True, separators=(",", ":")) + "\n")
        return exit_code
    try:
        root = str(Path(__file__).resolve().parents[2])
        if root not in sys.path:
            sys.path.insert(0, root)
        with contextlib.redirect_stdout(_Discard()), contextlib.redirect_stderr(_Discard()):
            from ml.procurement_v2 import integrated
            if req["action"] == "import-source":
                result = integrated.import_source()
            elif req["action"] == "analyze-imported":
                result = integrated.analyze_imported_snapshot(req["snapshot"])
            else:
                result = integrated.analyze_snapshot(req["snapshot"])
        encoded = json.dumps(result, ensure_ascii=True, allow_nan=False, sort_keys=True, separators=(",", ":"))
        exit_code = 0
    except Exception:  # noqa: BLE001 -- CLI boundary: never expose library paths or model errors.
        result, exit_code = {"contract": CONTRACT, "status": "technical_error", "error": "INTEGRATED_EXECUTION"}, 1
        encoded = json.dumps(result, sort_keys=True, separators=(",", ":"))
    if len(encoded.encode()) > OUTPUT_LIMIT:
        encoded, exit_code = '{"contract":"procurement-integrated/1.0","status":"technical_error","error":"INTEGRATED_OUTPUT"}', 1
    stdout.write(encoded + "\n")
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main(args=sys.argv[1:]))
