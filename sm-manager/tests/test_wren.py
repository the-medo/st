import io
from pathlib import Path
import json
import os
import tempfile
import unittest
from unittest.mock import patch

from sm_manager.wren import connect, main, preview


PERSONAL = "00000000-0000-4000-8000-000000000001"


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
            preview("bad\nheader", 2500000000)
        self.conn.request.assert_not_called()
        self.response(200, {"test": True})
        self.assertEqual(preview("wren_test_example", 2500000000), (0.5, None))
        request = self.conn.request.call_args
        self.assertEqual(request.args, ("POST", "/api/offset-orders"))
        self.assertEqual(json.loads(request.kwargs["body"]), {
            "tons": 0.5, "portfolioId": 12, "paymentMethod": "credits", "dryRun": True,
        })
        self.response(200, {"test": False})
        with self.assertRaises(ValueError):
            preview("wren_test_example", 2500000000)

    def test_personal_estimate_requires_valid_classic_pricing(self):
        self.assertEqual(preview(PERSONAL, 0), (0, 0))
        self.conn.request.assert_not_called()
        for portfolios in ([], [{"id": 12, "cost_per_ton": None}], [{"id": 21, "cost_per_ton": 400}]):
            with self.subTest(portfolios=portfolios):
                self.response(200, {"portfolios": portfolios})
                with self.assertRaisesRegex(ValueError, "price per tonne"):
                    preview(PERSONAL, 1000000000)
                self.assertEqual(self.conn.request.call_args.args, ("GET", "/api/portfolios"))

    def test_personal_connect_and_preview_with_an_existing_sandbox_token(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, {"XDG_CONFIG_HOME": root}):
            folder = Path(root) / "sm-manager"
            folder.mkdir()
            (folder / "wren-test-token").write_text("wren_test_old")
            with patch("sys.argv", ["wren", "preview"]), patch("sm_manager.wren.recorded_tokens", return_value=1000):
                self.response(200, {"test": True})
                main()
                self.assertEqual(self.conn.request.call_args.kwargs["headers"]["Authorization"], "Bearer wren_test_old")
            self.response(200, {"creditBalanceUsdCents": 0})
            with patch("sys.argv", ["wren", "connect"]), patch("sys.stdin.isatty", return_value=True), \
                    patch("sm_manager.wren.getpass", return_value=PERSONAL):
                main()
            self.assertEqual(self.conn.request.call_args.args, ("GET", "/api/credits/balance"))
            self.assertEqual(self.conn.request.call_args.kwargs["headers"]["Authorization"], f"Bearer {PERSONAL}")
            self.assertEqual((folder / "wren-token").stat().st_mode & 0o777, 0o600)
            self.conn.request.reset_mock()
            with patch("sys.argv", ["wren", "preview"]), patch("sm_manager.wren.recorded_tokens", return_value=12500000000), \
                    patch("sys.stdout", new_callable=io.StringIO) as output:
                self.response(200, {"portfolios": [{"id": 21, "cost_per_ton": 400}, {"id": 12, "cost_per_ton": 25}]})
                main()
                self.assertIn("2.5000 tonnes · Wren Classic · estimated USD 62.50", output.getvalue())
            self.conn.request.assert_called_once_with("GET", "/api/portfolios",
                headers={"Authorization": f"Bearer {PERSONAL}", "Accept": "application/json"})
