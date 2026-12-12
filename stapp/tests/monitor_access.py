"""The assistant uses its own port-bound credential for both halves of a write."""
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime"))
import capabilities


class MonitorAccess(unittest.TestCase):
    def test_scoped_adapter(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, XDG_CONFIG_HOME=tmp, STAPP_MONITOR_PORT="12345"):
            root = Path(tmp) / "sm-manager/v2"
            root.mkdir(parents=True)
            (root / "assistant.json").write_text(json.dumps({"port": 12345, "token": "tool-only"}))
            with patch("urllib.request.build_opener") as build:
                calls = build.return_value.open
                calls.side_effect = [io.BytesIO(b'{"token":"write"}'), io.BytesIO(b'{}'), io.BytesIO(b'{}')]
                capabilities.invoke("update_shopping_category", {"action": "create"})
                for call in calls.call_args_list:
                    req = call.args[0]
                    self.assertEqual(req.get_header("X-st-local"), "tool-only")
                    self.assertNotIn("X-st-local", req.headers)
                self.assertEqual(calls.call_args_list[1].args[0].get_header("X-sm-token"), "write")
                os.environ["STAPP_MONITOR_PORT"] = "12346"
                capabilities.invoke("system_status", {})
                self.assertIsNone(calls.call_args.args[0].get_header("X-st-local"))


if __name__ == "__main__":
    unittest.main()
