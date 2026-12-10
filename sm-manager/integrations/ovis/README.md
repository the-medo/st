# Ovis source baseline

This directory preserves the working customized Ovis client before integration.
`upstream.json` records its upstream base. `source-manifest.json` records the
SHA-256 of every imported source file, including the uncommitted customization
and the external Python bridge. Subsequent integration commits intentionally
change these files; the manifest remains a record of the original import.

`app/` contains the web frontend, Bun server, shared protocols, patches, build
scripts and tests. Native mobile applications, marketing sites, release/CI
workflows, recordings, private deployment notes and runtime data are excluded.
Upstream MIT and third-party notices are retained. `bridge/` contains the custom
sidebar/chat service source; its live project catalogs and account data are not
part of the repository.

The original import is preserved in the source manifest. The bridge now uses
explicit data paths and the native frontend uses the host in `frontend/src/features/ovis`.
Follow `../../ST_V2_IMPLEMENTATION.md` for the integration sequence. Never start tests
against the owner's Herdr session or Codex database. Existing production Ovis
and the shared chat bridge remain independently managed.

## Packaged bridge configuration

The custom adapter imports `integrations.ovis.bridge` from this repository.
It never imports executable code from the configured data directory. Configure
these variables in a private service environment file:

| Variable | Purpose |
| --- | --- |
| `ST_OVIS_SIDEBAR_DATA` | Existing directory containing projects/organization/appearance JSON and icon data. `MEDO_SIDEBAR_ROOT` remains a data-only compatibility alias. |
| `ST_OVIS_CODEX_SOCKET` | Existing managed daemon control socket. Defaults beneath `CODEX_HOME`. |
| `ST_OVIS_CHAT_SOCKET` | Existing shared chat-bridge socket. Defaults to the user's runtime directory. |
| `ST_OVIS_HC_BIN`, `ST_OVIS_CODEX_BIN`, `ST_OVIS_CLAUDE_BIN`, `ST_OVIS_AGY_BIN` | Explicit installed executable paths when needed. |
| `ANTIGRAVITY_APP_DATA_DIR` | Antigravity CLI's data directory; defaults to `~/.gemini/antigravity-cli`. |
| `CLAUDE_CONFIG_DIR` | Claude's existing configuration/transcript directory; defaults to `~/.claude`. |
| `ST_OVIS_ATTACHMENTS` | Existing bridge attachment directory. |
| `OVIS_STATE_DIR` | Ovis preferences/device state, separate per deployment. |
| `HC_SESSION` | Dedicated test session for tests/previews; leave production session configuration intact. |

Existing Codex catalog and organization IDs, atomic writes, managed-daemon protocol,
and launch ownership rules are preserved. Ovis web instances sharing a sidebar data directory
serialize launches through its `ovis-launch.lock`; separate Ovis state directories
do not split that lock. The legacy sidebar launcher retains its independent
`~/.local/state/herdr-codex-sidebar/launch.lock`. To install the packaged chat service later, use
`python3 -m integrations.ovis.bridge.chat_service` from `sm-manager`. Do not run
a second service on the existing socket. The integrated client initially uses
the already-running shared service for chat actions. Conversation history uses the
packaged reader on a separate, passive Codex connection. It reads turn headers and
pages individual items, normalizing each before retaining the next payload, so a
turn containing many generated images does not exceed the transport's 32 MiB
message limit. The limit still applies to an individual item. Generated images
use Codex's saved file paths and the existing authenticated image preview; base64
image results are not returned as activity text. Reading history does not resume
the thread or take ownership of its tools or approvals.

## Conversation providers

S.T.'s New conversation page offers Codex, Claude and Antigravity,
with model/reasoning choices and remaining weekly usage for each CLI's current
account. New users start on Codex. The tab restores an unfinished selection after navigation
or reload. Each browser remembers the last agent launched and each agent’s last successful
model and reasoning selections. It uses the existing CLI sign-in and usage reader without refreshing
credentials. Missing or stale usage is shown as unavailable. Claude model aliases
resolve through the installed CLI and organization policy.

Claude launches directly through Herdr and stores its own history. The private
`claude-conversations.json` beside the sidebar configuration records its session
UUID, project, working directory, configuration directory and display name. Only
sessions created or subsequently switched in S.T. are indexed. Native session
records plus process birth times identify live conversations; a saved launch
label cannot bind a later `/clear` or `/resume` to the previous history. The
sidebar supports saved reading and resume without copying transcript content.

Antigravity (`agy`) also launches directly through Herdr with its own model list
(each model names its reasoning level) and its own permission settings. It names
a conversation on the first message, so a new terminal is a draft until then. The
private `agy-conversations.json` then records the conversation ID, project and
working directory. A live terminal is bound to its conversation only by the
presence lock its own `agy` process holds; titles and change times come from
Antigravity's read-only summary database, and saved history from its transcript.
Its usage is the single local Antigravity account the usage reader lists. A
folder used for the first time asks Antigravity's own trust question in the
conversation; the first message waits for it.

The first message is written in the conversation's own message box. Before the
conversation exists, its attachments are stored in the destination folder's
`.ovis/` directory and `@` suggestions come from that folder.

