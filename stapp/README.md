# S.T. home assistant

Say “Hey ST” or “Okay ST” at the Windows desk or in the living room. Native Rust clients detect the wake phrase, transcribe locally and submit an idempotent request. Cloudflare Clef Flash selects initial context; Luna performs the task through ST tools. Each request has its own conversation, with compact spoken results on its originating device. Windows shows a small recording popup without taking focus.

The faceplate and Windows shortcuts use the shared [Seam identity](../brand/README.md).
The faceplate switches between dark and light marks with its theme; its logo
and browser icons are included in the offline shell. Windows packages include
the icon used by the native client's Start menu controls. The legacy Python
client also uses Seam for its tray icon.

![Device and service diagram](docs/device-map.svg)

See the [native setup and operations guide](docs/assistant-native.md),
[implementation status](IMPLEMENTATION.md), and [validation report](docs/assistant-validation.md).
The historical [decision-model comparison](experiments/laya/COMPARISON.md) explains
why Clef Flash replaced the local models.

## Try it on the Steam Machine

Open the private faceplate URL printed by the installer. Choose **Views → 3D clock** for a full-screen clock showing hours and minutes inside the open-front enclosure. Tap anywhere on the clock to reveal the toolbar, then choose **Home** to restore the dashboard. Tap the landscape swatch in the lower right to choose Alpenglow, Canopy, Dune, or Blue Hour. STapp remembers the theme and updates connected faceplates, including the clock’s illuminated segments. While offline, the panel can preview any installed theme and returns to the shared selection when it reconnects. The browser controls the actual selected view. SM Manager’s **Faceplate** tab is a read-only view of frames sent by the physical panel host. It shows a waiting message until that host publishes its first frame.

Say “Hey S.T., show gallery”, select **Views → Gallery**, or run `st faceplate show gallery` to display the photos in your Immich **Faceplate** album. Gallery fits each photo to the screen and fades to a different random photo after 30 seconds. Tap anywhere for the toolbar. Add or remove photos in Immich to change the slideshow.

Select **Views → Robot** or run `st faceplate show robot` to watch S.T. at home. He reads in the furnished reading room, gardens in the greenhouse, drinks oil in the kitchen, works at his desk, relaxes on the beach patio and returns to his charging dock. He walks or runs through the seven pocket doorways. The house clock determines his route and activities, so returning after a break catches up with him.

Tap **Live** in Robot to see [Around the house](docs/household.md). S.T. visits the kitchen when the washer runs, works alongside active agents, and mirrors the floor lamp, purifier, printer and media activity. Each screen can independently turn off these visits or the household alerts. Only configured sources with fresh readings appear.

Tap the room name on the lower left for the **House map**. It shows the published property from above and marks his current position. Tap a room to keep the camera there or choose **Follow S.T.** to travel with him. **Day**, **Night** and **Auto** control the house lights. Auto turns the fixtures off from 21:00 through 06:59 in the display's local time. These settings are shared with the [ST CLI](docs/cli.md#sts-house). Append `?house=map` to the private faceplate URL for an independent interactive preview on another device.

