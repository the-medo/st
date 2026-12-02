"""Connect the token activity monitor to Wren's sandbox and preview an offset."""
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
    if not re.fullmatch(r"wren_test_[A-Za-z0-9_-]+", token):
        raise ValueError("Use the test token from Wren’s API & Credits settings.")
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    with closing(HTTPSConnection("www.wren.co", timeout=15)) as conn:
        if payload is None:
            conn.request("GET", path, headers=headers)
        else:
            headers["Content-Type"] = "application/json"
            conn.request("POST", path, body=json.dumps(payload), headers=headers)
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(f"Wren returned HTTP {response.status}. Check the test token and try again.")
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
        if not isinstance(result, dict) or result.get("test") is not True:
            raise ValueError("Wren did not confirm sandbox mode.")
    return tonnes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("connect", "preview"))
    parser.add_argument("--config", help="S.T. monitor configuration to use for the usage preview")
    args = parser.parse_args()
    path = config_path().with_name("wren-test-token")
    try:
        if args.action == "connect":
            if not sys.stdin.isatty():
                parser.exit(1, "Run this command in an interactive terminal to enter the test token privately.\n")
            connect(getpass("Paste your Wren test token (input hidden): ").strip(), path)
            print("Connected to the Wren sandbox.")
        else:
            if not path.is_file():
                parser.exit(1, "Run the connect command first.\n")
            total = recorded_tokens(load_config(args.config))
            tonnes = preview(path.read_text(encoding="utf-8").strip(), total)
            print(f"Wren sandbox preview · {total:,} recorded tokens · {tonnes:,.4f} tonnes · Wren Classic")
    except (OSError, EOFError, HTTPException, ValueError, KeyError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
