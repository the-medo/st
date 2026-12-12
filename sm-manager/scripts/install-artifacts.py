#!/usr/bin/env python3
"""Install the project-independent artifact CLI and agent skill; keep data private."""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
MARKER = "Managed by ST install-artifacts.py"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--publish-url", required=True)
    parser.add_argument("--library-url", help="Owner-only console artifacts page")
    parser.add_argument("--bun", default=shutil.which("bun"), help="Stable Bun executable for on-demand diagram rendering")
    parser.add_argument("--agents-data-dir", help="Agents sidebar directory containing projects.json (same ST_OVIS_SIDEBAR_DATA as Agents)")
    args = parser.parse_args()
    url = urlsplit(args.publish_url)
    if url.scheme != "https" or not url.hostname or url.path not in ("", "/") or url.username or url.query or url.fragment:
        parser.error("Use the publisher's HTTPS origin.")
    renderer = ROOT / "sm_manager/web/diagram-renderer"
    playwright = ROOT / "node_modules/playwright-core"
    if not args.bun or not Path(args.bun).is_file() or not (renderer / "index.html").is_file() or not (playwright / "package.json").is_file():
        parser.error("Install dependencies and build first (bun install --frozen-lockfile && bun run build); provide --bun if needed.")
    os.umask(0o077)
    config_root = Path.home() / ".config/herdr-artifacts"
    data_root = Path.home() / ".local/share/herdr-artifacts"
    runtime = data_root / "runtime"
    cli = Path.home() / ".local/bin/herdr-artifacts"
    skills = [
        Path(os.environ.get(variable) or Path.home() / folder) / "skills/herdr-artifacts/SKILL.md"
        for variable, folder in (("CODEX_HOME", ".codex"), ("CLAUDE_CONFIG_DIR", ".claude"))
    ]
    for target in (cli, *skills):
        if target.exists() and MARKER not in target.read_text():
            parser.error(f"{target} already exists and belongs to another installation.")
    for folder in (config_root, runtime / "scripts", runtime / "sm_manager", cli.parent, *(skill.parent for skill in skills)):
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    config_path = config_root / "config.json"
    settings = json.loads(config_path.read_text()) if config_path.exists() else {}
    agents_root = Path(args.agents_data_dir or settings.get("agents_data_dir") or os.environ.get("ST_OVIS_SIDEBAR_DATA") or os.environ.get("MEDO_SIDEBAR_ROOT") or Path.home() / ".local/share/st-ovis/sidebar").expanduser().resolve()
    if not (agents_root / "projects.json").is_file():
        parser.error("Pass --agents-data-dir pointing to the existing Agents sidebar directory (projects.json).")
    settings["agents_data_dir"] = str(agents_root)
    settings.setdefault("data_dir", str(data_root / "library"))
    settings.setdefault("publish_key_file", str(config_root / "publish.key"))
    settings.update(publish_url=args.publish_url.rstrip("/"), cli=str(cli))
    if args.library_url:
        library_url = urlsplit(args.library_url)
        if library_url.scheme != "https" or not library_url.hostname or library_url.username or library_url.query or library_url.fragment:
            parser.error("Use the owner-only library's HTTPS page URL without a query or fragment.")
        settings["library_url"] = args.library_url
    key = Path(settings["publish_key_file"])
    if not key.exists():
        key.write_text(secrets.token_urlsafe(48) + "\n")
        key.chmod(0o600)
    for name in ("sm_manager/__init__.py", "sm_manager/artifacts.py", "sm_manager/artifact_context.py", "scripts/artifacts.py", "scripts/render-excalidraw.ts"):
        shutil.copyfile(ROOT / name, runtime / name)
    shutil.copytree(renderer, runtime / "sm_manager/web/diagram-renderer", dirs_exist_ok=True)
    shutil.copytree(playwright.resolve(), runtime / "node_modules/playwright-core", dirs_exist_ok=True)
    settings["diagram_renderer"] = [str(Path(args.bun).resolve()), str(runtime / "scripts/render-excalidraw.ts")]
    cli.write_text(f'''#!/usr/bin/env python3
# {MARKER}
import os, runpy
os.environ.setdefault("HERDR_ARTIFACTS_CONFIG", {str(config_path)!r})
runpy.run_path({str(runtime / 'scripts/artifacts.py')!r}, run_name="__main__")
''')
    cli.chmod(0o755)
    for skill in skills:
        shutil.copyfile(ROOT / "skills/herdr-artifacts/SKILL.md", skill)
        shutil.copytree(ROOT / "skills/herdr-artifacts/references", skill.parent / "references", dirs_exist_ok=True)
    config_path.write_text(json.dumps(settings, indent=2) + "\n")
    config_path.chmod(0o600)
    print(json.dumps({"cli": str(cli), "skills": [str(skill) for skill in skills], "config": str(config_path), "publish_url": settings["publish_url"]}, indent=2))


if __name__ == "__main__":
    main()
