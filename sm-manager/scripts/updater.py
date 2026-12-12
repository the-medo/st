#!/usr/bin/env python3
"""Installed, standalone updater for SM Manager's private runtime checkout."""

import argparse
import fcntl
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

SERVICE = "sm-manager.service"
OWNER = "sm-manager deployment v1"
ERRORS = (RuntimeError, OSError, ValueError, subprocess.SubprocessError)
BACKUP_OWNER = "sm-manager generated artifacts v1"
GENERATED = ("sm-manager/sm_manager/web", "sm-manager/node_modules",
             "sm-manager/frontend/node_modules", "sm-manager/integrations/ovis/app/node_modules")


def run(args, *, cwd=None, check=True, env=None, timeout=45):
    result = subprocess.run(args, cwd=cwd, check=False, capture_output=True,
                            text=True, timeout=timeout, env=env)
    if check and result.returncode:
        raise RuntimeError(f"{args[0]} failed: {result.stderr.strip() or result.stdout.strip()}")
    return result


def git(directory, *args, check=True):
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0",
           "GIT_SSH_COMMAND": "ssh -oBatchMode=yes -oConnectTimeout=10"}
    return run(["git", "-c", "core.hooksPath=/dev/null", "-C", str(directory), *args],
               check=check, env=env)


def configured_bun(config_path):
    if not config_path:
        return None
    path = Path(config_path)
    if not path.is_file():
        return None
    try:
        v2 = json.loads(path.read_text()).get("v2")
    except (OSError, ValueError):
        return None
    bun = v2.get("bun") if isinstance(v2, dict) else None
    if isinstance(bun, str) and bun and Path(bun).is_file():
        return bun
    return None


def validate(checkout, config_path=None):
    checkout = checkout / "sm-manager"
    # A candidate's tests never use the real user's config, history, or Codex DB.
    with tempfile.TemporaryDirectory(prefix="sm-manager-test-") as directory:
        env = {**os.environ, "HOME": directory, "XDG_CONFIG_HOME": directory + "/config",
               "XDG_DATA_HOME": directory + "/data", "XDG_CACHE_HOME": directory + "/cache",
               "CODEX_HOME": directory + "/codex", "PYTHONPATH": str(checkout)}
        if not (checkout / "tests").is_dir() or not (checkout / "sm_manager/__main__.py").is_file():
            raise RuntimeError("The candidate is missing SM Manager or its tests")
        run([sys.executable, "-m", "unittest", "discover", "-s", "tests"],
            cwd=checkout, env=env, timeout=120)
        if (checkout / "frontend/package.json").is_file():
            bun = os.environ.get("SM_MANAGER_BUN") or configured_bun(config_path) or shutil.which("bun")
            if not bun:
                raise RuntimeError("React updates require Bun; set SM_MANAGER_BUN to its executable")
            env["PATH"] = str(Path(bun).parent) + os.pathsep + env.get("PATH", "")
            version = run([bun, "--version"], env=env).stdout.strip()
            expected = json.loads((checkout / "package.json").read_text())["packageManager"].split("@", 1)[1]
            if version != expected:
                raise RuntimeError(f"This release requires Bun {expected}, found {version}")
            run([bun, "install", "--frozen-lockfile"], cwd=checkout, env=env, timeout=600)
            for command in ("typecheck", "test:unit", "build"):
                run([bun, "run", command], cwd=checkout, env=env, timeout=600)
            legacy_checks = sorted((checkout / "tests").glob("*_ui.js"))
            if legacy_checks:
                node = shutil.which("node", path=env["PATH"])
                if not node:
                    raise RuntimeError("React updates require Node for legacy compatibility checks")
                run([node, "--test", *map(str, legacy_checks)], cwd=checkout, env=env, timeout=120)
            web = checkout / "sm_manager/web"
            if not (web / "index.html").is_file() or not (web / ".vite/manifest.json").is_file():
                raise RuntimeError("The candidate produced no console build manifest")
            (web / "release.json").write_text(json.dumps({
                "revision": git(checkout, "rev-parse", "HEAD").stdout.strip(),
                "bun": version, "built_at": time.time(),
            }) + "\n")


