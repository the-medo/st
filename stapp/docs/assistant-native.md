# Native S.T. assistant

The coordinator uses Cloudflare Clef Flash for advisory routing and Codex's
subscription-authenticated app-server for `gpt-6-luna` with low reasoning. No
OpenAI API key is needed for this agent path. Cloudflare inference uses the
separate account token described in [routing maintenance](assistant-routing.md).
Wake detection and speech output run in the native client. Linux room transcription
uses the Steam Machine’s local Fluid service shared with Agents dictation.

## Installed pieces and behavior

- `stappd`: durable jobs, origin-device inboxes, clarification, cancellation and
  idempotent tool receipts. Migration 004 is main's note operations; 005 adds
  structured assistant events. Existing requests and notes survive migration.
- `worker.py`: Clef/context/discovery, up to two active agent turns, independent
  conversations, same-thread follow-ups, compact speech. App-server processes are
  reused and retired after five minutes with no active jobs.
- `st-voice`: CPAL capture, sherpa keyword spotting, Silero endpoint detection,
  native Piper output using eSpeak NG phonemes, local controls and durable outbox.
- Windows uses the same Rust core and a small topmost popup with `NOACTIVATE`.
  Linux uses a user service and a local status file. There is no Python runtime
  in either native client. Python remains the host coordinator and Linux installer.

The twelve routes and actual interfaces are in
[the catalog](../assistant/routing/catalog.json). Planner, notes, photos, panel
views and registered project delegation use existing ST tools. System status,
database connection status and air readings have read-only monitor adapters.
Rohlik requires the existing `STAPP_ROHLIK=1` authenticated integration.
Printer execution and Paperless search are not implemented by a category label.
`other` can answer questions, use web search and discover any available capability.

Routing receives the complete transcript plus category criteria. The agent gets
the original transcript as its user message; trusted manuals and routing metadata
are separate developer context. Its action tools are bound to the originating
job/claim/device. A routing error never grants extra action permissions.
The final structured result is retained in the conversation; the device receives
full `display_text` and short `speech_text`. The latter is limited to 45 words.

## Speech use

Say **Hey S.T.** or **Okay S.T.**, pronouncing the letters “ess tee”, then your
request. The Linux room listener also accepts **Hey SD** (“ess dee”) and **Hasty**.
The keyword detector and transcript confirmation both recognize these aliases;
the wake phrase is removed before the request is submitted. The Linux room
microphone works in three stages.

1. WebRTC checks 20 ms frames for speech. A rolling two seconds of audio stay in RAM.
2. During speech, the English sherpa-onnx GigaSpeech Zipformer 3.3M INT8 spotter
   checks for the wake phrases. It replays the onset and waits through brief pauses.
   TV dialogue can keep this stage running. A single microphone can also hear the
   actual wake phrase coming from the TV.
3. On an accepted wake claim, the room client streams the utterance, including
   the buffered opening, through its paired bridge to Fluid Speech Pro. Fluid
   must hear the wake phrase at the start before the client submits a command.
   A manual recording skips the wake check. The shared worker exits after five
   minutes of inactivity across the room microphone and Agents dictation.

In a real-time test on the 12-thread Steam Machine, the native listener used
about 77 MiB RSS, 0.6–0.7% of one logical CPU in silence, and roughly 3% of one
logical CPU during synthetic TV dialogue. These are listener-process measurements
with a virtual microphone. In a separate mix, equally loud overlapping voices
masked the wake phrase. Physical microphone placement remains untested.

Silence ends capture. A cue marks the start and end. The room limit is 120
seconds. `STAPP_MAX_RECORDING_SECONDS` allows 15–120 seconds for the room and
15–300 seconds for Whisper endpoints. Silero uses 700 ms of silence plus a 500 ms
hangover. Increase `STAPP_ENDPOINT_SILENCE_MS` (200–3000) for longer pauses.
The Windows client uses local Whisper Base with overlapping 25-second windows.

### Hands-free replies in the room

After S.T. speaks, a rising two-note chirp means you have six seconds to begin
an answer. The timer starts after the sound finishes. Speech can continue past
the six seconds up to the normal recording limit. Your answer belongs to the
specific question or conversation you just heard, even if another room request
is also waiting. A falling two-note chirp returns the microphone to wake-word
mode. Silence also ends the invitation with the falling chirp.

A required clarification opens the window automatically. After a completed
spoken turn the assistant can invite a specific follow-up or occasionally ask
“Anything else?” Finished exchanges and progress acknowledgements use the
falling sound. “No” answers “Should I include tomorrow?” and ends an “Anything
else?” exchange. “Okay, that’s all” closes either window. Ending the listening
window leaves any unanswered question available for a later deliberate answer.
Only a room-originated spoken request can invite wake-free input. Permission
and command approvals keep the ordinary deliberate-input path.

