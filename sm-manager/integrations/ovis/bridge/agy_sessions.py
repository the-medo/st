"""S.T.'s Antigravity conversation identities; transcripts remain in Antigravity's own store.

Antigravity CLI (`agy`) names a conversation itself, on its first message, and holds one presence
lock (`<store>/presence/<conversation>.lock`) for the conversation it is showing. A launched
terminal is bound to its conversation only through that lock, held by the same live process, never
by folder or recency. The private index records only conversations started or resumed in S.T.
"""
import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import time
from urllib.parse import quote
import uuid

CONVERSATION = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.I)
LOCK = re.compile(r'^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.lock$', re.I)
INDEX = 'agy-conversations.json'


def store():
    return Path(os.environ.get('ANTIGRAVITY_APP_DATA_DIR') or Path.home() / '.gemini' / 'antigravity-cli').expanduser().resolve()


def binary():
    return os.environ.get('ST_OVIS_AGY_BIN') or shutil.which('agy') or str(Path.home() / '.local/bin/agy')


def load(root):
    try:
        value = json.loads((root / INDEX).read_text())
    except FileNotFoundError:
        return {}
    if not isinstance(value, dict) or value.get('version') != 1 or not isinstance(value.get('conversations'), dict):
        raise ValueError('The Antigravity conversation index could not be read.')
    return value['conversations']


def update(root, conversation, change):
    if not isinstance(conversation, str) or not CONVERSATION.fullmatch(conversation):
        raise ValueError('Choose an Antigravity conversation.')
    root.mkdir(parents=True, exist_ok=True)
    with (root / 'agy-conversations.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        conversations = load(root)
        conversations[conversation] = {**conversations.get(conversation, {}), **change}
        temporary = root / ('agy-conversations.' + uuid.uuid4().hex + '.tmp')
        try:
            with temporary.open('x') as output:
                temporary.chmod(0o600)
                json.dump({'version': 1, 'conversations': conversations}, output, ensure_ascii=False)
            temporary.replace(root / INDEX)
        finally:
            temporary.unlink(missing_ok=True)
        return conversations[conversation]


def register(root, conversation, project, title='New conversation'):
    return update(root, conversation, {'cwd': project['path'], 'project': project['id'],
                                       'store': str(store()), 'created': int(time.time() * 1000), 'title': title})


def _birth(pid, proc):
    return (proc / str(pid) / 'stat').read_text().rsplit(') ', 1)[1].split()[19]


def process_conversation(pid, agy_store, proc=Path('/proc')):
    """The one conversation a live `agy` process holds the presence lock of; None when not exactly one."""
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 1:
        return None
    try:
        before = _birth(pid, proc)
        if (proc / str(pid) / 'comm').read_text().strip() != 'agy':
            return None
        presence = Path(agy_store) / 'presence'
        held = set()
        with os.scandir(proc / str(pid) / 'fd') as entries:
            for count, entry in enumerate(entries):
                if count >= 4096:
                    return None
                try:
                    target = Path(os.readlink(entry.path))
                except OSError:
                    continue  # closed while listed
                match = LOCK.fullmatch(target.name)
                if match and target.parent == presence:
                    held.add(match.group(1).lower())
        # a reused PID cannot claim another process's lock
        return held.pop() if len(held) == 1 and _birth(pid, proc) == before else None
    except (OSError, ValueError, IndexError):
        return None


def terminal_conversation(terminal, agy_store, proc=Path('/proc')):
    foreground = terminal.get('foreground') or {}
    # The terminal's root is checked too: agy may run a tool in front of itself.
    for pid in dict.fromkeys([foreground.get('pid'), terminal.get('pid')]):
        conversation = process_conversation(pid, agy_store, proc)
        if conversation:
            return conversation
    return None


def running(proc=Path('/proc')):
    """PIDs of every live `agy` process, for refusing a second writer of one conversation."""
    pids = []
    try:
        entries = list(os.scandir(proc))
    except OSError:
        return pids
    for entry in entries:
        if not entry.name.isdigit():
            continue
        try:
            if (Path(entry.path) / 'comm').read_text().strip() == 'agy':
                pids.append(int(entry.name))
        except OSError:
            continue
    return pids


def summaries(agy_store, conversations):
    """Titles and change times from Antigravity's own summary database, read-only."""
    wanted = [c for c in conversations if isinstance(c, str) and CONVERSATION.fullmatch(c)]
    path = Path(agy_store) / 'conversation_summaries.db'
    if not wanted or not path.is_file():
        return {}
    try:
        db = sqlite3.connect(f'file:{quote(str(path))}?mode=ro', uri=True, timeout=1)
        try:
            rows = db.execute('SELECT conversation_id, title, last_modified_time FROM conversation_summaries WHERE conversation_id IN ('
                              + ','.join('?' * len(wanted)) + ')', wanted).fetchall()
        finally:
            db.close()
    except sqlite3.Error:
        return {}
    return {row[0]: {'title': row[1], 'updated': row[2]} for row in rows}


def _millis(value):
    """A summary time in epoch milliseconds; None for none, including Go's zero time on a new conversation."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)) and value > 0:
        return int(value if value > 1e12 else value * 1000)
    if isinstance(value, str) and value.strip():
        text = value.strip()
        if text.isdigit():
            return _millis(int(text))
        try:
            parsed = datetime.datetime.fromisoformat(text.replace('Z', '+00:00'))
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=datetime.timezone.utc)
        millis = int(parsed.timestamp() * 1000)
        return millis if millis > 0 else None
    return None


def user_text(content):
    """A prompt without the request envelope and the metadata Antigravity appends (upstream's agyUserText)."""
    if content.startswith('<USER_REQUEST>'):
        end = content.rfind('</USER_REQUEST>')
        if end >= 0 and re.match(r'\s*<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>', content[end + len('</USER_REQUEST>'):]):
            return content[len('<USER_REQUEST>'):end].strip('\n')
    return content


def transcript(conversation, entry):
    root = (Path(entry['store']) / 'brain').resolve()
    path = (root / conversation / '.system_generated' / 'logs' / 'transcript_full.jsonl')
    try:
        resolved = path.resolve()
    except OSError:
        return None
    return resolved if resolved.is_relative_to(root) and resolved.is_file() else None


def _first_input(path):
    """The first prompt, from a bounded head of the transcript; nothing is copied to S.T.'s index."""
    with path.open('rb') as source:
        head = source.read(64 * 1024)
    for line in head.splitlines():
        try:
            value = json.loads(line)
        except ValueError:
            continue
        if isinstance(value, dict) and value.get('type') == 'USER_INPUT' and isinstance(value.get('content'), str):
            text = user_text(value['content']).strip()
            if text:
                return text
    return None


def metadata(conversation, entry, summary=None):
    summary = summary or {}
    path = transcript(conversation, entry)
    updated = _millis(summary.get('updated'))
    if updated is None and path:
        updated = path.stat().st_mtime_ns // 1_000_000
    title = entry.get('renamed') or summary.get('title') or (path and _first_input(path)) or entry.get('title') or 'New conversation'
    missing = None if Path(entry['cwd']).is_dir() else 'The original checkout is no longer available.'
    return {'id': 'agy:' + conversation, 'provider': 'agy', 'title': ' '.join(str(title).split())[:140],
            'project': entry['project'], 'cwd': entry['cwd'], 'updated': updated or entry.get('created', 0),
            'archived': False, 'unavailable': missing, 'folder': None}