First messages use Ovis's existing page-bound queue. Loss of page ownership
holds the message for the user; a queue failure after launch keeps the message
as a draft in the created conversation. Saved per-provider permission presets
apply when starting a new conversation.

## Side chats

A side chat asks about a conversation without adding to it. Open it with the
speech-bubbles button in a conversation's header, or type `/btw <question>` or
`/side <question>` in the conversation's message box. S.T. takes both commands
for Codex, Claude and Antigravity conversations, so they never reach the
terminal. A bare `/btw` opens an empty side chat. Assistant conversations have
none.

Each side chat is a fork of the conversation made with the agent's own
mechanism. The agent keeps the fork's context for follow-ups. The conversation
is never written to. Side chats are read-only: they may read and search files
but not change them.

| Agent | Fork | Read-only by |
| --- | --- | --- |
| Codex | `thread/fork` with `attachToSource` on the shared daemon. This is the same persisted, attached thread the Codex TUI's `/side` makes, hidden from ordinary thread lists. A boundary message marks the inherited history as reference only. | Read-only sandbox with approvals off. |
| Claude | `claude -p --resume <session> --fork-session`. Follow-ups resume the fork's own session. Side-chat instructions are appended to the system prompt. | Only the Read, Grep and Glob tools. No MCP servers (`--strict-mcp-config`) and no hooks. |
| Antigravity | ACP `session/fork` from `agy acp`; follow-ups use `session/resume`. Instructions travel in Antigravity's `systemPrompt.append`. | Bubblewrap (`bwrap`, required): every path is read-only except Antigravity's store and a private temporary folder. The account's command allowlist is cleared for the session, and S.T. declines every permission request. Antigravity ends its turn when a command is declined, so S.T. asks it to continue with its file tools, up to twice. |

One question runs as one `app/server/medo-side.py` process. Its events stream
to the page, which polls `/api/medo/side` while an answer is running. Stop
interrupts the agent's turn. A server restart also stops it, and the answer is
then marked interrupted. S.T. keeps each side chat's questions, answers and
short tool labels in `side-chats/<id>.json` under `OVIS_STATE_DIR`, so a preview
has its own side chats. Answers can be copied, or added to a live
conversation's message box.

Remove deletes the side chat and the agent's fork. For Codex that is
`thread/delete` of the attached thread. For Claude it deletes the fork's
transcript, and for Antigravity it runs `agy conversations clean`. Other
leftovers:

- Claude forks appear in `claude --resume` for that folder until removed.
- Antigravity forks keep the parent's title in `agy conversations list`.
- Codex refuses to delete a conversation while attached side threads exist.
  Remove its side chats first.

Earlier S.T. versions listed Codex TUI side chats as separate conversations. The
catalog now leaves out every thread attached to another.

Checks from `sm-manager`, with fake agents only:

```sh
python3 -m unittest integrations.ovis.bridge.test_side_chats
HERDR_TEST_MODE=unit bun test --cwd integrations/ovis/app server/medo-side.test.ts src/lib/medoSideChat.test.ts
```

## Closing done conversations

An open conversation is a live Herdr terminal running its CLI. A Codex terminal
also keeps its thread, with its own MCP connections, loaded in the shared
daemon until about a minute after the terminal ends. Marking a conversation done
therefore also ends its terminal, through the same kill and remove that closing
a pane uses. Saved history is not changed, and opening the conversation again
resumes it in a new terminal.

Every two minutes the S.T. Agents service closes at most 20 such terminals,
oldest first, once all of these hold:

- the conversation has been marked done for five minutes, which leaves time to undo;
- Herdr has shown the terminal idle, with no running turn or question, for five minutes;
- for Codex, the daemon reports no active turn.

Opening a done conversation, or using it after it was marked done, keeps its
terminal open for 24 hours from then. Marks saved before this feature have no
time, so they wait 24 hours after the conversation's last activity. Times are
kept in the private `chat-lifecycle.json` beside the sidebar data. Set
`ST_OVIS_CLOSE_DONE=0` in the service environment to turn closing off.

Checks from `sm-manager`:

```sh
python3 -m unittest discover -s integrations/ovis/bridge -p 'test_*.py'
python3 integrations/ovis/app/server/medo_bridge_test.py
HERDR_TEST_MODE=unit bun test --cwd integrations/ovis/app server/medo.test.ts src/lib/markdown.test.ts
bun run build:ovis
```

Provider-specific checks use synthetic history and an isolated Herdr instance:

```sh
mkdir -p "$HOME/.cache/ovis-tmp/providers"
export TMPDIR="$HOME/.cache/ovis-tmp/providers"
python3 integrations/ovis/app/server/medo_bridge_test.py
HERDR_TEST_MODE=unit bun test --cwd integrations/ovis/app server/medo.test.ts src/lib/medoProviders.test.ts
(cd integrations/ovis/app && bun scripts/medo-sidebar-browser-qa.ts)
ST_OVIS_HC_BIN="$(command -v hc)" python3 tests/ovis-providers.py
```

Set `UI_EVIDENCE_DIR` for the browser check to save synthetic desktop and phone
screenshots. The Herdr check uses a fake Claude process and never calls a model
or reads the owner's CLI histories.