Ask “Hey S.T., build yourself a shed” or run `st droid query "build yourself a shed"` to give him a property project. Agents and human editors share the Git-ignored `droid-property/source/` in the primary checkout. The builder works on a private draft, checks it in a browser, then publishes it to the faceplate. See the [property commands](docs/cli.md#changing-the-droids-home) for status, previews, publication and undo.

On Home, the calendar groups events by date and shows times in the event’s saved time zone. Tap a task’s checkbox to complete or reopen it, or tap its title to rename it. Notes are available in the S.T. console. Saved changes appear on other connected faceplates. The faceplate can show the last cached dashboard offline.

Choose **Projects** to create or rename task projects, choose a color and toggle
**Show on screen**. Hidden projects' tasks disappear from the dashboard on every
connected screen; tasks without a project stay visible. Tap a task's title to
assign its project. Each assigned task shows its project's name and color.
Empty projects can be deleted from their editor. These task projects are separate
from the coding workspaces registered with `st`.

Calendar events and tasks use **Radicale**, with the shared DAVe backend available
to both the ST console and faceplate. In shared mode, faceplate/MCP edits use the
same DAVe API and scheduled recurrence rules as the web planner. DAVe task-list
collections appear as faceplate projects. The legacy ST rules backend remains
available for installations that have not switched. [Planner setup and limits](docs/planner.md)
cover the shared backend, migration, backups and rollback.

```sh
~/.local/bin/st projects
~/.local/bin/st ask --project stapp "Summarize this repository in one sentence."
~/.local/bin/st status REQUEST_ID
~/.local/bin/st ask --parent REQUEST_ID "What runs on Windows?"
~/.local/bin/st ask "Save a task to buy oatmeal."
~/.local/bin/st answer REQUEST_ID "Saturday"
```

The owner shell has a separate inbox. Add `--device pc`, `--device room` or `--device tv` when testing those deliveries locally. A remote key always has the device identity assigned during pairing. Use `ask --id UUID` to retry a submission with the same text. A disconnected client reads outstanding results on reconnect. If a worker disappears during a job, the daemon marks it interrupted after its lease expires. Check the effects of an interrupted task before starting another one.

`st` is the shared command for Agents, the planner, assistant, photos and system console.
See the [CLI guide](docs/cli.md) for tasks, calendar events, notes, task projects,
agent sessions and terminal output, request history, and resource listings.

```sh
st agents list
st agents plan PANE_ID
st tasks list
st tasks add "Replace printer filter" --due 2026-12-01
st calendar list --from 2026-12-01 --to 2026-12-07
st notes add "Printer setup" --body-file ./setup.txt
st planner projects list
st requests --status waiting
st worktrees --running
```

With SM Manager installed, `st status` reads system status, `st night
on|off|toggle|status` controls the faceplate, and `st cleanup-plan WORKTREE_ID`
prints a read-only cleanup inventory. `st status REQUEST_ID` continues to
read an assistant request. `st monitor ...` forwards other monitor commands
to its installed `sm` backend. `stctl` remains a compatibility executable for
existing devices/scripts. Both executables are included in Windows packages.
Run system-monitor commands on the host or through a normal owner SSH session;
paired `--ssh` assistant bridges do not execute host monitor commands.

## Install or update the host

Prerequisites are Git, Linux x86-64, Python 3.11+, Node 22.12+ and Bun 1.4.4, a signed-in Codex CLI, Tailscale configured for private Serve, and a systemd user manager. Use Cargo with the ALSA development headers, or Docker with `scripts/cargo` on SteamOS. The deployed services run natively. Keep the host awake when it should receive commands.

```sh
git clone git@github.com:the-medo/st.git
cd st/stapp
(cd apps/kiosk && bun install --frozen-lockfile && bun run build)
scripts/cargo build --release --locked
python3 tests/integration.py
scripts/install-host
systemctl --user status stapp stapp-worker
loginctl show-user "$USER" -p Linger
```

On a new host, enable user lingering for boot-time operation. Run the build and installer again after updating. The installer reserves port 18641 for this service and prints the tailnet HTTPS address. The browser API binds to loopback. The private proxy supplies the signed-in Tailscale identity. The control socket is accessible to the installing account. Keep the host’s local accounts trusted. Back up `~/.local/share/stapp/` including the database, assets and assistant workspace, and keep `~/.config/stapp/` private. Stop both services for a filesystem copy of SQLite or use SQLite’s backup operation. Codex keeps its own thread history under its configured home.

### Projects

```sh
st register my-existing-project /absolute/path/to/checkout
st create-project garden
st ask --project garden "Create a README documenting the idea for a garden planner."
```

New Steam Machine projects are folders under `~/dev`. Creating one does not publish it to GitHub. Conversations use the registered folder as their working directory and retain the Codex thread ID. Desktop project registration uses the Codex desktop app’s folder picker. A prompt sent to the assistant can also request a new project or dispatch work to an existing one.

For a Windows-owned checkout, register its name on the Steam Machine with `st register NAME PATH --host pc`. Run the worker in the checkout’s native environment or WSL with its own signed-in Codex CLI. Set `STAPP_DEVICE=pc`, `STAPP_SSH=stapp-pc` and `STAPP_PC_PROJECT_MAP` to the path to a JSON file such as `{"garden":"C:/dev/garden"}` or `{"garden":"/home/me/dev/garden"}`. Run `python runtime/worker.py` there. Use a key/alias available inside that environment. When the worker is offline its new jobs stay queued.

## Pair the Windows microphone

Download the **stapp-windows-x64** artifact from the Windows client workflow and extract it. No Python installation is required. Enable microphone access for desktop apps and install the Windows OpenSSH client. In PowerShell generate a dedicated unattended key.

```powershell
ssh-keygen -t ed25519 -f "$HOME/.ssh/stapp-pc"
```

Copy only `stapp-pc.pub` to the Steam Machine. As the STapp owner, run `deploy/steamos/pair-device pc /path/to/stapp-pc.pub`. Add an entry to the PC’s `~/.ssh/config`, using the machine’s home LAN address. The system OpenSSH daemon enforces the forced command. On hosts with Tailscale SSH enabled, the tailnet address on port 22 reaches a different SSH service. Verify the system SSH host key on first connect.

```sshconfig
Host stapp-pc
  HostName 192.0.2.10
  User assistant-owner
  IdentityFile ~/.ssh/stapp-pc
  IdentitiesOnly yes
```

```powershell
'{"op":"projects"}' | ssh -T stapp-pc st bridge
.\install.ps1 -SshAlias stapp-pc
```

Optional `-Microphone` and `-Speaker` arguments select exact CPAL device names.
The per-user **STapp Voice** scheduled task starts at interactive logon; Start
menu shortcuts provide mute, unmute, stop and quit. Both clients use the same
pinned keyword, VAD, multilingual Whisper and Piper models. A single pending
question accepts the next spoken answer. Use `st answer REQUEST_ID "..."` when
several questions are pending. See the native guide for follow-ups and diagnostics.

## Connect the room microphone and speaker

Use the **room** account that owns the physical PipeWire session. Extract **stapp-room-linux-x64.tar.gz** there, generate a separate Ed25519 key in that account, and pair its public key as `room` using the same owner-side command. Configure the SSH alias `stapp-room` to reach OpenSSH on `127.0.0.1` as the STapp owner. Check that the projects probe above returns a result. Use exact CPAL input and output names; `pipewire` follows the physical defaults configured in PipeWire. The package is built by `scripts/package-room` and published as a Linux workflow artifact.

```sh
./st-voice --list
wpctl status -n
python3 ./install-room --ssh stapp-room --mic 'MICROPHONE NAME' --speaker 'OUTPUT DEVICE'
systemctl --user status stapp-room
```

The installer downloads local speech models and the English Piper voice. The room client explicitly selects its playback sink. Test the room microphone from the seat, then speak the same command from the PC while Steam plays through HDMI. If both microphones can hear the same utterance, add `STAPP_OVERLAP=1` to the host’s integrations environment file and restart STapp. This gives PC wake claims a short priority window. Leave it off for independent rooms unless testing shows overlap.

## Pair the living-room TV

The TV's S.T. app generates its own Ed25519 key. Copy only its public key to the Steam Machine and, as the STapp owner, run `deploy/steamos/pair-device tv /path/to/key.pub`. The TV reaches OpenSSH on the machine's home LAN address with that key. Its forced-command bridge fixes the `tv` identity, keeps its requests and inbox separate from the PC and room, and streams the TV's own microphone to the shared Fluid worker like the room client. The TV skips the wake phrase because holding Home starts each recording (Google's remote service keeps the remote's Assistant button and its microphone to itself). S.T. answers the TV in English whatever language the transcript comes out in, because far-field transcripts sometimes arrive in another language or script.

The TV's key may also open one SSH tunnel, to the Audiobookshelf proxy on the host's loopback port 13378, and nowhere else. The TV's audiobook player uses it, so Audiobookshelf stays off the home network. A TV paired before this was added gets the tunnel by running `pair-device tv` again with the same key; the script upgrades that key's line in place.

The TV also switches the floor lamp's three bulbs through the bridge's `lamp` request, which only the TV and the owner's own `stctl` may use. `{"op":"lamp"}` returns the bulbs top to bottom as `{"bulbs":[{"id","name","on","available"}]}`. Adding `"on": true|false` switches every bulb, or the one named by `"bulb"`, and waits briefly for the bulbs to confirm. A `"problem"` string explains a bulb that is unavailable or didn't confirm. `runtime/lamp.py` goes through the device dashboard on this host, the same API as the phone's lamp widget. Point it at the production gateway's loopback address in the integrations environment file (`~/.config/stapp/integrations.env`), then restart STapp:

```sh
STAPP_DEVICE_DASHBOARD_URL=http://127.0.0.1:8790/api/device-dashboard
```

## Connect the front screen

For continuous operation across TV input changes, games and SteamOS mode switches, connect SCR-SM1’s HDMI and touch USB to an **independently powered display host**. Leave the Steam Machine’s HDMI connected to the TV. A Raspberry Pi or similar Linux computer with a Wayland desktop, Chromium and `grim` can run the faceplate. Configure graphical autologin, disable screen blanking/suspend in that desktop, and join the same tailnet. The AXAGON adapter also permits a direct-attached KDE Desktop Mode trial. Continuous direct-attached output in native Gaming Mode requires a physical test.

Extract **stapp-faceplate.tar.gz** on the display host. Transfer `~/.config/stapp/panel.key` privately from the Steam Machine, identify the dedicated Wayland output, and run the installer.

```sh
./install https://YOUR-STAPP-TAILNET-HOST:18641 HDMI-A-1 /private/path/panel.key
python3 ~/.local/lib/stapp-panel/session.py
```

The next graphical login starts the shell automatically. Chromium displays the locally installed shell on loopback. A local relay authenticates to STapp. The home dashboard retains the last state during a backend outage. Photos and custom HTML require the backend to serve their assets. The capture process sends frames of the selected output every two seconds. SM Manager reads the most recent frame and timestamp. Select only the faceplate output.

Say **“Hey ST, good night”** or enable **Devices → Faceplate → Night mode** in SM Manager to put the paired display to sleep. The shared kiosk unloads its active view, including the droid renderer, and the dedicated panel capture publisher pauses. The room microphone stays available. **“Hey ST, good morning”** or turning the switch off wakes the screen and reloads the current shared view with its saved settings. The sleep request survives a reboot. Map previews and construction replays opened separately remain available.

The coordinator and SM Manager normally run under the same account. For a nondefault monitor configuration file, set `STAPP_MONITOR_CONFIG` in the host environment to the same file passed to SM Manager. The coordinator reads the paired display’s saved preference and sends changes on the authenticated `/api/faceplate-power` event stream. On a separately installed panel, update the shell, relay and capture publisher together with the panel installer.

```sh
st import-photo holiday /path/to/holiday.jpg
st import-app orbit /path/to/self-contained.html
st faceplate list
st faceplate show holiday
st faceplate current
st faceplate next
st faceplate show home
```

Generated dashboards can contain tasks, events and a clock. Generated apps can use inline CSS, JavaScript, Canvas or WebGL inside a sandboxed iframe. Keep assets self-contained. Codex can publish an app or save a dashboard through the local tools and show it on request.

### Steam Machine LED modes

The optional service follows the shared faceplate selection with either a directly connected screen or a separate faceplate host. The Valve strip has 20 selectable patterns. The room client's wake and reply-listening windows draw two blue lights from the ends to the center and back. Transcription shows violet steps. Speech playback shows a rhythmic cyan band. The robot faceplate scene has a breathing amber pilot light. Voice cues take priority over a selected mode or demo and release the strip when the cue ends. Other faceplate scenes restore the original Steam effect and individual pixel settings in automatic mode.

On the Steam Machine, run these commands from `stapp` as the SteamOS account that owns the Valve LEDs. Set `STAPP_ORIGIN` to the private faceplate URL printed by the host installer.

```sh
install -Dm755 deploy/steamos/faceplate_leds.py ~/.local/lib/stapp/faceplate_leds.py
install -Dm644 deploy/steamos/led_modes.py ~/.local/lib/stapp/led_modes.py
install -Dm644 deploy/steamos/stapp-faceplate-leds.service ~/.config/systemd/user/stapp-faceplate-leds.service
mkdir -p ~/.local/bin
ln -sfn ~/.local/lib/stapp/faceplate_leds.py ~/.local/bin/st-leds
mkdir -p ~/.config/stapp
printf 'STAPP_ORIGIN=%s\n' "${STAPP_ORIGIN:?Set the private HTTPS faceplate URL}" > ~/.config/stapp/faceplate-leds.env
systemctl --user daemon-reload
systemctl --user enable stapp-faceplate-leds.service
systemctl --user restart stapp-faceplate-leds.service
```

Run `st-leds list` for every mode and its description. A demo plays each mode once and returns to the previous selection. A manual selection lasts until `auto` or a service restart. Stopping the service restores the Steam settings. The matching native room client and LED service must run under the same SteamOS account for automatic voice cues.

```sh
st-leds demo --seconds 4
st-leds set aurora
st-leds status
st-leds auto
```

### Chocolate Doom on a directly connected faceplate

In **Desktop Mode**, run the installer as the account that owns the graphical
session. Supply the faceplate's connector and desktop dimensions, for example:

```sh
python3 deploy/doom/install --output HDMI-A-1 --width 800 --height 480
```

This installs the Chocolate Doom Flatpak for that user, uses its bundled Doom
1.9 shareware episode, and adds **DOOM Faceplate** to the application menu.
It records the connected screen's identity, selects the matching SDL display
at each launch and refuses missing or ambiguous matches. It preserves the
screen mode and the original 4:3 picture. Native Gaming Mode is not supported
by this dedicated-display launcher. Nothing is added to autostart.

Turn on the controller before launching. Left stick moves/strafes, right stick
turns, RT fires, A uses doors/switches, LT runs, bumpers cycle weapons, Y toggles
the map and Start opens the menu. In Chocolate Doom's menus, **RT selects or
confirms, A goes back or cancels**, and the D-pad/sticks navigate. Use
**Start → Quit Game → RT** to return to the previous desktop/dashboard.
The application menu's secondary action opens the controller/sound settings.
For a Steam Controller, pass `--add-to-steam` to the installer and launch its
Steam library shortcut in Desktop Mode with a **Gamepad** Steam Input layout.
This keeps Steam's desktop mouse/keyboard layout out of gameplay.
On SteamOS, use `--native` when the Flatpak runtime cannot detect a newer
controller. This stages the same packaged engine, shareware and SDL2 mixer/net
libraries in the private installation, while using SteamOS's current SDL
controller/display driver. Rerun the installer with `--native` to refresh that
copy after a Chocolate Doom update.

The private installation, settings and saves are under
`~/.local/share/stapp-doom/`. Existing controls and volume settings survive
launcher updates. Diagnose screen/controller detection with
`python3 ~/.local/share/stapp-doom/faceplate-doom.py --check` from that desktop
account. Launcher checks use `python3 tests/doom_launcher.py -v` and require
neither a physical display nor a gamepad.

## Devices

S.T. keeps a knowledgebase of owned devices: details and warranty in its
database, manuals and invoices in Paperless, and one note per device in the
**Devices** notebook. Use the SM Manager **Devices** page, the
[`st devices` commands](docs/cli.md#devices), or ask the assistant
(“when does the NAS warranty end?”). Agents add devices from product links and
answer questions from the manuals with the `st-devices` skill in
`.agents/skills/`.

## Optional integrations

### Immich photos

Immich can run on the Steam Machine with photos on a NAS and PostgreSQL on
local storage. S.T. can check its status, list albums, search your connected
library, and show a chosen photo on the faceplate. The API key stays on the
host and only has read permissions. See the [installation and PC/phone
tutorial](docs/immich.md) for private Tailscale access, separate accounts,
backups and service management.

```sh
st photos status
st photos albums
st photos recent --limit 10
st photos search "beach" --semantic
st photos show ASSET_UUID
st show home
```

The assistant also supports these actions: “Find my beach photos” and
“Show that photo on the living-room screen.” Searching does not change the
screen; displaying a photo is a separate request.

### Routing and shopping

The host durably accepts the request, calls Clef Flash with a two-second deadline,
and issues one generic acknowledgement before the agent turn. Configure the
separate account token using [routing maintenance](docs/assistant-routing.md).
The router reloads replacement credentials and falls back to general capability
discovery on outages, quota errors or invalid credentials. The full transcript
always reaches the agent; tokens and manuals are not sent to the classifier.

For Rohlík, run the following as the Codex worker’s account, complete browser sign-in, set `STAPP_ROHLIK=1` in that same file, and restart the worker. The shopping skill asks about ambiguous products and checks the cart after an uncertain write. Start with a product lookup. [Rohlík MCP](https://www.rohlik.cz/en-CZ/mcp-docs)

```sh
codex -c 'mcp_servers.rohlik.url="https://mcp.rohlik.cz/mcp"' mcp login rohlik
systemctl --user restart stapp-worker
```

## Repository layout

| Directory | Contents |
| --- | --- |
| `apps/stappd`, `crates/st-core` | Rust daemon, SQLite migration, device protocol and private display API |
| `apps/stctl`, `apps/st-voice` | Command-line client, fixed-role SSH bridge and CPAL microphone client |
| `runtime`, `assistant` | Codex worker, MCP tools, sherpa/Piper integration, assistant instructions and skills |
| `apps/kiosk` | React 19/TypeScript touchscreen app and Three.js clock |
| `deploy`, `scripts` | Host installer, paired-device provisioning, Windows startup and independent panel capture |
| `tests`, `.github/workflows` | Isolated protocol tests, Linux checks and Windows packaging |

The implementation milestones and device acceptance checks are in [IMPLEMENTATION.md](IMPLEMENTATION.md). The related monitor is [SM Manager](../sm-manager/README.md).