def exchange_artifacts(candidate, checkout, backup):
    """Move validated artifacts on the same filesystem; record every move for recovery."""
    moved = []
    try:
        for index, name in enumerate(GENERATED):
            source, destination = candidate / name, checkout / name
            if not source.exists():
                continue
            previous = backup / str(index)
            had_previous = destination.exists()
            if had_previous:
                destination.rename(previous)
            moved.append((destination, previous, had_previous))
            destination.parent.mkdir(parents=True, exist_ok=True)
            source.rename(destination)
        return moved
    except BaseException:
        restore_artifacts(moved)
        raise


def restore_artifacts(moved):
    for destination, previous, had_previous in reversed(moved):
        if destination.is_symlink() or destination.is_file():
            destination.unlink()
        elif destination.exists():
            shutil.rmtree(destination)
        if had_previous:
            previous.rename(destination)


def provision(directory, remote, config_path):
    """Create only our own clone; never modify the development checkout."""
    directory = Path(directory)
    settings = {"owner": OWNER, "remote": remote, "config_path": str(config_path)}
    marker = directory / "deployment.json"
    if directory.exists():
        if not marker.is_file() or json.loads(marker.read_text()) != settings:
            raise RuntimeError(f"Refusing to reuse an unrelated deployment: {directory}")
    else:
        directory.mkdir(parents=True, mode=0o700)
        marker.write_text(json.dumps(settings, indent=2) + "\n")
    checkout = directory / "checkout"
    if not checkout.exists():
        with tempfile.TemporaryDirectory(prefix="install-", dir=directory) as temporary:
            candidate = Path(temporary) / "checkout"
            git(directory, "clone", "--no-local", "--single-branch", "--branch", "main",
                "--", remote, str(candidate))
            validate(candidate, config_path)
            candidate.rename(checkout)
    deployment = Deployment(directory)
    deployment.check_checkout()
    installed = directory / "updater.py"
    if Path(__file__).resolve() != installed.resolve():
        temporary = directory / "updater.py.tmp"
        shutil.copyfile(__file__, temporary)
        temporary.replace(installed)
    return checkout / "sm-manager"


