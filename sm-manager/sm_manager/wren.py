"""Connect the token activity monitor to Wren and preview an offset."""
import argparse
from contextlib import closing
from getpass import getpass
from http.client import HTTPConnection, HTTPException, HTTPSConnection
import json
import math
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile

from .config import cli_headers, config_path, load_config


CLASSIC_PORTFOLIO_ID = 12
TOKENS_PER_TONNE = 5_000_000_000


class WrenHTTPError(ValueError):
    def __init__(self, status, path):
        self.status = status
        super().__init__(f"Wren returned HTTP {status} for {path}.")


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
            raise WrenHTTPError(response.status, path)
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


def recorded_tokens(config, path=None):
    with closing(HTTPConnection("127.0.0.1", config["port"], timeout=10)) as conn:
        conn.request("GET", "/api/agent-token-activity", headers=cli_headers(config, path))
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(f"S.T. token activity returned HTTP {response.status}. Check the monitor configuration.")
        report = json.load(response)
    return sum(sum(day.values()) for day in report["days"].values())


def classic_price_usd(token):
    result = wren_request(token, "/api/portfolios")
    portfolios = result.get("portfolios") if isinstance(result, dict) else None
    if isinstance(portfolios, list):
        for portfolio in portfolios:
            if isinstance(portfolio, dict) and portfolio.get("id") == CLASSIC_PORTFOLIO_ID:
                price = portfolio.get("cost_per_ton")
                if type(price) in (int, float) and math.isfinite(price) and price > 0:
                    return price
                break
    raise ValueError("Wren did not return a valid USD price per tonne for Wren Classic.")


def preview(token, total):
    tonnes = total / TOKENS_PER_TONNE
    if total == 0:
        return tonnes, 0
    if not token.startswith("wren_test_"):
        # Wren checks payment eligibility even for dry-run orders on a live account.
        return tonnes, tonnes * classic_price_usd(token)
    result = wren_request(token, "/api/offset-orders", {
        "tons": tonnes, "portfolioId": CLASSIC_PORTFOLIO_ID, "paymentMethod": "credits", "dryRun": True,
    })
    if not isinstance(result, dict) or result.get("test") is not True:
        raise ValueError("Wren did not confirm sandbox mode.")
    return tonnes, None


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
            total = recorded_tokens(load_config(args.config), args.config)
            token = path.read_text(encoding="utf-8").strip()
            tonnes, usd = preview(token, total)
            label = "Wren sandbox preview" if token.startswith("wren_test_") else "Wren preview"
            estimate = f" · estimated USD {usd:,.2f}" if usd is not None else ""
            print(f"{label} · {total:,} recorded tokens · {tonnes:,.4f} tonnes · Wren Classic{estimate}")
    except (OSError, EOFError, HTTPException, ValueError, KeyError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
