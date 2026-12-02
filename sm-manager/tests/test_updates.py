import contextlib
import fcntl
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import manage, updater


class UpdateTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.remote = self.root / "remote"
        self.remote.mkdir()
        updater.git(self.remote, "init", "-b", "main")
        updater.git(self.remote, "config", "user.name", "Test")
        updater.git(self.remote, "config", "user.email", "test@example.invalid")
        self.app = self.remote / "sm-manager"
        self.app.mkdir()
        (self.app / "sm_manager").mkdir()
        (self.app / "sm_manager/__main__.py").write_text("")
        (self.app / "tests").mkdir()
        (self.app / "tests/test_app.py").write_text(
            "import os, unittest\nfrom pathlib import Path\n"
            "class AppTest(unittest.TestCase):\n"
            "    def test_app(self):\n"
            "        self.assertFalse(Path('broken').exists())\n"
            "        self.assertTrue(os.environ['CODEX_HOME'].startswith(os.environ['HOME']))\n")
        (self.remote / ".gitignore").write_text("__pycache__/\n")
        self.commit("initial")
        self.config = self.root / "config.json"
        self.config.write_text(json.dumps({"port": 8790}))
        self.directory = self.root / "deployment"
        updater.provision(self.directory, str(self.remote), self.config)
        self.deployment = updater.Deployment(self.directory)
        self.previous = self.deployment.check_checkout()
        self.calls = []
        self.active = True
        self.service_patch = patch.object(self.deployment, "service", side_effect=self.service)
        self.service_patch.start()
        self.addCleanup(self.service_patch.stop)
        self.health_patch = patch.object(self.deployment, "healthy", return_value=True)
        self.health = self.health_patch.start()
        self.addCleanup(self.health_patch.stop)

    def service(self, command, check=True):
        self.calls.append(command)
        if command == "stop":
            self.active = False
        elif command == "start":
            # Model ExecStartPre re-entry while the timer still owns its lock.
            self.assertFalse(updater.Deployment(self.directory).refresh(prepare=True))
            self.active = True
        return subprocess.CompletedProcess([], 0 if command != "is-active" or self.active else 3)

    def commit(self, name):
        updater.git(self.remote, "add", ".")
        updater.git(self.remote, "commit", "-m", name)
        return updater.git(self.remote, "rev-parse", "HEAD").stdout.strip()

    def new_main(self, broken=False):
        (self.app / ("broken" if broken else "version")).write_text("new\n")
        return self.commit("new main")

    def test_update_checks_out_remote_main_and_restarts_once(self):
        target = self.new_main()
        self.assertTrue(self.deployment.refresh())
        self.assertEqual(self.deployment.check_checkout(), target)
        self.assertEqual(self.calls, ["is-active", "stop", "start"])
        self.health.assert_called_once()
        self.calls.clear()
        self.assertFalse(self.deployment.refresh())
        self.assertEqual(self.calls, [])

    def test_prepare_fetches_before_boot_without_systemctl(self):
        target = self.new_main()
        self.assertTrue(self.deployment.refresh(prepare=True))
        self.assertEqual(self.deployment.check_checkout(), target)
        self.assertEqual(self.calls, [])

    def test_failed_tests_leave_running_version_untouched(self):
        self.new_main(broken=True)
        with self.assertRaisesRegex(RuntimeError, "FAILED"):
            self.deployment.refresh()
        self.assertEqual(self.deployment.check_checkout(), self.previous)
        self.assertEqual(self.calls, [])

    def test_offline_update_retains_runtime_and_prepare_allows_boot(self):
        self.remote.rename(self.root / "offline")
        with self.assertRaises(RuntimeError):
            self.deployment.refresh()
        self.assertEqual(self.deployment.check_checkout(), self.previous)
        with patch.object(sys, "argv", ["updater.py", "prepare", "--directory", str(self.directory)]):
            with contextlib.redirect_stderr(io.StringIO()) as stderr:
                updater.main()
        self.assertIn("starting the installed version", stderr.getvalue())
        self.assertEqual(self.calls, [])

    def test_unhealthy_update_restores_previous_revision(self):
        self.new_main()
        self.health.return_value = False
        with self.assertRaisesRegex(RuntimeError, "did not become healthy"):
            self.deployment.refresh()
        self.assertEqual(self.deployment.check_checkout(), self.previous)
        self.assertEqual(self.calls, ["is-active", "stop", "start", "stop", "start"])
        self.assertTrue(self.active)

    def test_manually_stopped_app_stays_stopped(self):
        self.new_main()
        self.active = False
        self.deployment.refresh()
        self.assertEqual(self.calls, ["is-active"])
        self.health.assert_not_called()

    def test_dirty_runtime_is_not_overwritten(self):
        self.new_main()
        note = self.deployment.checkout / "local-note"
        note.write_text("keep this")
        with self.assertRaisesRegex(RuntimeError, "local changes"):
            self.deployment.refresh()
        self.assertEqual(note.read_text(), "keep this")
        self.assertEqual(self.calls, [])

    def test_other_branches_and_changed_origins_are_rejected(self):
        updater.git(self.deployment.checkout, "checkout", "-b", "feature")
        with self.assertRaisesRegex(RuntimeError, "must stay on main"):
            self.deployment.refresh()
        updater.git(self.deployment.checkout, "checkout", "main")
        updater.git(self.deployment.checkout, "remote", "set-url", "origin", str(self.root / "other"))
        with self.assertRaisesRegex(RuntimeError, "origin changed"):
            self.deployment.refresh()
        self.assertEqual(self.calls, [])

    def test_remote_rewind_is_rejected(self):
        self.new_main()
        self.deployment.refresh(prepare=True)
        current = self.deployment.check_checkout()
        updater.git(self.remote, "reset", "--hard", self.previous)
        with self.assertRaisesRegex(RuntimeError, "not a fast-forward"):
            self.deployment.refresh()
        self.assertEqual(self.deployment.check_checkout(), current)
        self.assertEqual(self.calls, [])

    def test_concurrent_update_is_rejected_and_prestart_does_not_deadlock(self):
        with (self.directory / "update.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with self.assertRaisesRegex(RuntimeError, "already in progress"):
                self.deployment.refresh()
            self.assertFalse(self.deployment.refresh(prepare=True))
        self.assertEqual(self.calls, [])

    def test_installed_helper_does_not_depend_on_source_checkout(self):
        installed = self.directory / "updater.py"
        result = subprocess.run([sys.executable, str(installed), "prepare"], cwd=self.root,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(self.previous[:12], result.stdout)

    def test_unrelated_deployment_directory_is_preserved(self):
        other = self.root / "unrelated"
        other.mkdir()
        with self.assertRaisesRegex(RuntimeError, "unrelated deployment"):
            updater.provision(other, str(self.remote), self.config)
        self.assertEqual(list(other.iterdir()), [])

    def test_react_validation_prefers_configured_v2_bun_over_path_and_respects_env_override(self):
        def make_fake_bun(directory, version):
            directory.mkdir(parents=True, exist_ok=True)
            script = directory / "bun"
            script.write_text(
                f"#!{sys.executable}\n"
                "import sys\nfrom pathlib import Path\n"
                f"if sys.argv[1:] == ['--version']: print({version!r}); sys.exit(0)\n"
                "if sys.argv[1:] == ['run', 'build']:\n"
                "    web = Path('sm_manager/web')\n"
                "    (web / '.vite').mkdir(parents=True, exist_ok=True)\n"
                "    (web / 'index.html').write_text('ok')\n"
                "    (web / '.vite/manifest.json').write_text('{}')\n"
            )
            script.chmod(0o755)
            return script

        wrong_bun = make_fake_bun(self.root / "mise-bun", "1.4.2")
        pinned_bun = make_fake_bun(self.root / "pinned-bun", "1.4.4")
        self.config.write_text(json.dumps({"port": 8790, "v2": {"bun": str(pinned_bun)}}))
        (self.remote / ".gitignore").write_text("__pycache__/\nsm-manager/sm_manager/web/\n")
        (self.app / "package.json").write_text(json.dumps({"packageManager": "bun@1.4.4"}))
        (self.app / "frontend").mkdir()
        (self.app / "frontend/package.json").write_text("{}")
        target = self.commit("add react app")

        base_env = {k: v for k, v in os.environ.items() if k != "SM_MANAGER_BUN"}
        base_env["PATH"] = str(wrong_bun.parent) + os.pathsep + base_env.get("PATH", "")

        with patch.dict(os.environ, {**base_env, "SM_MANAGER_BUN": str(wrong_bun)}, clear=True):
            with self.assertRaisesRegex(RuntimeError, "requires Bun 1.4.4, found 1.4.2"):
                self.deployment.refresh()
        self.assertEqual(self.deployment.check_checkout(), self.previous)

        with patch.dict(os.environ, base_env, clear=True):
            self.assertTrue(self.deployment.refresh())
        self.assertEqual(self.deployment.check_checkout(), target)
        release = json.loads((self.deployment.checkout / "sm-manager/sm_manager/web/release.json").read_text())
        self.assertEqual(release["revision"], target)
        self.assertEqual(release["bun"], "1.4.4")


class ManageTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.unit = self.root / manage.SERVICE
        self.config = {"roots": [], "port": 8790, "data_dir": str(self.root / "data"),
                       "public_url": "https://private.example.invalid",
                       "https_mapping": {"service": "existing-proxy.service"}}
        for name, value in (("UNIT", self.unit), ("CLI", self.root / "bin/sm"), ("config_path", lambda: self.root / "config.json"),
                            ("load_config", lambda: self.config.copy())):
            patcher = patch.object(manage, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_install_preserves_private_access_and_uses_installed_helper(self):
        def command(args, **kwargs):
            return subprocess.CompletedProcess(args, 0, "git@example.invalid:app.git\n", "")
        with patch.object(manage, "run", side_effect=command) as commands:
            with patch.object(updater, "provision", return_value=self.root / "runtime") as provision:
                with patch.object(manage, "serve_state", side_effect=AssertionError("No route changes")):
                    manage.install(False, auto_update=True)
        written = self.unit.read_text()
        self.assertIn(f'WorkingDirectory={self.root}/runtime', written)
        self.assertIn("updater.py\" prepare", written)
        self.assertIn("--config", written)
        self.assertIn("NoNewPrivileges=true", written)
        self.assertIn("Wants=sm-manager-faceplate.service", written)
        helper = self.unit.with_name(manage.FACEPLATE_SERVICE).read_text()
        self.assertIn("PartOf=sm-manager.service", helper)
        self.assertIn("After=sm-manager.service", helper)
        self.assertIn("faceplate-service", helper)
        self.assertIn(str(self.root / "runtime"), manage.CLI.read_text())
        self.assertIn("OnUnitInactiveSec=5min", self.unit.with_name(manage.UPDATE_TIMER).read_text())
        self.assertIn("updater.py\" update", self.unit.with_name(manage.UPDATE_SERVICE).read_text())
        saved = json.loads((self.root / "config.json").read_text())
        self.assertEqual(saved["public_url"], self.config["public_url"])
        self.assertEqual(saved["https_mapping"], self.config["https_mapping"])
        self.assertTrue(any(call.args[0][:2] == ["loginctl", "enable-linger"] for call in commands.call_args_list))
        provision.assert_called_once()
        if shutil.which("systemd-analyze"):
            result = subprocess.run(["systemd-analyze", "--user", "verify", str(self.unit),
                                     str(self.unit.with_name(manage.UPDATE_SERVICE)),
                                     str(self.unit.with_name(manage.UPDATE_TIMER))],
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_install_refuses_unrelated_cli_or_helper(self):
        for path in (manage.CLI, self.unit.with_name(manage.FACEPLATE_SERVICE)):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("unrelated")
            with patch.object(manage, "run") as commands, self.assertRaisesRegex(RuntimeError, "unrelated"):
                manage.install(False)
            commands.assert_not_called()
            self.assertEqual(path.read_text(), "unrelated")
            path.unlink()

    def test_install_refuses_to_overwrite_unrelated_timer(self):
        timer = self.unit.with_name(manage.UPDATE_TIMER)
        timer.write_text("unrelated")
        with patch.object(manage, "run") as commands:
            with self.assertRaisesRegex(RuntimeError, "unrelated unit"):
                manage.install(False, auto_update=True)
        commands.assert_not_called()
        self.assertEqual(timer.read_text(), "unrelated")

    def test_uninstall_removes_owned_timer_and_retains_deployment(self):
        deployment = self.root / "deployment"
        deployment.mkdir()
        (deployment / "keep").write_text("runtime")
        self.config["deployment_dir"] = str(deployment)
        for name in (manage.SERVICE, manage.UPDATE_SERVICE, manage.UPDATE_TIMER, manage.FACEPLATE_SERVICE):
            self.unit.with_name(name).write_text(manage.MARKER)
        with patch.object(manage, "run") as commands:
            manage.uninstall()
        self.assertEqual((deployment / "keep").read_text(), "runtime")
        self.assertFalse(self.unit.with_name(manage.UPDATE_TIMER).exists())
        self.assertFalse(self.unit.with_name(manage.FACEPLATE_SERVICE).exists())
        self.assertNotIn("deployment_dir", json.loads((self.root / "config.json").read_text()))
        commands.assert_any_call(["systemctl", "--user", "disable", "--now", manage.UPDATE_TIMER])

    def test_install_v2_pins_configured_bun_in_units_and_update_command(self):
        pinned_bun = "/opt/pinned-bun/bun"
        deployment = self.root / "deployment"
        self.config["deployment_dir"] = str(deployment)
        self.config["allowed_hosts"] = ["localhost"]
        self.config["v2"] = {
            "bun": pinned_bun,
            "env_file": str(self.root / "ovis.env"),
            "monitor_port": 8791,
            "ovis_port": 8792,
            "owner_login": "owner@example.invalid",
            "state_dir": str(self.root / "state"),
            "identity_origin": "https://private.example.invalid",
        }
        def fake_which(name):
            return {
                "git": "/usr/bin/git",
                "ss": "/usr/bin/ss",
                "tailscale": "/opt/tailscale/tailscale",
                "bun": "/opt/stale-mise-bun/bun",
                "node": "/opt/node/bin/node",
            }.get(name)
        def command(args, **kwargs):
            return subprocess.CompletedProcess(args, 0, "git@example.invalid:app.git\n", "")
        with patch.object(manage.shutil, "which", side_effect=fake_which), \
                patch.object(manage, "run", side_effect=command), \
                patch.object(updater, "provision", return_value=self.root / "runtime"):
            manage.install(False, auto_update=True)

        update_unit = self.unit.with_name(manage.UPDATE_SERVICE).read_text()
        prepare_unit = self.unit.with_name("sm-manager-prepare.service").read_text()
        for unit_text in (update_unit, prepare_unit):
            self.assertIn(f'Environment="SM_MANAGER_BUN={pinned_bun}"', unit_text)
            self.assertIn('Environment="PATH=/opt/pinned-bun:', unit_text)
            self.assertNotIn("/opt/stale-mise-bun", unit_text)
        if shutil.which("systemd-analyze"):
            result = subprocess.run(
                ["systemd-analyze", "--user", "verify",
                 str(self.unit.with_name(manage.UPDATE_SERVICE)),
                 str(self.unit.with_name("sm-manager-prepare.service"))],
                capture_output=True, text=True, timeout=10,
                env={**os.environ, "XDG_RUNTIME_DIR": str(self.root)},
            )
            self.assertEqual(result.returncode, 0, result.stderr)

        clean_env = {k: v for k, v in os.environ.items() if k != "SM_MANAGER_BUN"}
        with patch.dict(os.environ, clean_env, clear=True), \
                patch.object(sys, "argv", ["manage.py", "update"]), \
                patch.object(manage, "run") as run_cmd:
            manage.main()
        self.assertEqual(run_cmd.call_args.kwargs["env"]["SM_MANAGER_BUN"], pinned_bun)

        with patch.dict(os.environ, {**clean_env, "SM_MANAGER_BUN": "/custom/bun"}, clear=True), \
                patch.object(sys, "argv", ["manage.py", "update"]), \
                patch.object(manage, "run") as run_cmd:
            manage.main()
        self.assertIsNone(run_cmd.call_args.kwargs["env"])


class ArtifactTests(unittest.TestCase):
    def test_recovery_restores_previous_assets_and_removes_new_dependencies(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            checkout, candidate, backup = [root / part for part in ('runtime', 'candidate', 'backup')]
            backup.mkdir()
            old = checkout / updater.GENERATED[0]
            old.mkdir(parents=True)
            (old / 'version').write_text('previous')
            for name in updater.GENERATED:
                folder = candidate / name
                folder.mkdir(parents=True)
                (folder / 'version').write_text('candidate')
            moved = updater.exchange_artifacts(candidate, checkout, backup)
            self.assertEqual((old / 'version').read_text(), 'candidate')
            updater.restore_artifacts(moved)
            self.assertEqual((old / 'version').read_text(), 'previous')
            for name in updater.GENERATED[1:]:
                self.assertFalse((checkout / name).exists())

    def test_partial_artifact_failure_restores_already_switched_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            checkout, candidate, backup = [root / part for part in ('runtime', 'candidate', 'backup')]
            backup.mkdir()
            for base, text in [(checkout, 'previous'), (candidate, 'candidate')]:
                for name in updater.GENERATED[:2]:
                    folder = base / name
                    folder.mkdir(parents=True)
                    (folder / 'version').write_text(text)
            original = Path.rename
            def rename(path, destination):
                if path == candidate / updater.GENERATED[1]:
                    raise OSError('fixture disk failure')
                return original(path, destination)
            with patch.object(Path, 'rename', rename), self.assertRaisesRegex(OSError, 'fixture disk failure'):
                updater.exchange_artifacts(candidate, checkout, backup)
            for name in updater.GENERATED[:2]:
                self.assertEqual((checkout / name / 'version').read_text(), 'previous')


if __name__ == "__main__":
    unittest.main()
