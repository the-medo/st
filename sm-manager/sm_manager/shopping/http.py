import hmac
import json
import sqlite3
from urllib.parse import parse_qs, urlsplit

from .ledger import Conflict


def request(handler, ledger, sync, token):
    url = urlsplit(handler.path)
    if url.path != "/api/shopping" and not url.path.startswith("/api/shopping/"):
        return False
    try:
        if urlsplit("//" + handler.headers["Host"]).hostname not in (
            "localhost",
            "127.0.0.1",
            "::1",
        ):
            handler.respond(
                403,
                {
                    "error": "Shopping history requires owner access through the console."
                },
            )
        elif handler.command == "GET" and url.path == "/api/shopping":
            year = parse_qs(url.query).get("year", [None])[0]
            handler.respond(
                200, {**ledger.snapshot(year), "sync": sync.status, "token": token}
            )
        elif handler.command == "GET" and url.path == "/api/shopping/categories":
            handler.respond(200, {**ledger.categories(), "token": token})
        elif handler.command == "GET" and url.path == "/api/shopping/sync":
            handler.respond(200, sync.status)
        elif handler.command == "POST" and url.path in {
            "/api/shopping/category-action",
            "/api/shopping/categories",
            "/api/shopping/purchases",
            "/api/shopping/sync",
        }:
            if not hmac.compare_digest(
                handler.headers.get("X-SM-Token", "").encode(), token.encode()
            ):
                handler.respond(403, {"error": "Reload Shopping stats before saving."})
                return True
            length = int(handler.headers.get("Content-Length", "0"))
            if (
                handler.headers.get("Content-Type") != "application/json"
                or handler.headers.get("Transfer-Encoding")
                or not 0 < length <= 512 * 1024
            ):
                raise ValueError("Expected a JSON request smaller than 512 KiB.")
            handler.connection.settimeout(10)
            payload = json.loads(handler.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError("Invalid request.")
            if url.path.endswith("/category-action"):
                handler.respond(200, ledger.category_action(payload))
            elif url.path.endswith("/categories"):
                handler.respond(200, ledger.replace_rules(payload))
            elif url.path.endswith("/purchases"):
                handler.respond(200, ledger.add(payload))
            else:
                handler.respond(202, sync.start())
        else:
            handler.respond(404, {"error": "Unknown shopping action."})
    except Conflict as exc:
        handler.respond(409, {"error": str(exc)})
    except (ValueError, TypeError, KeyError, OverflowError) as exc:
        handler.respond(400, {"error": str(exc)})
    except (OSError, sqlite3.Error):
        handler.respond(503, {"error": "Shopping storage is unavailable."})
    return True
