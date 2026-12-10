#!/usr/bin/env python3
"""Install and supervise the private media stack with NAS storage and VPN kill switch."""

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import time
import urllib.request

ROOT = Path.home() / ".local/share/stapp-media"
CONFIG = Path.home() / ".config/stapp/media-deployment.json"
NETWORK_FS = {"cifs", "nfs", "nfs4"}
SERVICES = (
    "gluetun",
    "qbittorrent",
    "prowlarr",
    "sonarr",
    "radarr",
    "jellyfin",
    "seerr",
    "chaptarr",
)


def run(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def compose_command(*args):
    docker = shutil.which("docker") or str(Path.home() / ".local/bin/docker")
    return [
        docker,
        "compose",
        "--project-directory",
        str(ROOT),
        "-f",
        str(ROOT / "compose.yml"),
        *args,
    ]


def compose(*args, **kwargs):
    return subprocess.run(compose_command(*args), check=True, **kwargs)


def private_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.write_text(json.dumps(value, indent=2) + "\n")
    path.chmod(0o600)


def filesystem(path):
    path.stat()
    mounts = json.loads(
        run("findmnt", "-J", "-T", str(path), "-o", "TARGET,SOURCE,FSTYPE")
    )["filesystems"]
    return next(m for m in reversed(mounts) if m["fstype"] != "autofs")


def check_storage(config):
    library = Path(config["library"])
    nas_paths = [
        Path(config["mount"]),
        library,
        library / "downloads",
        library / "movies",
        library / "tv",
    ]
    for key in ("audiobooks", "ebooks"):
        if config.get(key):
            nas_paths.append(Path(config[key]))
    for path in nas_paths:
        mount = filesystem(path)
        if mount["fstype"] not in NETWORK_FS or mount["source"] != config["source"]:
            raise RuntimeError("Expected NAS share is absent; refusing local fallback")
    for path in (ROOT, ROOT / "config", ROOT / "cache"):
        if filesystem(path)["fstype"] in NETWORK_FS:
            raise RuntimeError("App configs and caches must stay on local storage")


def parse_wireguard_conf(path):
    data = {}
    for raw in Path(path).read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or line.startswith("[") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        data[k.strip()] = v.strip()
    if "PrivateKey" not in data:
        raise ValueError("WireGuard config is missing PrivateKey")
    addr = data.get("Address", "10.2.0.2/32").split(",")[0].strip()
    return {
        "private_key": data["PrivateKey"],
        "address": addr,
    }


def write_units():
    units = Path.home() / ".config/systemd/user"
    units.mkdir(parents=True, exist_ok=True)
    (units / "stapp-media.service").write_text(
        f"""[Unit]
Description=Private automated media stack (Gluetun, qBittorrent, Arr, Chaptarr, Jellyfin, Seerr)
After=network-online.target
StartLimitIntervalSec=0

[Service]
Environment=PATH={Path.home()}/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/python3 {ROOT}/manage.py run
ExecStop=/usr/bin/python3 {ROOT}/manage.py stop-containers
Restart=always
RestartSec=30
TimeoutStopSec=120
UMask=0077

[Install]
WantedBy=default.target
"""
    )


def pin_compose_images(compose_path):
    docker = shutil.which("docker") or str(Path.home() / ".local/bin/docker")
    text = compose_path.read_text()

    def replace_image(match):
        prefix, image = match.group(1), match.group(2).strip()
        if "@sha256:" in image:
            return match.group(0)
        digests = json.loads(
            run(docker, "image", "inspect", image, "--format", "{{json .RepoDigests}}")
        )
        if not digests:
            return match.group(0)
        digest = digests[0].split("@", 1)[1]
        return f"{prefix}{image}@{digest}"

    pinned = re.sub(r"^(\s+image:\s+)(\S+)$", replace_image, text, flags=re.M)
    compose_path.write_text(pinned)


def install(args):
    if CONFIG.exists() or ROOT.exists():
        raise RuntimeError("Already staged; inspect existing runtime or remove it first")
    mount_path = Path(args.mount).resolve(strict=True)
    mount = filesystem(mount_path)
    if mount["fstype"] not in NETWORK_FS:
        raise RuntimeError("--mount must be an existing NAS mount")

    wg = parse_wireguard_conf(Path(args.wg_conf).expanduser().resolve(strict=True))

    library = mount_path / args.subdir
    for sub in (
        "downloads",
        "downloads/movies",
        "downloads/tv",
        "downloads/books",
        "downloads/audiobooks",
        "movies",
        "tv",
    ):
        (library / sub).mkdir(parents=True, exist_ok=True)
    audiobooks = mount_path / "audiobooks"
    ebooks = mount_path / "ebooks"
    audiobooks.mkdir(parents=True, exist_ok=True)
    ebooks.mkdir(parents=True, exist_ok=True)

    for port in (8080, 18001, 9696, 8989, 7878, 8096, 5055, 8789):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", port))

    ROOT.mkdir(parents=True, mode=0o700)
    if filesystem(ROOT)["fstype"] in NETWORK_FS:
        raise RuntimeError("Local runtime directory cannot live on a network share")
    for svc in SERVICES:
        (ROOT / "config" / svc).mkdir(parents=True, exist_ok=True)
    (ROOT / "cache" / "jellyfin").mkdir(parents=True, exist_ok=True)

    src_dir = Path(__file__).resolve().parent
    shutil.copy2(src_dir / "compose.yml", ROOT / "compose.yml")
    shutil.copy2(src_dir / "manage.py", ROOT / "manage.py")
    (ROOT / "manage.py").chmod(0o700)

    uid, gid = os.getuid(), os.getgid()
    env_lines = [
        f"MEDIA_LIBRARY={library}",
        f"AUDIOBOOKS_DIR={audiobooks}",
        f"EBOOKS_DIR={ebooks}",
        f"PUID={uid}",
        f"PGID={gid}",
        f"TZ={args.tz}",
        f"VPN_SERVICE_PROVIDER={args.vpn_provider}",
        f"JELLYFIN_URL={args.jellyfin_url}",
        f"LAN_IP={args.lan_ip}",
        "QBIT_PORT=8080",
        "GLUETUN_CONTROL_PORT=18001",
        "PROWLARR_PORT=9696",
        "SONARR_PORT=8989",
        "RADARR_PORT=7878",
        "JELLYFIN_PORT=8096",
        "SEERR_PORT=5055",
        "CHAPTARR_PORT=8789",
    ]
    env_file = ROOT / ".env"
    env_file.write_text("\n".join(env_lines) + "\n")
    env_file.chmod(0o600)

    vpn_lines = [
        f"WIREGUARD_PRIVATE_KEY={wg['private_key']}",
        f"WIREGUARD_ADDRESSES={wg['address']}",
        f"SERVER_COUNTRIES={args.vpn_countries}",
    ]
    vpn_file = ROOT / "vpn.env"
    vpn_file.write_text("\n".join(vpn_lines) + "\n")
    vpn_file.chmod(0o600)

    config = {
        "mount": str(mount_path),
        "source": mount["source"],
        "library": str(library),
        "audiobooks": str(audiobooks),
        "ebooks": str(ebooks),
        "jellyfin_url": args.jellyfin_url,
        "lan_ip": args.lan_ip,
        "vpn_provider": args.vpn_provider,
        "vpn_countries": args.vpn_countries,
    }
    private_json(CONFIG, config)

    # Pull all images and pin by digest before starting.
    compose("pull")
    pin_compose_images(ROOT / "compose.yml")

    write_units()
    subprocess.run(["systemctl", "--user", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "--user", "enable", "stapp-media.service"], check=True)
    print(f"Staged stapp-media at {ROOT} (library: {library})")


def load_config():
    return json.loads(CONFIG.read_text())


def run_supervisor():
    config = load_config()
    check_storage(config)
    compose("up", "-d", "--remove-orphans")
    while True:
        time.sleep(20)
        check_storage(config)
        out = run(*compose_command("ps", "--status", "running", "--services"))
        running = {line.strip() for line in out.splitlines() if line.strip()}
        if not set(SERVICES).issubset(running):
            missing = sorted(set(SERVICES) - running)
            raise RuntimeError(f"Services not running: {', '.join(missing)}")


def stop_containers():
    compose("down", "--remove-orphans")


def query_gluetun():
    info = {}
    for key, path in (
        ("public_ip", "/v1/publicip/ip"),
        ("port_forwarded", "/v1/portforward"),
    ):
        try:
            with urllib.request.urlopen(
                f"http://127.0.0.1:18001{path}", timeout=5
            ) as resp:
                info[key] = json.loads(resp.read().decode())
        except Exception as exc:
            info[key] = {"error": str(exc)}
    return info


def status():
    config = load_config()
    check_storage(config)
    ps = run(*compose_command("ps", "--format", "table {{.Name}}\t{{.Status}}\t{{.Ports}}"))
    print(ps)
    print("\nGluetun VPN status:")
    print(json.dumps(query_gluetun(), indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_inst = sub.add_parser("install")
    p_inst.add_argument("--mount", required=True, help="Existing NAS mount path")
    p_inst.add_argument("--subdir", default="library", help="Subdirectory on NAS share")
    p_inst.add_argument("--wg-conf", required=True, help="Path to Proton WireGuard .conf")
    p_inst.add_argument("--vpn-provider", default="protonvpn")
    p_inst.add_argument("--vpn-countries", default="Switzerland,Netherlands")
    p_inst.add_argument("--jellyfin-url", required=True)
    p_inst.add_argument("--lan-ip", default="127.0.0.1")
    p_inst.add_argument("--tz", default="UTC")

    sub.add_parser("run")
    sub.add_parser("stop-containers")
    sub.add_parser("start")
    sub.add_parser("stop")
    sub.add_parser("restart")
    sub.add_parser("status")

    args = parser.parse_args()
    if args.cmd == "install":
        install(args)
    elif args.cmd == "run":
        run_supervisor()
    elif args.cmd == "stop-containers":
        stop_containers()
    elif args.cmd == "start":
        subprocess.run(["systemctl", "--user", "start", "stapp-media.service"], check=True)
    elif args.cmd == "stop":
        subprocess.run(["systemctl", "--user", "stop", "stapp-media.service"], check=True)
    elif args.cmd == "restart":
        subprocess.run(["systemctl", "--user", "restart", "stapp-media.service"], check=True)
    elif args.cmd == "status":
        status()


if __name__ == "__main__":
    main()
