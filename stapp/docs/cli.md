# ST command line

`st` and `stctl` expose the same commands. Run `st --help` or add `--help` to a
command. Assistant and planner commands print JSON, including full IDs and
versions, so scripts can use `jq`. Agents and monitor listings print tables by
default and accept `--json` for complete records.

Install the updated STapp daemon and CLI together using the normal
[host installation](../README.md#install-or-update-the-host). The Agents,
worktree and container commands also require the updated SM Manager Python
package/launcher; Agents requires the ST v2 gateway. These commands use its
configured loopback port and existing authentication. They do not read agent
state databases or change service configuration.

## Faceplate screens

`st faceplate` lists the screens registered with the shared Faceplate app and
marks the selected one with `*`. The names match the app's Views menu, including
imported photos, custom apps and saved dashboards. Use the exact name from the list.

```sh
st faceplate list
st faceplate current
st faceplate show clock
st faceplate show robot
st faceplate next
st faceplate previous
st faceplate show home
st faceplate list --json
```

`next` and `previous` cycle in alphabetical list order and wrap at either end.
All Faceplate commands accept `--json`. The selection is saved on the host. Open
faceplate clients update live, and a client opened later displays the saved screen.
`st show NAME` is the existing JSON-output shortcut. Use `st night` for screen power.

### ST's house

`st faceplate house` shows the shared camera and lighting settings. Use `watch`
to keep the camera in a room, or `follow` to travel with ST. Use a room ID from
the published property’s `/droid-world/state.json`. Built-in rooms include
`greenhouse`, `patio`, `kitchen`, `workroom`, `charging` and `reading`.

```sh
st faceplate house --json
st faceplate house watch greenhouse
st faceplate house lights night
st faceplate house follow
st faceplate house lights auto
```

Lighting accepts `auto`, `day` and `night`. The defaults are `follow` and `auto`.
The host saves the settings and sends changes to open faceplates. You can set
them while another screen is active, then open the house with `st faceplate show robot`.

### Objects in the droid’s home

`st droid objects` lists the published virtual objects. Use an object’s ID to
inspect its allowed states, placement IDs, usual room and version. A possession’s
`location` reports its sampled room and activity when available. `heldBy: "st"`
means ST is carrying it. The top-level `room` and `placement` give the place
where it is normally set down. Supply the IDs that the object reports.

```sh
st droid objects
st droid objects OBJECT_ID
st droid set OBJECT_ID --state STATE_ID
st droid set OBJECT_ID --place PLACEMENT_ID
st droid set OBJECT_ID --state STATE_ID --place PLACEMENT_ID --expected-version 3
```

A single command can change both state and placement. With `--expected-version`,
a concurrent change produces a conflict. Read the object again to see its current
values.

On the Steam Machine, try `st droid set greenhouse-window --state open` or
`st droid set watering-can --place patio`. S.T. picks up and returns the
can at its saved resting place. An empty can produces no water. Connected
previews receive changes automatically, and an offline faceplate can show its
last synchronized values. The host keeps these choices in the Git-ignored
property history. Publishing or undoing a design preserves compatible choices
for matching object IDs. Replays use the values recorded during the build.

The builder can also give S.T. daily object actions with `houseEvents` in
`property.json`. These run on the Steam Machine's local clock and catch up
after a shutdown. The window and can start with manual control.

### Changing the droid’s home

Use the owner CLI to request a change, check its progress, preview a draft, publish
the editable workspace, or return to the previous published revision.

```sh
st droid query "Put a telescope on your patio"
st droid status
st droid status JOB_UUID
st droid steer "Use a glass roof for the greenhouse"
st droid steer "Use a glass roof" --id JOB_UUID
st droid replay
st droid replay JOB_UUID
st droid preview
st droid preview JOB_UUID
st droid publish
st droid publish JOB_UUID
st droid undo
```

A query returns its job ID immediately. For a retryable submission, pass the
same `--id UUID` and prompt on each attempt. Preview and publish return a URL
and revision. These commands leave the selected faceplate screen alone.

Use `steer` while a build is queued or designing. `status` prefers an active
job and shows its initial proposal and accepted directions. S.T. proceeds
automatically. Directions received during rehearsal trigger another design
pass. Each proposed house must pass the browser’s room, walking-route and
interaction checks before construction appears on the faceplate.

`replay` returns a link to the latest recorded construction in the shared
house. You can pause, scrub, or select **Build** to jump to the first stage.
Each recording uses the house revisions from that build, even after an undo.

Voice requests can enqueue work, steer a design, check progress and request a
replay. S.T. sends the builder’s first proposal to the device that requested
the change. Voice job lookups and feedback use that device’s jobs. For remote owner commands, use `ssh HOST st droid status`
with an owner SSH session.

The host keeps the editable house in `droid-property/source/` in the primary S.T. checkout. All worktrees use that same property. Git ignores the whole directory. Back up `droid-property/` to retain the editable models, saved revisions and in-progress work when moving hosts.

The faceplate places every room at its map coordinates in one scene. Neighboring rooms share their wall and doorway. Put scenery visible from multiple rooms in the optional `models/landscape.ts`. Its `createLandscape()` returns a world-positioned Three.js group as `model`, plus `setNight` and `dispose`. To animate the landscape from particular rooms, return their IDs in `animateFrom` and implement `update()`.

Edit `source/property.json` for the map, doors, construction stages and activity stations. The TypeScript in `source/models/` defines S.T., his poses and the original rooms. Run `st droid preview` to validate the current source and get an independently browsable link. Run `st droid publish` to load it on the faceplate. Publishing saves the prior release. Undo restores both the live version and its editable source. The CLI reports a conflict if undo would discard unpublished edits. A job that encounters competing edits retains its generated files in `.history/drafts/<job-id>/source/`. The `st-droid-builder` skill describes the model and scene format.

The host installer uses the primary checkout, Bun, Chromium and the existing Codex login. Run `scripts/configure-droid` from `stapp` after restoring the private workspace on a new host. The worker defaults to `gpt-6-astra`. To select a different installed model, set `model` in `~/.config/stapp/droid.json`, then restart `st-droid-builder.service`. `BROWSER_EXECUTABLE` can select an installed Chromium binary at configuration time.

## Planner tasks

```sh
st tasks list
st tasks list --project PROJECT_ID --label home --search printer
st tasks list --done
st tasks list --all
st tasks add "Replace printer filter" --due 2026-12-01 --zone Europe/Paris \
  --priority 2 --label home --location "Workshop" --body "Check both filters"
st tasks add "Clean printer" --due 2026-12-01 --repeat weekly \
  --interval 2 --weekdays TU,FR --count 8 --project PROJECT_ID
st tasks add "Remove cover" --parent TASK_ID --project PROJECT_ID
st tasks get TASK_ID
st tasks edit TASK_ID --title "Replace both filters" --priority 1
st tasks edit TASK_ID --clear-due --clear-repeat --clear-labels
st tasks edit TASK_ID --clear-project --clear-parent
st tasks complete TASK_ID
st tasks history TASK_ID
st tasks reopen TASK_ID
st tasks delete TASK_ID
```

Lists include hidden projects, default to open tasks, and sort by due date.
Project and parent arguments are exact planner IDs. Priority 1 is highest; 0 is
unset. Repeated `--label` flags replace the label set. Omitted fields remain
unchanged. `--clear-*` flags explicitly remove optional values.

Recurrence supports daily, weekly, monthly and yearly intervals; `--count` or
`--until` can end a series. `--repeat-mode due` follows the scheduled dates and is
the default. The legacy backend also accepts `--repeat-mode completion`, which
counts the interval from completion. The shared DAVe backend rejects completion
mode. The backend validates dates, IANA zones, subtasks and recurrence combinations.

`complete` records one occurrence and advances the same task to its next due
date. After the last occurrence, the task stays completed. `reopen` preserves
its history. `st tasks history TASK_ID` returns the full task, including
`completion_count` and the most recent 256 completions in chronological order.
Each entry has the scheduled due date and the time it was completed. Older
standalone DAVe occurrence copies have no series ID and cannot be attributed
to a task. History already saved on the original S.T. task carries over.

## Calendar

```sh
st calendar list --from 2026-12-01 --to 2026-12-07
st calendar list --search dentist
st calendar add "Dentist" --starts 2026-12-02T10:00 --ends 2026-12-02T11:00 \
  --zone Europe/Paris --body "Bring the appointment letter"
st calendar add "Away" --starts 2026-12-05 --ends 2026-12-08 --zone Europe/Paris
st calendar get EVENT_ID
st calendar edit EVENT_ID --starts 2026-12-02T11:00 --ends 2026-12-02T12:00
st calendar edit EVENT_ID --title "Dentist checkup"
st calendar delete EVENT_ID
```

Use dates for all-day events and ISO date/times for timed events. All-day end
dates are exclusive: the example covers December 5–7. A new event requires an
explicit IANA zone. Listing bounds are inclusive local dates in each event's
saved zone; events spanning the requested dates are included. Listings use the
planner's available occurrence window. Recurring calendar creation is not exposed.

## Notes and task projects

```sh
st notes list --search printer [--notebook NAME] [--tag TAG] [--pinned] [--trashed] [--sort updated_desc|created_desc|title_asc] [--limit N]
st notes add "Printer setup" --notebook Workshop --tag 3d --body "Use the PETG profile" [--pin]
st notes add "Meeting notes" --body-file ./meeting.txt
printf 'First line\nSecond line\n' | st notes add "Checklist" --body-file -
st notes get NOTE_ID
st notes edit NOTE_ID --title "Printer settings" [--notebook NAME] [--tag TAG | --clear-tags] [--pin | --unpin] [--restore]
st notes edit NOTE_ID --body-file ./updated.txt
st notes delete NOTE_ID [--permanent]
st notes notebooks list
st notes notebooks add "Workshop" [--stack Home]
st notes notebooks rename NOTEBOOK_ID "Lab"
st notes notebooks delete NOTEBOOK_ID [--move-to TARGET_NOTEBOOK_ID]
st notes tags list
st notes attachments add NOTE_ID ./diagram.png [--mime image/png]
st notes attachments delete ATTACHMENT_ID
st notes trash empty
st notes import-enex ./enex [--notebook NAME]

st planner projects list
st planner projects add "House" --color '#4f9f80' --visible true
st planner projects get PROJECT_ID
st planner projects edit PROJECT_ID --title "Household"
st planner projects edit PROJECT_ID --visible false
st planner projects delete PROJECT_ID
```

These are the local STapp notes shown on the faceplate, with integer IDs. Notes
remain available when the planner service is offline. Titles and bodies are
searched without case sensitivity; an empty `--body ''` clears the body.
`--body-file` works for task, event and task-project descriptions too.

Task projects are separate from the coding workspaces listed by `st projects`.
Visibility changes apply to all faceplates. Renaming preserves color and
visibility. The backend refuses to delete projects that still contain tasks or,
with DAVe, other archived content.

`st planner tasks ...`, `st planner calendar ...`, and `st planner notes ...`
are equivalent to the top-level commands. `st planner list` returns the combined
task, event and local-note listing.

## Devices

```sh
st devices list [--search nas] [--category Network] [--status owned]
st devices get DEVICE_ID
st devices add "Synology DS925neo+" --brand Synology --model DS925neo+ --category Network \
  --shop Alza --bought 2026-11-19 --price 12990 --currency CZK --warranty-until 2028-11-19 \
  --product-url https://www.synology.com/... [--body-file ./setup.txt]
st devices edit DEVICE_ID --location "Living room" [--serial SN] [--clear serial_number] [--version N]
st devices delete DEVICE_ID
st devices log DEVICE_ID "Descaled; the error E3 cleared after a restart"
st devices save @device.json      # save_device fields as JSON; include id to edit
st devices docs add DEVICE_ID PAPERLESS_ID --kind manual --title "User guide" --language en \
  [--source-url https://vendor.example/guide.pdf]
st devices docs remove DEVICE_ID PAPERLESS_ID
st devices thumbnail DEVICE_ID ./product.webp   # PNG, JPEG or WebP, at most 2 MiB
st devices thumbnail DEVICE_ID --clear
```

Each device has structured fields (status: planned, ordered, owned, rented,
returned, sold or retired; dates as YYYY-MM-DD) and one note in the **Devices**
notebook with the `devices` tag. The note starts with a **Device details** block
rendered from the fields and linked Paperless documents; S.T. replaces that
block on every device change. Text below its line is yours: setup notes, fixes
and answered questions; `log` appends a dated entry there. Deleting a device
moves its note to the trash.

A thumbnail is a small product image stored as an attachment of the device's
note and served from `/notes/api/attachments/ID`. Setting a new one deletes the
old one. The file type is checked from its bytes. Resize it to about 512 px
first, for example `ffmpeg -i in.jpg -vf "scale='min(512,iw)':-2" out.webp`.
Reading a file by path requires the local owner; the Devices page uploads with
`PUT /api/devices/ID/thumbnail` and resizes in the browser.

Documents stay in Paperless. `docs add` links an existing Paperless document by
its ID; it does not upload. Links use `STAPP_PAPERLESS_URL`, or the `url` in
`~/.config/stapp/paperless-deployment.json`. The SM Manager **Devices** page
shows the same data. Agents add devices and manuals with the `st-devices` skill
in `.agents/skills/`.

## Edits and retrying a lost reply

Edits, completions and deletions read the current record and send its version.
Concurrent edits fail instead of overwriting the other writer. Scripts that
already read a record can pin their edit with `--version VERSION`; the CLI still
checks the record kind and sends the supplied version unchanged. Notes use
integer versions; planner records use opaque version strings.

Each CLI write carries a unique operation key. If a reply is lost, the error
prints the exact JSON request, including its original key, arguments and version.
Save **that JSON object** to a private file and replay it through the same
connection and device:

```sh
st rpc @/private/path/retry.json
# Or supply the exact JSON on stdin:
st rpc @-
```

Do not rerun `tasks complete TASK_ID` after an uncertain result: that command
reads the next version and could complete another occurrence. The planner's
receipt rules determine whether a retry returns a saved result or requires
reconciliation. Notes also keep durable receipts, including across daemon
restarts. Writes are never automatically retried.

Planner commands require the configured planner service; they fail explicitly
if it is not configured instead of creating legacy SQLite tasks. Planner and
note commands require local owner access. Paired assistant bridges retain their
assigned identity and cannot issue unbound planner writes. From another machine,
use an ordinary owner SSH session, for example `ssh HOST st tasks list`.

## Agents

```sh
st agents                         # Agent panes on the local machine
st agents list --status working
st agents list --all --search st  # Include shell panes
st agents list --workspace WORKSPACE_ID --json
st agents machines
st agents --machine MACHINE_ID list
st agents kinds
st agents workspaces
st agents show PANE_ID
st agents read PANE_ID --lines 100
st agents read PANE_ID --source visible
st agents conversation PANE_ID --json
st agents conversation PANE_ID --before CURSOR --json
st agents conversation CONVERSATION_ID --json
st agents conversation 'https://your-st-host/agents?saved=CONVERSATION_ID' --json
st agents plan PANE_ID
st agents tasks PANE_ID
st agents prompt PANE_ID
st agents answer PANE_ID PROMPT_ID --option 0
st agents answer PANE_ID PROMPT_ID --text "Use the existing branch"
st agents rename PANE_ID "ST CLI implementation"
st agents start --cwd /absolute/project/path --agent codex --label "CLI work"
st agents input PANE_ID "Review the CLI changes"
st agents keys PANE_ID Enter
```

Use exact pane, workspace and machine IDs from the listings. `--machine` and
`--json` can appear before or after the Agents subcommand. `machines` always
lists the gateway's machine roster. Other commands default to `local`.

The Agents sidebar menu can copy a stable conversation link or ID. Pass either
to `st agents conversation` to read its saved history, including done or archived
conversations without a running terminal. Links resolve through the configured
local ST gateway; the CLI never fetches the supplied URL. This requires the
conversation to belong to that gateway. `--before` also pages saved history.

`start` creates a workspace and starts an agent in it. It accepts repeated
`--arg` values (use `--arg=--flag` for an argument starting with `-`) and an
optional agent `--name`. It returns the workspace and pane IDs, including when
the workspace was created but the agent failed to launch. Inspect that workspace
before repeating a failed start.

`input` types a single line without adding Enter; use `-` to read it from stdin.
It rejects embedded terminal control characters. `keys` is a separate explicit
action and accepts the terminal backend's key names, such as `Enter` and
`ctrl+c`. Answer interactive questions with `prompt` and `answer`: answers are
bound to the current prompt ID and option indexes start at zero. Terminal reads
do not attach, resize or focus a pane. Plain terminal output strips control
sequences; JSON preserves the server's data as escaped strings.

Agents commands run on the host through SM Manager, not through a paired
`--ssh` assistant bridge. Use `ssh HOST st agents ...` for remote owner access.
`st monitor --config /private/config.json agents ...` selects another local
console configuration for development.

## Mobile mode

```sh
st mobile-mode             # Defaults to status
st mobile-mode status --json
st mobile-mode on
st mobile-mode off
```

These commands read and set the same Steam Machine setting as the Agents footer
and Android widget. Turning it on enables agent alerts for enrolled phones.
Status includes phone registration. Add `--json` to any action to read
`enabled`, `revision` and `phoneRegistered`. Repeating `on` or `off` when the
setting already matches keeps the same revision. From another machine, use
`ssh HOST st mobile-mode status` with an owner account.

## Assistant requests and resources

```sh
st requests --limit 30
st requests --project stapp --status waiting
st pending
st answer REQUEST_ID "Saturday"
st status REQUEST_ID
st inbox --after SEQUENCE
st projects
st ask --project stapp "Review the current changes"
st ask --parent REQUEST_ID "Explain the result"

st worktrees --running
st worktrees --project st --search feature --json
st containers --project st
st containers --json
st cleanup-plan WORKTREE_ID
st status
st night status
```

Requests, pending questions and inbox events stay scoped to `--device` (owner by
default). Request lists are newest first, capped at 200 per call, and include IDs,
prompts, status, coding workspace and thread IDs. Existing `ask --id UUID` retries
and device delivery behavior remain supported.

Resource listings use the latest monitor snapshot, keep ownership information,
and warn when the sample is stale. Container output includes unassigned
containers unless filtered by project. These listings and `cleanup-plan` do not
stop services, remove worktrees, or delete containers.

## Development checks

From `stapp`, build the kiosk and release binaries as documented in the README,
then run `python3 tests/cli.py`, `python3 tests/integration.py`, and the planner
venv's `python tests/planner.py`. CLI tests use isolated sockets and temporary
STapp/Radicale instances. From `sm-manager`, run
`python3 -m unittest discover -s tests -v`; Agents CLI tests use an isolated HTTP
fixture, with no live terminal input or service control.
