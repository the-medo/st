# Private Paperless deployment

Paperless runs on the host with PostgreSQL, Valkey, Apache Tika and Gotenberg.
Originals, searchable PDFs and thumbnails live on an existing NAS share;
PostgreSQL and the search index stay on the local SSD. PDF/image OCR and Office
document conversion run locally.

Run commands from `stapp/`. Docker Compose, Python 3, a systemd user manager,
user lingering, and a working NAS mount are required:

```sh
python3 deploy/paperless/manage.py install \
  --mount /absolute/path/to/nas-share \
  --url https://documents.example.com \
  --ocr eng
```

The installer refuses existing deployment/storage directories. It creates
`paperless/media` and `paperless/consume` under the share. It installs runtime
files in `~/.local/share/stapp-paperless` and private deployment metadata in
`~/.config/stapp/paperless-deployment.json`. Generated credentials are kept in
private runtime environment files. No live configuration belongs in Git.

The source Compose file pins Paperless 3.5.1 and uses matching upstream
dependencies. Installation additionally pins every pulled image by digest.
systemd supervises the stack; containers cannot independently restart and
bypass NAS checks. Every startup verifies the actual filesystem and share.
Missing NAS storage causes a retry after 30 seconds. Bind mounts never create
missing host directories. The application publishes only on loopback port
18000, configurable with `--port`; databases/converters have no host ports.

## Private HTTPS and access

The installer deliberately does not change shared DNS or reverse-proxy routes.
Add a dedicated hostname to the existing private gateway, proxying to
`127.0.0.1:18000`. Use DNS-only records targeting the host's Tailscale address,
DNS-01 certificates, and private Tailscale TCP forwarding to a loopback-bound
HTTPS gateway. Verify that Funnel is disabled. Preserve every other route and
validate the gateway configuration before reloading it.

The household account logs in automatically using Paperless's supported
`PAPERLESS_AUTO_LOGIN_USERNAME`. Anyone able to access the endpoint has full
access to this shared document library and its settings. Keep the endpoint
behind Tailscale. The random recovery password is in `paperless.env`.

## Adding documents

Upload in the browser, or **copy** files into the NAS `paperless/consume`
directory. After successful ingestion Paperless removes the inbox copy and
keeps the original under its managed `media` directory. Existing NAS folders
are not scanned. Do not manually reorganize or delete managed media files.

Paperless 3.x accepts a byte-identical file again unless
`PAPERLESS_CONSUMER_DELETE_DUPLICATES=true`. The installer sets it, so a
file matching an existing original or archive checksum, including one in the
trash, is rejected and its inbox copy removed. A rejected mail attachment marks
its mail as failed in Processed Mail, so it is not fetched again.

The NAS inbox is polled every 15 seconds and a file must remain unchanged for
10 seconds before ingestion. Nested inbox folders are supported. OCR languages
are configured with `--ocr`, for example `eng+ces+slk`. One worker with two
threads and a two-CPU container limit keep OCR resource use bounded.

## Gmail importing through OAuth

This is separate from signing into Paperless. Keep the existing private gateway
and shared household login. In Google Cloud, enable the Gmail API and configure
Google Auth Platform with an External audience and a Web application client.
Its authorized redirect URI must be exactly
`https://YOUR-PAPERLESS-HOST/api/oauth/callback/`, including the trailing slash.
The JavaScript origin is `https://YOUR-PAPERLESS-HOST`.

Download the client JSON outside the repository. From `stapp/`, run:

```sh
python3 deploy/paperless/configure-gmail.py --client-json /private/path/client.json --check-only
python3 deploy/paperless/configure-gmail.py --client-json /private/path/client.json
```

The helper checks the client type and callback, backs up the private environment,
writes only the Gmail client ID/secret and callback origin, restarts the stack,
and checks the generated authorization URL. It restores the previous environment
on activation failure unless another process has edited it. It never prints
credentials or creates mail-import rules.

Open Paperless **Mail → Connect Gmail Account**, consent in Google, then enter
the connected mailbox's full email address and save the returned account form.
Create an attachment-only rule for a selected Gmail label such as `Paperless`.
For Gmail, use the Tag action with `Paperless-Processed` to preserve messages
and their read/unread state while avoiding repeat imports. Mark as read skips
messages that were already read. Set maximum age to zero if older labeled mail
should also be eligible. The default scheduler checks mail every ten minutes;
the mail account's Process action runs a check immediately. The processed label
is applied after the attachments finish consumption. Check Tasks and Processed
Mail for ingestion failures.
A label limits processing, not the
OAuth grant: Paperless's IMAP integration requests `https://mail.google.com/`.
Its stored mail tokens also appear in database backups.

