"""When a conversation marked done may lose its live terminal.

Closing ends only the terminal's program. Saved history stays, and opening the
conversation again resumes it. Times are Unix seconds.
"""
import fcntl
import json
import os
import time

GRACE = 5 * 60          # after marking done, time to undo before the terminal closes
KEEP = 24 * 60 * 60     # a done conversation opened or used again stays open this long
QUIET = 5 * 60          # the terminal must have been idle at least this long
CLOSABLE = ('idle', 'done')  # Herdr states with no running turn or pending question
FILE = 'chat-lifecycle.json'


def load(root):
    try:
        data = json.loads((root / FILE).read_text())
    except FileNotFoundError:
        data = {}
    return {key: {k: v for k, v in (data.get(key) or {}).items() if isinstance(v, (int, float))}
            for key in ('done', 'opened')}


def _change(root, edit):
    with (root / 'chat-lifecycle.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = load(root)
        if edit(data) is False:
            return
        temporary = root / (FILE + '.tmp')
        temporary.write_text(json.dumps(data, indent=2) + '\n')
        os.chmod(temporary, 0o600)
        temporary.replace(root / FILE)


def mark(root, thread, done, now=None):
    """Remember when a conversation was marked done; undoing forgets both times."""
    def edit(data):
        if done:
            data['done'][thread] = now or time.time()
        else:
            data['done'].pop(thread, None)
            data['opened'].pop(thread, None)
    _change(root, edit)


def opened(root, thread, now=None):
    """An explicit open of a done conversation keeps its terminal for KEEP."""
    def edit(data):
        data['opened'][thread] = now or time.time()
    _change(root, edit)


def forget_except(root, done_threads):
    """Drop times for conversations no longer marked done (another writer may have undone them)."""
    def edit(data):
        stale = [(key, thread) for key in data for thread in data[key] if thread not in done_threads]
        for key, thread in stale:
            del data[key][thread]
        return bool(stale)
    _change(root, edit)


def close_after(thread, life, last_activity):
    """When the terminal of a done conversation may close.

    Only an open or activity after the conversation was marked done extends it. Marks
    written before these times were recorded have no time, so all activity counts.
    """
    done_at = life['done'].get(thread)
    deadline = done_at + GRACE if done_at else 0
    for moment in (life['opened'].get(thread), last_activity):
        if moment and moment > (done_at or 0):
            deadline = max(deadline, moment + KEEP)
    return deadline


def closable(terminal, now):
    """The terminal shows no running turn or question, and has not changed for QUIET."""
    status = terminal.get('status') or {}
    if status.get('state') not in CLOSABLE:
        return False
    changed = terminal.get('status_ms')
    return not changed or now - changed / 1000 >= QUIET
