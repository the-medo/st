# Private Media Stack Deployment

Minimal 8-container automated media stack:
- **Gluetun**: WireGuard VPN tunnel + firewall kill switch + NAT-PMP port forwarding
- **qBittorrent**: Torrent client routed exclusively through Gluetun (`network_mode: service:gluetun`)
- **Prowlarr**: Indexer manager synced to Sonarr, Radarr, and Chaptarr
- **Sonarr**: TV shows / documentary series
- **Radarr**: Movies / standalone documentaries
- **Chaptarr**: Ebooks and audiobooks (single-instance Readarr successor)
- **Jellyfin**: Media server (VAAPI hardware transcoding via `/dev/dri/renderD128`)
- **Seerr**: Request UI for movies and TV shows

## Storage layout & isolation

Media files live under a dedicated subdirectory on the mounted NAS share (e.g. `<NAS>/library/{downloads,movies,tv}`).
- **qBittorrent** only mounts `downloads/` (no access to other NAS folders).
- **Sonarr & Radarr** mount the single `library/` root at `/data` so hardlinks and atomic moves work across `downloads/`, `movies/`, and `tv/` without duplicating disk space, while remaining isolated from other NAS shares.
- **Jellyfin** mounts `movies/` and `tv/` read-only.
- **Chaptarr** mounts only `library/downloads`, `audiobooks/`, and `ebooks/` (matching Audiobookshelf's existing NAS folders).
- App configs, SQLite databases, and Jellyfin cache stay on the local SSD under `~/.local/share/stapp-media/`.

`systemd --user` supervises `stapp-media.service` and verifies the NAS mount before every start so containers never fall back to local disk.

## Install

```sh
python3 deploy/media/manage.py install \
  --mount /path/to/nas-media-share \
  --wg-conf ~/.config/stapp/proton-wg.conf \
  --jellyfin-url https://watch.example.com \
  --lan-ip 192.168.0.x
```

## Manage

```sh
python3 ~/.local/share/stapp-media/manage.py status
python3 ~/.local/share/stapp-media/manage.py start
python3 ~/.local/share/stapp-media/manage.py stop
python3 ~/.local/share/stapp-media/manage.py restart
systemctl --user status stapp-media
journalctl --user -u stapp-media -n 60
```