For initial testing, add the intended mailbox under Google's Test users. Google
expires mail refresh tokens after seven days while an External app is in
Testing. For ongoing household use, change Audience to In production before
connecting the mailbox, or reconnect afterward. This does not make the private
Paperless endpoint publicly reachable. Personal-use apps can qualify for
Google's verification exception and may show an unverified-app consent screen.

See [Paperless Gmail setup](https://github.com/paperless-ngx/paperless-ngx/wiki/Email-OAuth-App-Setup)
and [Google token expiration](https://developers.google.com/identity/protocols/oauth2#expiration).

### Automatic domain folders and filtered bulk labeling

The optional `domain_mail` Django app assigns domain correspondents for explicitly
selected mail rules. The Compose bind is read-only. Enable it in the private
runtime `paperless.env` with `PAPERLESS_APPS=domain_mail.apps.DomainMailConfig`
and `ST_PAPERLESS_DOMAIN_RULE_IDS` containing comma-separated rule IDs. Preserve
any other configured apps. Optional `ST_PAPERLESS_OWN_ADDRESSES` lists additional
verified sending aliases; each rule's account username is already recognized.

Incoming mail uses the From domain. Mail from an own address uses the first
external To recipient, falling back to Cc. Multiple recipient domains use that
first domain. Domains are lowercased and IDNA-normalized; subdomains remain
distinct. Gmail dot and plus aliases are recognized as the same own address.
Every new domain creates a correspondent automatically, owned by the rule owner.
Other mail rules retain upstream behavior. The app adapts the internal
`MailAccountHandler._get_correspondent` method: keep the image pinned and rerun
the integration verification when upgrading Paperless.

For actual NAS folders, use this `PAPERLESS_FILENAME_FORMAT` value:

```jinja
{{ correspondent|default("unassigned", true) }}/{{ created_year }}/{{ title }}-{{ document.id }}
```

Paperless manages this layout under both `media/documents/originals` and
`media/documents/archive`. File extensions are added by Paperless. It creates
directories as documents arrive. Documents without a correspondent go under
`unassigned`. Use Paperless's renamer when applying a new layout to old files;
never move its files manually.

Set attachment include/exclude patterns on the mail rule itself. Keep the
household's actual exclusion list in the live database/private notes, not this
repository. Both fields accept case-insensitive comma-separated wildcards,
without spaces after commas, with a 256-character limit each. Prefer exact names
for blank forms so completed forms with different names remain eligible.

The bulk-label helper reads those live filters and uses Paperless's own matcher.
It checks explicit attachments only, downloads metadata without message bodies
or attachment bytes, and omits Spam, Trash and Drafts. An email qualifies when
at least one attachment survives. This is a deliberate one-time operation;
future mail enters the importer when labeled with the rule's folder name.

Run the following **inside the webserver container** after configuring the rule.
Install the pinned metadata parser once into the persistent data directory:

```sh
python -m pip install --no-deps --target /usr/src/paperless/data/mail-tools IMAPClient==3.0.1
python -m domain_mail.gmail_label scan --rule-id RULE_ID --state-dir /usr/src/paperless/data/gmail-labeling
python -m domain_mail.gmail_label apply --rule-id RULE_ID --state-dir /usr/src/paperless/data/gmail-labeling
```

The default scan uses a read-only All Mail IMAP selection, BODYSTRUCTURE and
BODY.PEEK headers in batches of 50, then checks coverage against Gmail's complete
API message-ID listing. It decodes filenames with the same library as Paperless.
Only headers and attachment metadata are fetched. `--transport api` is an
alternative, paced for Google's newer 6,000-unit/minute quota (full format costs
60 units even when the response fields exclude message bodies).

Scan writes a private metadata cache and manifest; the API alternative can resume
from that cache. Apply requires an
enabled rule and unchanged filters, only adds the configured Gmail label, and
verifies the resulting message IDs. It preserves other labels and read state.
Apply refreshes the eligible message IDs first, skipping mail deleted or moved
to Spam, Trash or Drafts since the preview. It never adds newly arrived mail
that was absent from the preview; `skipped_since_preview` reports omitted IDs.
Reapplying is idempotent. The operation lock prevents concurrent scans/applies;
the private manifest records changed message IDs for review. No message is sent,
deleted, moved or marked read by this helper.

For a large initial backlog, let the first mail-fetch task load its rule, then
temporarily disable that rule so periodic checks cannot queue the same history
while consumption and its mail-action callbacks are pending. The optional
`resume-mail.py` helper runs from a user timer once per minute, reading private
`gmail-import-resume.json` in the runtime (rule_id, task_id, started_at,
idle_once). It re-enables the rule after two consecutive empty-queue checks and
disables its own timer, and starts a fresh backup. It checks both tracked tasks and the Redis broker queues,
including untracked Gmail label callbacks. Monitor the timer and its state file
if a worker is interrupted; do not assume a stale task record will clear itself.

An empty queue does not prove every mail was labeled. Paperless keeps Celery
results, including each mail's chord counter, for one hour. A mail whose
attachments are consumed more than an hour after it was queued never runs its
label callback and is fetched again when the rule resumes. The 2026-11-23 backlog
lost about 950 callbacks this way and imported 1,434 duplicate documents.
Keep duplicate rejection enabled: re-fetched attachments are then rejected and
their mails recorded instead of imported again. Prefer backlog batches that the
single worker can consume within an hour.

Verify address/attachment handling with:

```sh
python3 -m unittest deploy/paperless/test_mail_policy.py
```

### Automatic labeling of new Gmail messages

`domain_mail.auto_label` adds the selected rule's Gmail label only when at least
one explicit attachment passes that rule's current filename filters. It also
handles sent messages. Spam, Trash, Drafts, inline parts and already labeled
messages are skipped. All other labels and read/unread state are preserved.

Inside the container, run as the mapped application user:

```sh
python -m domain_mail.auto_label --rule-id RULE_ID \
  --state-dir /usr/src/paperless/data/gmail-auto-label --since UNIX_START_TIME
```

Schedule this command with a user systemd timer every ten minutes. Prefer
calendar minutes :00/:10/:20/:30/:40/:50 so it normally precedes Paperless's own
mail checks. Use `Persistent=true` to catch up after host downtime and a service
timeout of 15 minutes; private checkpoints allow an interrupted run to resume.
The Docker invocation should use `exec -T --user UID:GID`. No container restart
is needed to install the helper or its timer.

The first run catches up from the supplied time with a one-day overlap.
Subsequent runs use Gmail history, including new messages, messages moved to
Inbox/Sent and messages rescued from Spam/Trash. An expired history cursor falls
back to a date search since the last poll with the same overlap. Pending message
IDs and the cursor are saved together before processing, and completed work is
checkpointed after each message. Successful label additions are read back to
verify them. Only metadata is retrieved, not message bodies or document bytes.
The helper reads filters from the live rule each run; old excluded messages are
not automatically revisited simply because a filter changes.

Private `state.json` stores the history cursor, retry queue and last 1,000
decisions; `status.json` records the last successful run's aggregate counts.
Labeling may continue while the initial historical import has its mail rule
temporarily disabled; Paperless imports those labels when normal checks resume.
This automation runs on the host and is separate from native Gmail filters,
whose message-level exclusions would reject an entire invoice-plus-terms email.

Validate the helper with:

```sh
python3 -m unittest deploy/paperless/test_mail_policy.py deploy/paperless/test_auto_label.py
```

## Operation, backup and recovery

```sh
python3 ~/.local/share/stapp-paperless/manage.py status
python3 ~/.local/share/stapp-paperless/manage.py backup
python3 ~/.local/share/stapp-paperless/manage.py stop
python3 ~/.local/share/stapp-paperless/manage.py start
systemctl --user status stapp-paperless stapp-paperless-backup.timer
journalctl --user -u stapp-paperless -n 60
```

At 03:45 Europe/Budapest, with up to five minutes of jitter, a persistent timer
saves a PostgreSQL dump and a complete importable document export to the local
SSD. Database dumps are also copied to the NAS `paperless/database-backups`
folder so metadata can survive failure of the host SSD. Each `database-backups`
folder retains 14 dumps; `export` is updated incrementally and
retains files removed from the live library. `backup-status.json` records the
last completed backup. These exports contain private documents and account
metadata and live inside the private runtime directory.

The local export provides a second disk copy of NAS documents after a successful
backup. It is not an off-site backup. Before relying on recovery, inspect the
latest successful status and test importing the export into a separate empty
instance of the same Paperless version. Use `document_importer ../export`
against that separate instance; do not import over the active library.

Updates are manual: back up, stop the supervisor, review upstream release notes
and the corresponding Compose file, update the runtime image pins, pull and
restart. Preserve the old images/configuration and a pre-upgrade backup;
reverting an image alone does not undo database migrations. Never run
`docker compose down -v` as routine maintenance.

Sources: [upstream Compose](https://github.com/paperless-ngx/paperless-ngx/blob/v3.5.1/docker/compose/docker-compose.postgres-tika.yml),
[configuration](https://docs.paperless-ngx.com/configuration/),
[export and import](https://docs.paperless-ngx.com/administration/#exporter).