During the window, Fluid receives audio once local VAD detects speech. The
coordinator sends each transcribed reply to hosted Clef Flash, including “yes,”
“no,” and sign-offs. Clef receives the invitation type, the words S.T. spoke,
and the reply transcript. The room runs no local conversation decision model.
Idle monitoring and silence make no decision API calls.
Low-confidence, unrelated, or unavailable decisions close the window. Real TV
dialogue can still sound like an answer. The shared five-minute Fluid idle timer
is independent of the microphone window.

Outside a window, use “Hey S.T., groceries” to answer a single pending room
question. Say “New request …” to start a separate request, or “Hey S.T., follow
up …” to continue the latest completed conversation. A specific request can also
be addressed with `st --device room answer REQUEST_ID "answer"` or
`st ask --parent REQUEST_ID "..."`.

Output is half-duplex: the microphone is suspended while S.T. speaks. This avoids
self-triggering; natural spoken interruption is not implemented. Use the deliberate
stop control. Stop cancels pending work and speech; it cannot undo confirmed edits.
The client preserves request UUIDs through transport retries and keeps unsent text
in its private outbox. Cancellation markers prevent stopped outbox entries from
being submitted later. Speech cursors are persisted before playback: after a crash,
a spoken line can be skipped, but it is not spoken twice and its text is retained.

ASR and TTS are loaded on demand and released after five idle minutes. KWS/VAD
remain resident. The default voice is English Lessac. On Whisper endpoints, multilingual input
is enabled; set `STAPP_LANGUAGE=cs` or `en` if language detection is unreliable.
For another compatible Piper voice, set `STAPP_TTS_MODEL_DIRECTORY` to a directory
with its ONNX model, `.onnx.json`, `tokens.txt` and matching `espeak-ng-data`; the
phonemizer language is read from that voice's metadata. Czech microphone/output
quality still needs real recordings and an appropriate Czech voice.

## Build and Linux setup

Run from `stapp`:

```sh
scripts/cargo build --locked --release
python3 scripts/models.py "$HOME/.cache/stapp/models"
target/release/st-voice --list
```

Models and downloads stay outside Git, with SHA-256 pins in
`assistant/audio/models.json`. The official sherpa Rust/native release is pinned
to 2.0.3. Linux also needs `libespeak-ng.so.1` (eSpeak NG).

Install the Fluid worker with `python3 sm-manager/services/dictation/install.py`
from the repository root as the coordinator owner. The paired room and TV keys
must use the `stctl` bridge from this revision. The bridge accesses the owner's private
socket. To check a WAV through the whole recognition path without submitting a
command, run `target/release/st-voice --check-room-audio sample.wav` from
`stapp` as the owner, or add `--ssh stapp-room` from the paired device.

Pair the device using the existing forced-command SSH setup, then install as
the logged-in user who owns PipeWire:

```sh
scripts/install-room --ssh st-room --mic pipewire --speaker pipewire
systemctl --user status stapp-room.service
```

Choose actual available CPAL devices. `pipewire` uses the user's current default
source/sink; configure the physical defaults in PipeWire. The user service has
lower scheduling priority and a memory pressure preference. A machine exposing
only Dummy Output has no microphone to validate or enable.

The config is `~/.config/stapp/room.json`; default client state is
`~/.local/share/stapp-room`. Useful local diagnostics are `status.json`,
`last-result.json`, `*-error.txt`, `cursor` and `outbox/`. They may contain dictated
text and must remain private. There is no raw-audio archive.

```sh
st-voice --config "$HOME/.config/stapp/room.json" --control mute
st-voice --config "$HOME/.config/stapp/room.json" --control unmute
st-voice --config "$HOME/.config/stapp/room.json" --control stop
st-voice --config "$HOME/.config/stapp/room.json" --control quit
# Explicit one-shot capture, without a wake phrase:
st-voice --config "$HOME/.config/stapp/room.json" --record-once
```

Only one listener may use a state directory. Stop the background service before
one-shot capture. `STAPP_EARCONS=0` disables recording cues. A configured input or
output disappearing produces a local error; capture reopens the device on retry.
A dropped capture buffer discards that incomplete utterance.

## Windows setup

The **Windows client** GitHub Actions workflow builds native x64 executables,
packages a pinned official 64-bit eSpeak DLL and checks native speech generation,
wake detection and transcription on a Windows runner. Download the
`stapp-windows-x64` artifact, extract it, then run:

```powershell
.\install.ps1 -SshAlias st-pc
```

Initial SSH pairing and microphone permission are required. Optional `-Microphone`
and `-Speaker` select exact CPAL names; otherwise Windows defaults are used.
The installer downloads and verifies models, creates a sign-in scheduled task
and puts mute/unmute/stop/quit shortcuts in the Start menu. Settings and private
state live under `%LOCALAPPDATA%\STapp`. The released client runs without a console.

