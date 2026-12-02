# Agents inside S.T.

This layout follows the existing Ovis conversation UI and the requested persistent
S.T. navigation. `Agents` stays mounted after first use; `Feature` joins the existing
React root. Its original standalone entry is deliberately not loaded.

`ovis-plugin.ts` supplies explicit lexical browser capabilities to imported Ovis
modules. It does not patch the browser's real globals. The host maps API, socket,
and resource URLs beneath `/agents`, keeps navigation in React Router, scopes DOM
queries and portals to the feature root, and suppresses hidden keyboard handlers.
Ovis styles are wrapped in CSS `@scope`; layout containment keeps fixed overlays
inside the feature. Theme mutations target that root rather than the document.
Modern browsers supporting CSS scope are required.

ST owns the service worker, viewport and application lifecycle. The Ovis PWA
entry is omitted. Current chat selection and draft state survive ST navigation;
its query-based links can be refreshed or opened directly at `/agents?...`.
The standalone entry remains buildable for compatibility.

Optional `hostArtifacts` slots put the host's project link between New conversation
and Project actions and its conversation artifact list before Chat / Terminal.
The host owns the library request and React Router links. It matches `source_chat`
to the catalog's conversation ID (or saved-history ID), never a pane ID or project.
Polling pauses outside Agents. Project filters live in `/artifacts?project=ID`;
an empty value means No project and an absent value means All projects.

Ordinary clicks open the host's artifact panel; modified clicks retain the library
link. Ovis supplies its existing panel resize control and closes competing panes.
Conversation changes close the preview. Narrow windows use the existing dialog
and sheet-history behavior; the host adapter forwards state-only history writes
so browser Back dismisses a sheet before leaving Agents. `ArtifactPreview` is
shared with the library and preserves its HTML sandbox and signed preview URLs.

`tests/ovis-browser.ts` bundles Ovis's MIT-licensed demo transport and synthetic
Medo catalog. It exercises the actual production frontend without opening a
real chat or a live terminal. Fixtures under `app/site/demo` are upstream demo
data, not collected history. Review changes to the host transform when importing
new upstream modules with browser-global use. Full native Ovis mobile/desktop,
relay-hosted shell and root-level PWA integration are separate release gates.

The Conversations footer links to `/agents/token-activity` beside the chat archive
toggle. The monitor indexes Codex rollouts and archives, Claude Code responses,
and Antigravity steps in `history.sqlite`. It refreshes hourly and retains token
records after source log rotation. Local events use Europe/Paris time. For a day
without a local Codex reading, S.T. uses the signed-in Codex app's daily bucket
from `account/usage/read`, preserving its published date. S.T. saves these
buckets independently so the history survives a temporary account outage.

The daily trend shows exact per-agent values and a total on hover, keyboard focus
or touch. Calendar cells and chart dates highlight each other; weekly cells shade
their full date range. Inspecting an older cell temporarily moves the trend's
chosen window to that date, restoring the latest period when inspection ends.
Run `bun run test:token-activity` after `bun run build` to check these interactions.

To include another Codex account, save its `dailyUsageBuckets` export as
`~/.config/sm-manager/codex-usage/<account>.json` (or set `codex_usage_import_dir`).
Use one stable filename per additional account. The hourly collector saves changed
files to SQLite by account and date. Later exports can correct an existing day
or add missing days. On dates with positive imported usage, the view sums the
imported and signed-in accounts' published buckets. Local rollouts can include
both accounts, so those events are excluded from the Codex total for that date.

From `sm-manager`, run `python3 -m sm_manager.wren connect` and paste your personal
Wren API token or a sandbox token at the hidden prompt. The command checks the wallet
with a read-only request and saves the verified token in `~/.config/sm-manager/wren-token`
with owner-only permissions (honoring `XDG_CONFIG_HOME`). Run `python3 -m sm_manager.wren preview` to preview
the monitor's recorded usage at one tonne per five billion tokens in the Wren
Classic portfolio. Personal-account previews use Wren's read-only portfolio price
to estimate the cost in USD, including when the credit balance is zero. Pass
`--config PATH` to select a private preview monitor.

The Wren panel in Token activity shows the all-time balance and saved purchase
history. **Offset 1 tonne** gets a five-minute Wren Classic card quote. Confirming
submits one order to the saved card. A pending order is checked against Wren’s
receipts before another purchase can be made. The private ledger lives in
`$XDG_DATA_HOME/sm-manager/wren.sqlite` (default `~/.local/share/sm-manager/wren.sqlite`),
shared by the preview and production consoles. Use `wren_ledger_path` to override it.
The EUR total uses invoice line amounts including fees and actual euro charges
returned by Wren. The ledger also keeps the original API amounts. Wren reports
historical allocations in USD, so a row without an exact EUR amount is marked
accordingly and excluded from the confirmed EUR subtotal.