class Deployment:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.settings = json.loads((self.directory / "deployment.json").read_text())
        if self.settings.get("owner") != OWNER:
            raise RuntimeError("Not an SM Manager-owned deployment")
        self.checkout = self.directory / "checkout"

    def check_checkout(self):
        if git(self.checkout, "symbolic-ref", "--short", "HEAD").stdout.strip() != "main":
            raise RuntimeError("Runtime checkout must stay on main; refusing to change branches")
        if git(self.checkout, "remote", "get-url", "origin").stdout.strip() != self.settings["remote"]:
            raise RuntimeError("Runtime origin changed; refusing to update")
        if git(self.checkout, "status", "--porcelain", "--untracked-files=all").stdout.strip():
            raise RuntimeError("Runtime checkout has local changes; leaving them untouched")
        return git(self.checkout, "rev-parse", "HEAD").stdout.strip()

    def service(self, command, check=True):
        config = json.loads(Path(self.settings["config_path"]).read_text())
        units = [SERVICE]
        if config.get("v2") and command in ("stop", "start", "restart"):
            units += ["sm-manager-monitor.service", "sm-manager-ovis.service"]
        return run(["systemctl", "--user", command, *units], check=check, timeout=900)

    def healthy(self, timeout=45):
        config = json.loads(Path(self.settings["config_path"]).read_text())
        origin = f"http://127.0.0.1:{int(config['port'])}"
        credential = None
        paths = ["/api/health"]
        if config.get("v2"):
            file = Path(self.settings["config_path"]).parent / "v2" / "health.json"
            if file.is_file():
                credential = json.loads(file.read_text())
                if credential.get("port") != int(config["port"]) or not credential.get("token"):
                    return False
            paths += ["/api/gateway-health", "/agents/api/health?scope=bridge"]
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                for path in paths:
                    request = origin + path
                    if credential:
                        request = urllib.request.Request(request)
                        request.add_unredirected_header("X-ST-Local", credential["token"])
                    with opener.open(request, timeout=2) as response:
                        data = json.load(response)
                        if not isinstance(data, dict) or (not path.startswith("/agents/") and data.get("status") != "ok"):
                            raise ValueError("Service is not ready")
                        if path.startswith("/agents/") and (data.get("ok") is not True or data.get("auth", {}).get("authenticated") is not True):
                            raise ValueError("Agents authentication is not ready")
                return True
            except (OSError, ValueError, urllib.error.URLError):
                time.sleep(1)
        return False

    def refresh(self, prepare=False):
        # A restart invokes ExecStartPre while the timer holds this lock. That
        # pre-start call must use the prepared checkout without waiting on itself.
        with (self.directory / "update.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                if prepare:
                    print("An update is already preparing the runtime checkout.", flush=True)
                    return False
                raise RuntimeError("An update is already in progress; try again shortly")
            return self._refresh(prepare)

    def _refresh(self, prepare):
        retained = self.directory / "previous-artifacts"
        if retained.exists() or retained.is_symlink():
            marker = retained / "release.json"
            if retained.is_symlink() or not marker.is_file() or json.loads(marker.read_text()).get("owner") != BACKUP_OWNER:
                raise RuntimeError("Refusing to replace unrelated previous-artifacts directory")
        previous = self.check_checkout()
        git(self.checkout, "fetch", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main")
        target = git(self.checkout, "rev-parse", "refs/remotes/origin/main").stdout.strip()
        if previous == target:
            print(f"Already running main at {target[:12]}.", flush=True)
            return False
        if git(self.checkout, "merge-base", "--is-ancestor", previous, target, check=False).returncode:
            raise RuntimeError("main is not a fast-forward; leaving the installed version untouched")
        print(f"Validating main {previous[:12]} -> {target[:12]}...", flush=True)
        with tempfile.TemporaryDirectory(prefix="candidate-", dir=self.directory) as temporary:
            candidate = Path(temporary) / "checkout"
            git(self.directory, "clone", "--shared", "--no-checkout", "--", str(self.checkout), str(candidate))
            git(candidate, "checkout", "--detach", target)
            validate(candidate, self.settings.get("config_path"))
            if self.check_checkout() != previous:
                raise RuntimeError("Runtime checkout changed during validation; update cancelled")
            active = not prepare and self.service("is-active", check=False).returncode == 0
            if active:
                self.service("stop")
            backup = Path(temporary) / "previous-artifacts"
            backup.mkdir()
            moved = []
            try:
                git(self.checkout, "merge", "--ff-only", "--no-edit", target)
                moved = exchange_artifacts(candidate, self.checkout, backup)
                if active:
                    self.service("start")
                    if not self.healthy():
                        raise RuntimeError("Updated service did not become healthy")
            except ERRORS:
                # Exclusively our clean runtime clone. Restore code and build together.
                if active:
                    self.service("stop")
                restore_artifacts(moved)
                git(self.checkout, "reset", "--hard", previous)
                if active:
                    self.service("start")
                print(f"Restored previous revision {previous[:12]}.", flush=True)
                raise
            # Keep the previous generated artifacts, with the source commit still in
            # this clone, until a later successful update. Never copy private state.
            if retained.exists():
                shutil.rmtree(retained)
            backup.rename(retained)
            (retained / "release.json").write_text(json.dumps({"owner": BACKUP_OWNER, "revision": previous,
                "paths": {str(i): name for i, name in enumerate(GENERATED) if (retained / str(i)).exists()}}) + "\n")
        print(f"Installed main at {target[:12]}.", flush=True)
        return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["prepare", "update"])
    parser.add_argument("--directory", type=Path, default=Path(__file__).resolve().parent)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        Deployment(args.directory).refresh(prepare=args.command == "prepare")
    except ERRORS as error:
        if args.command == "prepare":
            # Network/auth/test failures must not prevent offline boot.
            print(f"Update skipped; starting the installed version: {error}", file=sys.stderr, flush=True)
        else:
            parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
