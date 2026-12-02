import io
from pathlib import Path
import json
import tempfile
import unittest
from unittest.mock import patch

from sm_manager.wren import connect, preview


class WrenTest(unittest.TestCase):
    def setUp(self):
        patcher = patch("sm_manager.wren.HTTPSConnection")
        self.conn = patcher.start().return_value
        self.addCleanup(patcher.stop)

    def response(self, status, data):
        response = io.BytesIO(json.dumps(data).encode())
        response.status = status
        self.conn.getresponse.return_value = response

    def test_only_saves_verified_test_token_with_private_permissions(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "wren-test-token"
            self.response(200, {"creditBalanceUsdCents": 100000})
            connect("wren_test_first", path)
            self.assertEqual(self.conn.request.call_args.args, ("GET", "/api/credits/balance"))
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.response(403, {})
            with self.assertRaises(ValueError):
                connect("wren_test_invalid", path)
            self.assertEqual(path.read_text().strip(), "wren_test_first")

    def test_preview_uses_sandbox_and_explicit_dry_run(self):
        with self.assertRaises(ValueError):
            preview("live", 2500000000)
        self.conn.request.assert_not_called()
        self.response(200, {"test": True})
        self.assertEqual(preview("wren_test_example", 2500000000), 0.5)
        request = self.conn.request.call_args
        self.assertEqual(request.args, ("POST", "/api/offset-orders"))
        self.assertEqual(json.loads(request.kwargs["body"]), {
            "tons": 0.5, "portfolioId": 12, "paymentMethod": "credits", "dryRun": True,
        })
        self.response(200, {"test": False})
        with self.assertRaises(ValueError):
            preview("wren_test_example", 2500000000)
