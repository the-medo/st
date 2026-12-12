"""Floor lamp adapter for the living-room TV.

Reads and switches the floor lamp's three bulbs through the device dashboard on this host, the
same API the phone's lamp widget uses. Only the dashboard's loopback address is ever contacted.
Request on stdin: {} reads the bulbs; {"on": bool} switches every bulb; {"on": bool, "bulb": id}
switches one. Reply on stdout: {"result": {"bulbs": [...], "problem"?: str}} or {"error": str}.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

NOT_CONFIGURED = "Lamp control isn't configured on the host"
UNARRANGED = "Set up the floor lamp in the device dashboard."
UNREACHABLE = "Could not reach the device dashboard. Check S.T. and try again."
MAX_BYTES = 4_000_000
# Stops well before the bridge, which waits 20 s for any reply.
BUDGET_S = 14.0
# Like the phone widget: WiZ bulbs can report their new state a moment late.
CONFIRM_DELAYS_S = (0.3, 0.8, 1.4)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def dashboard_url(env):
    raw = (env.get("STAPP_DEVICE_DASHBOARD_URL") or "").strip()
    if not raw:
        raise ValueError(NOT_CONFIGURED)
    parts = urllib.parse.urlsplit(raw)
    try:
        port = parts.port
    except ValueError:
        port = None
    if (parts.scheme != "http" or parts.hostname not in ("127.0.0.1", "localhost") or port is None
            or parts.username or parts.password or parts.query or parts.fragment):
        raise ValueError("STAPP_DEVICE_DASHBOARD_URL must be an http address on 127.0.0.1 with a port")
    return raw


def local_credential(env, port):
    """S.T.'s assistant credential for the gateway's local API, when it was issued for this port.

    A gateway with local authentication (sm-manager PRODUCTION_V2.md, "Local client access") refuses
    loopback requests without one; an older gateway ignores the header.
    """
    home = Path(env.get("HOME") or Path.home())
    config = Path(env.get("XDG_CONFIG_HOME") or home / ".config")
    try:
        credential = json.loads((config / "sm-manager" / "v2" / "assistant.json").read_text())
    except (OSError, ValueError):
        return None
    if (isinstance(credential, dict) and credential.get("port") == port
            and isinstance(credential.get("token"), str) and credential["token"]):
        return credential["token"]
    return None


def bulbs(snapshot):
    """The lamp's bulbs, top to bottom, as the phone widget reads them; None if it isn't set up."""
    order = (snapshot.get("floorLamp") or {}).get("bulbs") if isinstance(snapshot, dict) else None
    if (not isinstance(order, list) or len(order) != 3
            or not all(isinstance(i, str) and i for i in order) or len(set(order)) != 3):
        return None
    devices = snapshot.get("devices")
    lights = {d.get("id"): d for d in devices if isinstance(d, dict) and d.get("kind") == "light"} \
        if isinstance(devices, list) else {}
    result = []
    for bulb_id in order:
        light = lights.get(bulb_id)
        available = isinstance(light, dict) and light.get("available") is True
        result.append({
            "id": bulb_id,
            "name": str(light.get("name") or "") if isinstance(light, dict) else "",
            "on": available and light.get("status") == "on",
            "available": available,
        })
    return result


class Dashboard:
    def __init__(self, url, deadline, clock=time.monotonic, credential=None):
        self.url = url
        self.deadline = deadline
        self.clock = clock
        self.credential = credential

    def remaining(self):
        return self.deadline - self.clock()

    def _send(self, request, timeout):
        timeout = min(timeout, self.remaining())
        if timeout <= 0.2:
            raise TimeoutError("Out of time")
        if self.credential:
            # Never handed on to a redirect target (redirects are refused anyway).
            request.add_unredirected_header("X-ST-Local", self.credential)
        with OPENER.open(request, timeout=timeout) as response:
            data = response.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise ValueError("Device dashboard response too large")
        return json.loads(data)

    def read(self):
        request = urllib.request.Request(self.url, headers={"Accept": "application/json"})
        return self._send(request, 6)

    def power(self, bulb_id, on):
        body = json.dumps({"device": bulb_id, "control": "power", "value": on}).encode()
        request = urllib.request.Request(self.url, data=body, method="POST", headers={
            "Accept": "application/json",
            "Content-Type": "application/json",
            "X-ST-Device-Control": "1",
        })
        return self._send(request, 6)


def gateway_error(error):
    """The dashboard's own explanation of a refused command, when it gave one."""
    if isinstance(error, urllib.error.HTTPError):
        try:
            message = json.loads(error.read(4096)).get("error")
        except (ValueError, AttributeError, OSError):
            message = None
        finally:
            error.close()
        if isinstance(message, str) and message:
            return message
    return None


def handle(message, env=os.environ, sleep=time.sleep, clock=time.monotonic):
    if not isinstance(message, dict):
        raise ValueError("Expected a lamp request")
    url = dashboard_url(env)
    credential = local_credential(env, urllib.parse.urlsplit(url).port)
    dashboard = Dashboard(url, clock() + BUDGET_S, clock, credential)
    try:
        current = bulbs(dashboard.read())
    except (OSError, ValueError) as error:
        raise ValueError(gateway_error(error) or UNREACHABLE) from None
    if current is None:
        return {"bulbs": [], "problem": UNARRANGED}
    if "on" not in message:
        return {"bulbs": current}

    on = message["on"]
    if not isinstance(on, bool):
        raise ValueError('Expected "on" to be true or false')
    bulb = message.get("bulb")
    if bulb is None:
        targets = current
    elif isinstance(bulb, str) and bulb in {b["id"] for b in current}:
        targets = [b for b in current if b["id"] == bulb]
    else:
        raise ValueError("That bulb isn't part of the floor lamp.")

    problem = None
    sent = {}
    refusals = {}
    for target in targets:
        if not target["available"]:
            problem = "This bulb is unavailable." if bulb else "Some bulbs are unavailable."
            continue
        if target["on"] == on:
            continue
        try:
            dashboard.power(target["id"], on)
        except (OSError, ValueError) as error:
            # A refused or unconfirmed command may still have reached the bulb; the reread decides.
            refusals[target["id"]] = gateway_error(error)
        sent[target["id"]] = on

    latest = current
    if sent:
        confirmed = False
        for delay in CONFIRM_DELAYS_S:
            if dashboard.remaining() <= delay + 1:
                break
            sleep(delay)
            try:
                latest = bulbs(dashboard.read()) or []
            except (OSError, ValueError):
                continue
            states = {b["id"]: b["on"] for b in latest}
            if all(states.get(i) == want for i, want in sent.items()):
                confirmed = True
                break
        if not confirmed:
            states = {b["id"]: b["on"] for b in latest}
            missed = [i for i, want in sent.items() if states.get(i) != want]
            reasons = [refusals[i] for i in missed if refusals.get(i)]
            problem = problem or (reasons[0] if reasons else
                                  "Sent, but the lamp hasn't confirmed it yet. Check it in a moment.")
    result = {"bulbs": latest}
    if problem:
        result["problem"] = problem
    return result


def main():
    try:
        raw = sys.stdin.buffer.read(65_537)
        if len(raw) > 65_536:
            raise ValueError("Lamp request too large")
        reply = {"result": handle(json.loads(raw or b"{}"))}
    except ValueError as error:
        reply = {"error": str(error)}
    except Exception:
        reply = {"error": UNREACHABLE}
    sys.stdout.write(json.dumps(reply))


if __name__ == "__main__":
    main()
