import argparse
import json
import logging
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

from .config import cli_headers, load_config
from .server import serve
from . import night_mode, console_cli


def main():
    parser = argparse.ArgumentParser(description="SM Manager — local projects, worktrees, and resource usage")
    parser.add_argument("--config", help="Path to local JSON configuration")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("serve", help="Run the local dashboard and collector")
    sub.add_parser("faceplate-service", help="Run the local display helper (normally managed by systemd)")
    night = sub.add_parser("night", help="Turn faceplate night mode on/off in Desktop or Gaming Mode")
    night.add_argument("action", choices=["on", "off", "toggle", "status"], nargs="?", default="status")
    night.add_argument("--json", action="store_true")
    status = sub.add_parser("status", help="Read the running monitor")
    status.add_argument("--json", action="store_true")
    plan = sub.add_parser("cleanup-plan", help="Print a read-only resource inventory for a worktree")
    plan.add_argument("worktree_id")
    console_cli.add_commands(sub)
    args = parser.parse_args()
    config = load_config(args.config)
    if args.command in {"agents", "worktrees", "containers", "mobile-mode"}:
        return console_cli.run(args, config, parser)
    if args.command == "faceplate-service":
        os.umask(0o077)
        night_mode.serve(config)
        return
    if args.command in {"night", "status", "cleanup-plan"}:
        try:
            headers_for_cli = cli_headers(config, args.config)
        except RuntimeError as error:
            parser.exit(1, f"{error}\n")

    def local_request(url, data=None, headers=None):
        request = urllib.request.Request(url, data, headers or {})
        for key, value in headers_for_cli.items():
            request.add_unredirected_header(key, value)
        return request

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), console_cli.NoRedirect())
    if args.command == "night":
        url = f"http://127.0.0.1:{config['port']}/api/night-mode"
        try:
            with opener.open(local_request(url), timeout=35) as response:
                data = json.load(response)
            if args.action != "status":
                request = local_request(url, json.dumps({"action": args.action}).encode(),
                    headers={"Content-Type": "application/json", "X-SM-Token": data["token"]})
                with opener.open(request, timeout=35) as response:
                    data = json.load(response)
        except urllib.error.HTTPError as error:
            try:
                data = json.load(error)
            except ValueError:
                parser.exit(1, f"Night mode request failed: HTTP {error.code}\n")
        except (OSError, ValueError, KeyError) as error:
            parser.exit(1, f"Night mode unavailable: {error}\n")
        data.pop("token", None)
        if args.json:
            print(json.dumps(data, indent=2))
        elif data.get("error"):
            print(data["error"], file=sys.stderr)
        else:
            requested = data.get('night_mode_requested')
            night = data['night_mode'] if requested is None else requested
            print(f"Night mode {'on' if night else 'off'} · faceplate {'off' if data['night_mode'] else 'on'} ({data['mode'].title()} Mode)")
        if data.get("error") or not data.get("available"):
            raise SystemExit(1)
        return
    if args.command == "serve":
        os.umask(0o077)
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
        if not sys.platform.startswith("linux"):
            parser.error("The collector currently supports Linux (/proc).")
        serve(config)
        return
    endpoint = "/api/snapshot" if args.command == "status" else "/api/cleanup-plan/" + urllib.parse.quote(args.worktree_id, safe="")
    try:
        with opener.open(local_request(f"http://127.0.0.1:{config['port']}{endpoint}"), timeout=10) as response:
            data = json.load(response)
    except (OSError, urllib.error.URLError) as error:
        parser.exit(1, f"Monitor unavailable: {error}. Start it with python3 -m sm_manager serve\n")
    if args.command == "cleanup-plan" or args.json:
        print(json.dumps(data, indent=2))
        return
    print(f"{data['system']['hostname']} · CPU {data['system']['cpu_percent']:.1f}% · RAM {data['system']['memory_used'] / 2**30:.1f} GiB")
    if data["stale"]:
        print("WARNING: last sample is stale")
    for project in data["projects"]:
        for worktree in project["worktrees"]:
            if worktree["running"]:
                print(f"{project['name']:18} {worktree['branch'][:36]:36} {worktree['memory_bytes'] / 2**20:8.1f} MiB {worktree['cpu_percent']:5.1f}%  {worktree['id']}")


if __name__ == "__main__":
    main()
