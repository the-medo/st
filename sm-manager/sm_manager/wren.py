"""Connect the token activity monitor to Wren and preview an offset."""
import argparse
from contextlib import closing
from getpass import getpass
from http.client import HTTPConnection, HTTPException, HTTPSConnection
import json
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile

from .config import config_path, load_config


def wren_request(token, path, payload=None):
    if not re.fullmatch(r"[A-Za-z0-9._~+/-]+=*", token):
        raise ValueError("Enter the API token copied from your Wren settings.")
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    with closing(HTTPSConnection("www.wren.co", timeout=15)) as conn:
        if payload is None:
            conn.request("GET", path, headers=headers)
        else:
            headers["Content-Type"] = "application/json"
            conn.request("POST", path, body=json.dumps(payload), headers=headers)
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(f"Wren returned HTTP {response.status} for {path}.")
        return json.load(response)


def connect(token, path):
    wallet = wren_request(token, "/api/credits/balance")
    if not isinstance(wallet, dict) or type(wallet.get("creditBalanceUsdCents")) is not int:
        raise ValueError("Wren returned an unexpected wallet response.")
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    file = NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False)
    temporary = Path(file.name)
    try:
        with file:
            file.write(token + "\n")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def recorded_tokens(config):
    with closing(HTTPConnection("127.0.0.1", config["port"], timeout=10)) as conn:
        conn.request("GET", "/api/agent-token-activity")
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(f"S.T. token activity returned HTTP {response.status}. Check the monitor configuration.")
        report = json.load(response)
    return sum(sum(day.values()) for day in report["days"].values())


def preview(token, total):
    tonnes = total / 5_000_000_000
    if total > 0:
        result = wren_request(token, "/api/offset-orders", {
            "tons": tonnes, "portfolioId": 12, "paymentMethod": "credits", "dryRun": True,
        })
        if not isinstance(result, dict):
            raise ValueError("Wren returned an unexpected preview response.")
        if token.startswith("wren_test_"):
            if result.get("test") is not True:
                raise ValueError("Wren did not confirm sandbox mode.")
        elif "id" not in result or result["id"] is not None:
            raise ValueError("Wren did not confirm a dry-run preview.")
    return tonnes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("connect", "preview"))
    parser.add_argument("--config", help="S.T. monitor configuration to use for the usage preview")
    args = parser.parse_args()
    path = config_path().with_name("wren-token")
    try:
        if args.action == "connect":
            if not sys.stdin.isatty():
                parser.exit(1, "Run this command in an interactive terminal to enter the API token privately.\n")
            token = getpass("Paste your Wren API token (input hidden): ").strip()
            connect(token, path)
            print("Connected to the Wren sandbox." if token.startswith("wren_test_") else "Connected to Wren.")
        else:
            if not path.exists():
                path = path.with_name("wren-test-token")  # Credentials saved by earlier versions.
            if not path.is_file():
                parser.exit(1, "Run the connect command first.\n")
            total = recorded_tokens(load_config(args.config))
            token = path.read_text(encoding="utf-8").strip()
            tonnes = preview(token, total)
            label = "Wren sandbox preview" if token.startswith("wren_test_") else "Wren preview"
            print(f"{label} · {total:,} recorded tokens · {tonnes:,.4f} tonnes · Wren Classic")
    except (OSError, EOFError, HTTPException, ValueError, KeyError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
