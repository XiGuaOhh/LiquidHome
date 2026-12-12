"""F14: no network, no external config or real bridge data."""
import datetime as dt
import sys
import types
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "vrc-cloud-bridge"))
sys.modules["requests"] = types.ModuleType("requests")
sys.modules["requests.auth"] = types.SimpleNamespace(HTTPBasicAuth=None)
import bridge
from import_vrcx import add_duration_split_by_day

start = dt.datetime(2026, 12, 9, 23, 59)
expected = {}
add_duration_split_by_day(expected, start, 120, start.date(), (start + dt.timedelta(days=1)).date())
with patch.object(bridge, "usage_path", return_value=None), patch.object(bridge, "load_json", return_value={}), patch.object(bridge, "atomic_write_json"):
    tracker = bridge.UsageTracker(1800)
    assert tracker.update(True, start.timestamp()) == (0, 0)
    assert tracker.update(True, start.timestamp() + 120) == (120, 60)
    assert {tracker.previous_day["date"]: tracker.previous_day["seconds"], tracker.date: tracker.today_seconds} == expected
    assert tracker.update(True, start.timestamp() + 1920) == (1920, 1860)
    assert tracker.update(True, start.timestamp() + 91920)[0] == 5520
    assert tracker.update(False, start.timestamp() + 92000)[0] == 0
    assert bridge.UsageTracker().max_gap == 600
print("[PASS] F14 midnight matches VRCX, 1800s sampling, long gap and offline")