The build smoke test does not establish real microphone accuracy, focus behavior,
suspend recovery, default-device switching or interaction with game audio. Those
remain device acceptance checks.

## Host operation and rollback

`STAPP_CF_CONFIG` defaults to `~/.config/st-assistant/cloudflare.json`; its
`api_token_file` points to a separate mode-600 file. No cloud token goes to an
endpoint. The router reloads a changed token without restarting the service.
401/403 suppress retries until the token changes; 429 honors Retry-After. Other
errors, missing credentials, oversized input or the two-second deadline use
`other` with the full transcript. Check `~/.local/share/stapp/router-health.json`
and the per-request routing event for the reason; do not log the token.

`STAPP_ROUTER=disabled` bypasses classification. `STAPP_ASSISTANT_PROFILE=legacy`
selects the original coordinator for rollback; retain the matching legacy client
when using that profile. Do not run both clients on the same microphone.
`STAPP_AGENT_MODEL`, `STAPP_AGENT_EFFORT`, `STAPP_MONITOR_PORT` and
`STAPP_AGENT_PROJECT_NAME` are coordinator settings. The default monitor port is
8790. Installed manuals are copied from reviewed repository files only.

Before deployment, back up the SQLite database with SQLite's backup API and
preserve runtime binaries/configuration. `scripts/install-host` preserves existing
host settings, installs the additive migrations and restarts only STapp services.
Rollback to an older binary requires its corresponding database backup; never
silently downgrade a database with new jobs.

The assistant workspace is `~/.local/share/stapp/assistant`. Its native Codex
project is also registered in the existing Herdr sidebar project configuration.
Threads are unsubscribed after completion. Herdr's saved assistant conversations
now provide a follow-up composer, pending-question answers and Stop. Sends go
through the ST coordinator, retain the original device and use durable retry IDs;
they do not open a generic Codex terminal. History reads are passive. The graphical
chat bridge has the same coordinator adapter when running this revision.

## Assistant settings page

Open **Assistant** in the ST console (`/assistant`). It shows coordinator and
Cloudflare routing health, recent requests, and separate Steam Machine/Windows
cards. Each connected native client reports its state, selected audio devices,
available microphones/speakers, unsent count and recent errors every two seconds.
After fifteen seconds without a heartbeat, the card is offline. Old client
versions do not report; install the updated package to enable management.

Microphone/speaker changes and mute state are saved on the coordinator, using a
revision check to prevent one browser overwriting another's changes. Settings
apply on reconnect. The endpoint keeps a private `remote-settings.json`; web
choices override corresponding installer choices. System default is an explicit
selection. Local mute/stop controls remain usable without a server connection.

**Dictate a request** starts the selected device's microphone without a wake
phrase; silence finalizes and sends the request. **Test microphone** uses the same
capture/transcription path but displays only its test transcript, with no agent
job. Raw audio is not archived. **Test speaker** plays a short local phrase.
**Stop** cancels that device's pending assistant jobs and stops local capture and
speech; already confirmed actions remain in effect.

Recording and playback commands require a fresh device connection and expire
unreceived after thirty seconds. Commands and answers have durable IDs; a lost
reply never silently replays a microphone command. A crash during acceptance can
skip a command, which is reported instead of restarting recording after reboot.
Cloudflare health describes the last routing attempt; configured-but-untested is
shown separately from a successful connection. No credentials are sent to the UI.

The console/Herdr changes deploy through SM Manager's normal main-branch updater.
For branch review, use `sm-manager/scripts/preview-v2.py` and `preview-ovis.py`;
never replace the independent production runtime checkout. STapp's additive
migration 006 stores management receipts, endpoint status and settings. Migration
008 binds spoken room follow-ups to their invitation. Install the matching
coordinator, worker and room client to enable the reply window. Back up the database before installation, as for the earlier assistant migration.

## Verification and remaining acceptance

Automated checks cover routing outages/auth rotation/deadlines/bad responses,
manual path confinement, device isolation, durable acknowledgements/results,
cancellation, spoken-answer retries, and dynamic tool job binding. Real isolated
Luna runs created a note, verified it in SQLite, and changed it through a follow-up
in the same thread. The household database was not touched by these test actions.
Herdr's sidebar mapping recognizes the dedicated project and saved conversations.

Synthetic native audio exercises both wake phrases, VAD, transcription and TTS.
Resource figures are recorded in [the validation report](assistant-validation.md).
They do not establish Czech recognition, false-wake rates with TV/game sound, or
gaming impact. Final household acceptance requires physical Linux and Windows
microphones, dual-device overlap arbitration, suspend/login and focus checks.
The [Android microphone widget](../../widgets/README.md) uses the phone's speech provider and the coordinator's separate phone endpoint.
