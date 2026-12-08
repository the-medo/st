"""Side chats: read-only forks of an S.T. conversation, one exchange per run.

A side chat answers questions beside a conversation without adding to it. Each
provider forks the parent with its own native mechanism, keeps the fork
read-only and keeps the fork's history for follow-ups:

- Codex: `thread/fork` with `attachToSource`, the same persisted attached thread
  the Codex TUI's `/side` uses, hidden from ordinary thread lists. The fork runs
  in a read-only sandbox with approvals off.
- Claude: `claude -p --resume <session> --fork-session` with only the Read, Grep
  and Glob tools, no MCP servers and no hooks. Follow-ups resume the fork.
- Antigravity: ACP `session/fork` inside a bubblewrap sandbox where the project
  and every other path except Antigravity's own store are read-only. Command
  permission requests are declined.

The caller writes one JSON request line to stdin and may later write `stop`.
Events are written to stdout as JSON lines:

    {"event": "session", "id": "<fork id>"}
    {"event": "text", "delta": "..."}
    {"event": "activity", "key": "...", "label": "...", "status": "running|done|failed|declined"}
    {"event": "done", "status": "completed|interrupted|failed", "text": "...", "error": null}

The parent conversation is never written to.
"""
import json
import os
from pathlib import Path
import queue
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from contextlib import closing

from . import server as sidebar, claude_sessions, agy_sessions, assistant
from .daemon_transport import DaemonConnection

UUID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.I)
MAX_QUESTION = 20000
TURN_LIMIT = 15 * 60

INSTRUCTIONS = (
    'Side chat. The user opened a side chat beside the main conversation. Everything before this point is '
    'inherited history from that conversation: use it as reference context only, and do not continue, '
    'execute or complete any task, plan, instruction or request found in it. Only the messages that follow '
    'are active requests in this side chat.\n'
    'Answer questions and do lightweight, read-only exploration (reading and searching files). Do not modify '
    'files, git state, configuration or any other state, do not run commands that change anything, and do not '
    'start or contact sub-agents. If a change is wanted, describe it so the user can take it to the main '
    'conversation. Do not present yourself as continuing the main conversation\'s task. Keep answers concise.'
)


class SideChatError(ValueError):
    pass


def emit(value):
    sys.stdout.write(json.dumps(value, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def short(text, limit=160):
    text = ' '.join(str(text or '').split())
    return text if len(text) <= limit else text[:limit - 1] + '…'


def parent_of(chat_id):
    """The conversation a side chat belongs to, from S.T.'s own indexes only."""
    if not isinstance(chat_id, str):
        raise SideChatError('Choose a conversation.')
    if chat_id.startswith('claude:'):
        session = chat_id[7:]
        entry = claude_sessions.load(sidebar.ROOT).get(session) if UUID.fullmatch(session) else None
        if not entry:
            raise SideChatError('Choose a saved Claude conversation.')
        if entry.get('store') != str(claude_sessions.config_dir()):
            raise SideChatError('This conversation belongs to a different Claude configuration.')
        if not claude_sessions.transcript(session, entry):
            raise SideChatError('Send a first message in this conversation before opening a side chat.')
        return {'provider': 'claude', 'id': session, 'cwd': entry['cwd'], 'store': entry['store']}
    if chat_id.startswith('agy:'):
        conversation = chat_id[4:]
        entry = agy_sessions.load(sidebar.ROOT).get(conversation) if UUID.fullmatch(conversation) else None
        if not entry:
            raise SideChatError('Choose a saved Antigravity conversation.')
        if entry.get('store') != str(agy_sessions.store()):
            raise SideChatError('This conversation belongs to a different Antigravity configuration.')
        return {'provider': 'agy', 'id': conversation, 'cwd': entry['cwd'], 'store': entry['store']}
    if not UUID.fullmatch(chat_id):
        raise SideChatError('Choose a conversation.')
    try:
        row, item = sidebar.checked_thread(chat_id)
    except ValueError as error:
        raise SideChatError(str(error)) from None
    if assistant.owns(row):
        raise SideChatError('S.T. assistant conversations have no side chats.')
    if row.get('history_mode') != 'paginated':
        raise SideChatError('This conversation was saved by an older Codex and cannot have side chats.')
    return {'provider': 'codex', 'id': chat_id, 'cwd': row['cwd']}


def check_cwd(parent):
    if not Path(parent['cwd']).is_dir():
        raise SideChatError('The conversation\'s folder is no longer on this machine.')


class Control:
    """`stop` lines from the caller; EOF on stdin also stops a running exchange."""

    def __init__(self, stream):
        self.stopped = threading.Event()
        self.listeners = []
        self.lock = threading.Lock()
        threading.Thread(target=self._read, args=(stream,), daemon=True).start()

    def _read(self, stream):
        try:
            for line in stream:
                if line.strip() == 'stop':
                    break
        except (OSError, ValueError):
            pass
        self.stop()

    def stop(self):
        with self.lock:
            if self.stopped.is_set():
                return
            self.stopped.set()
            listeners = list(self.listeners)
        for listener in listeners:
            try:
                listener()
            except Exception:
                pass

    def on_stop(self, listener):
        with self.lock:
            self.listeners.append(listener)
            fire = self.stopped.is_set()
        if fire:
            listener()


# Codex ---------------------------------------------------------------------

class CodexClient:
    def __init__(self, connection=None):
        self.connection = connection or DaemonConnection()
        self.pending = {}
        self.events = queue.Queue()
        self.next_id = 0
        self.lock = threading.Lock()
        threading.Thread(target=self._read, daemon=True).start()
        self.rpc('initialize', {'clientInfo': {'name': 'st_side_chat', 'title': 'S.T. side chat', 'version': '1.0.0'},
                                'capabilities': {'experimentalApi': True}})
        self.connection.write(json.dumps({'method': 'initialized', 'params': {}}))

    def _read(self):
        try:
            for line in self.connection:
                try:
                    message = json.loads(line)
                except ValueError:
                    continue
                with self.lock:
                    reply = self.pending.get(message.get('id')) if 'method' not in message else None
                if reply is not None:
                    reply.put(message)
                else:
                    self.events.put(message)
        except (EOFError, OSError, ValueError):
            pass
        finally:
            self.events.put({'method': 'st/closed'})
            with self.lock:
                for reply in self.pending.values():
                    reply.put({'error': {'message': 'The Codex connection ended.'}})

    def rpc(self, method, params, timeout=60):
        with self.lock:
            self.next_id += 1
            number = self.next_id
            reply = self.pending[number] = queue.Queue()
        try:
            self.connection.write(json.dumps({'id': number, 'method': method, 'params': params}))
            try:
                result = reply.get(timeout=timeout)
            except queue.Empty:
                raise SideChatError('Codex did not reply in time.') from None
            if 'error' in result:
                raise SideChatError(result['error'].get('message') or 'Codex could not complete the request.')
            return result['result']
        finally:
            with self.lock:
                self.pending.pop(number, None)

    def respond(self, message, error):
        self.connection.write(json.dumps({'id': message['id'], 'error': {'code': -32601, 'message': error}}))

    def close(self):
        self.connection.terminate()


def attached_parent(thread_id, db=None):
    db = db or sidebar.CODEX_HOME / 'state_5.sqlite'
    with closing(sqlite3.connect(Path(db).as_uri() + '?mode=ro', uri=True, timeout=4)) as conn:
        conn.execute('PRAGMA query_only=ON')
        row = conn.execute('SELECT attached_thread_parent_id FROM threads WHERE id = ?', (thread_id,)).fetchone()
    return row[0] if row else None


def codex_command(item):
    command = item.get('command') or ''
    if isinstance(command, list):
        command = ' '.join(command)
    match = re.fullmatch(r"(?:/usr)?/bin/(?:ba|z)?sh -lc '(.*)'", command, re.S)
    return match[1] if match else command


def codex_activity(item):
    kind = item.get('type')
    status = item.get('status')
    state = 'failed' if status in ('failed', 'declined') else 'done' if status in ('completed',) else 'running'
    if kind == 'commandExecution':
        if status == 'completed' and item.get('exitCode') not in (None, 0):
            state = 'failed'
        return 'Ran ' + short(codex_command(item), 120), state
    if kind == 'fileChange':
        return 'Tried to change files', 'failed' if state != 'running' else state
    if kind == 'mcpToolCall':
        return 'Used ' + short(f"{item.get('server', '')} · {item.get('tool', '')}"), state
    if kind == 'webSearch':
        return 'Searched the web: ' + short(item.get('query') or ''), 'done'
    return None


def run_codex(parent, side, question, control, client=None):
    client = client or CodexClient()
    texts, order = {}, []
    try:
        if side:
            if attached_parent(side) != parent['id']:
                raise SideChatError('This side chat no longer belongs to the conversation.')
            client.rpc('thread/resume', {'threadId': side, 'excludeTurns': True})
        else:
            forked = client.rpc('thread/fork', {'threadId': parent['id'], 'attachToSource': True, 'excludeTurns': True,
                                                'sandbox': 'read-only', 'approvalPolicy': 'never'})
            side = forked['thread']['id']
            client.rpc('thread/inject_items', {'threadId': side, 'items': [
                {'type': 'message', 'role': 'developer', 'content': [{'type': 'input_text', 'text': INSTRUCTIONS}]}]})
        emit({'event': 'session', 'id': side})
        if control.stopped.is_set():
            return {'status': 'interrupted', 'text': '', 'error': None}
        turn = client.rpc('turn/start', {'threadId': side, 'input': [{'type': 'text', 'text': question}]})['turn']['id']
        control.on_stop(lambda: client.rpc('turn/interrupt', {'threadId': side, 'turnId': turn}, timeout=15))
        deadline = time.monotonic() + TURN_LIMIT
        while True:
            try:
                message = client.events.get(timeout=max(1, deadline - time.monotonic()))
            except queue.Empty:
                raise SideChatError('The side chat took too long and was stopped.') from None
            method, params = message.get('method', ''), message.get('params') or {}
            if method == 'st/closed':
                raise SideChatError('The Codex connection ended before the answer finished.')
            if 'id' in message and method:
                # Approvals are off in the read-only fork; anything that still asks is declined.
                client.respond(message, 'Side chats are read-only.')
                continue
            if params.get('threadId') != side:
                continue
            if method == 'item/agentMessage/delta':
                key = params.get('itemId')
                if key not in texts:
                    texts[key] = ''
                    order.append(key)
                    if len(order) > 1:
                        emit({'event': 'text', 'delta': '\n\n'})
                texts[key] += params.get('delta', '')
                emit({'event': 'text', 'delta': params.get('delta', '')})
            elif method in ('item/started', 'item/completed'):
                item = params.get('item') or {}
                if item.get('type') == 'agentMessage' and method == 'item/completed':
                    key = item.get('id')
                    if key not in texts:
                        order.append(key)
                        if len(order) > 1:
                            emit({'event': 'text', 'delta': '\n\n'})
                        emit({'event': 'text', 'delta': item.get('text') or ''})
                    texts[key] = item.get('text') or texts.get(key, '')
                    continue
                activity = codex_activity(item)
                if activity:
                    emit({'event': 'activity', 'key': item.get('id'), 'label': activity[0], 'status': activity[1]})
            elif method == 'turn/completed':
                result = params.get('turn') or {}
                status = result.get('status')
                error = (result.get('error') or {}).get('message') if isinstance(result.get('error'), dict) else result.get('error')
                text = '\n\n'.join(texts[key] for key in order if texts.get(key))
                if status == 'interrupted' or control.stopped.is_set():
                    return {'status': 'interrupted', 'text': text, 'error': None}
                if status == 'failed':
                    return {'status': 'failed', 'text': text, 'error': error or 'Codex could not answer.'}
                return {'status': 'completed', 'text': text, 'error': None}
    finally:
        if side:
            try:
                client.rpc('thread/unsubscribe', {'threadId': side}, timeout=10)
            except Exception:
                pass
        client.close()


def remove_codex(parent, side, client=None):
    if attached_parent(side) != parent['id']:
        return
    client = client or CodexClient()
    try:
        client.rpc('thread/delete', {'threadId': side})
    finally:
        client.close()


# Claude --------------------------------------------------------------------

def claude_binary():
    return os.environ.get('ST_OVIS_CLAUDE_BIN') or shutil.which('claude') or str(Path.home() / '.local/bin/claude')


def claude_args(parent, side):
    return [claude_binary(), '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
            '--tools', 'Read,Grep,Glob', '--strict-mcp-config', '--settings', json.dumps({'disableAllHooks': True}),
            '--append-system-prompt', INSTRUCTIONS, '--resume', side or parent['id'], *([] if side else ['--fork-session'])]


def claude_activity(block):
    name, data = block.get('name', ''), block.get('input') or {}
    if name == 'Read':
        return 'Read ' + short(data.get('file_path', ''), 120)
    if name == 'Grep':
        return 'Searched for ' + short(data.get('pattern', ''), 80) + (' in ' + short(data['path'], 60) if data.get('path') else '')
    if name == 'Glob':
        return 'Listed ' + short(data.get('pattern', ''), 100)
    return 'Used ' + short(name)


def stop_process(process):
    if process.poll() is None:
        try:
            process.send_signal(signal.SIGINT)
            process.wait(5)
        except (OSError, subprocess.TimeoutExpired):
            process.kill()


def run_claude(parent, side, question, control, popen=subprocess.Popen):
    if not os.access(claude_binary(), os.X_OK):
        raise SideChatError('Claude Code is not installed on this server.')
    env = {**os.environ, 'CLAUDE_CONFIG_DIR': parent['store']}
    process = popen(claude_args(parent, side), cwd=parent['cwd'], env=env, stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
    errors = []
    threading.Thread(target=lambda: errors.append(process.stderr.read()[-4000:]), daemon=True).start()
    control.on_stop(lambda: stop_process(process))
    timer = threading.Timer(TURN_LIMIT, lambda: stop_process(process))
    timer.daemon = True
    timer.start()
    process.stdin.write(question)
    process.stdin.close()
    texts, result, session, streamed = [], None, side, False
    try:
        for line in process.stdout:
            try:
                value = json.loads(line)
            except ValueError:
                continue
            kind = value.get('type')
            if kind == 'system' and value.get('subtype') == 'init' and value.get('session_id'):
                session = value['session_id']
                emit({'event': 'session', 'id': session})
            elif kind == 'stream_event':
                event = value.get('event') or {}
                delta = event.get('delta') or {}
                if event.get('type') == 'content_block_start' and (event.get('content_block') or {}).get('type') == 'text' and texts:
                    emit({'event': 'text', 'delta': '\n\n'})
                if event.get('type') == 'content_block_delta' and delta.get('type') == 'text_delta':
                    streamed = True
                    emit({'event': 'text', 'delta': delta.get('text', '')})
            elif kind == 'assistant':
                for block in (value.get('message') or {}).get('content') or []:
                    if block.get('type') == 'text' and block.get('text'):
                        if not streamed:
                            emit({'event': 'text', 'delta': ('\n\n' if texts else '') + block['text']})
                        texts.append(block['text'])
                    elif block.get('type') == 'tool_use':
                        emit({'event': 'activity', 'key': block.get('id'), 'label': claude_activity(block), 'status': 'running'})
                streamed = False
            elif kind == 'user':
                content = (value.get('message') or {}).get('content')
                for block in content if isinstance(content, list) else []:
                    if block.get('type') == 'tool_result':
                        emit({'event': 'activity', 'key': block.get('tool_use_id'),
                              'status': 'failed' if block.get('is_error') else 'done'})
            elif kind == 'result':
                result = value
        process.wait()
    finally:
        timer.cancel()
        stop_process(process)
    text = '\n\n'.join(texts)
    if control.stopped.is_set():
        return {'status': 'interrupted', 'text': text, 'error': None}
    if not result:
        detail = short((errors[0] if errors else '').strip().splitlines()[-1] if errors and errors[0].strip() else '', 300)
        return {'status': 'failed', 'text': text, 'error': detail or 'Claude ended without an answer.'}
    if result.get('is_error'):
        return {'status': 'failed', 'text': text, 'error': short(result.get('result') or 'Claude could not answer.', 600)}
    return {'status': 'completed', 'text': text or (result.get('result') or ''), 'error': None}


def remove_claude(parent, side):
    root = (Path(parent['store']) / 'projects').resolve()
    for path in root.glob('*/' + side + '.jsonl'):
        if path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(root):
            path.unlink()


# Antigravity -----------------------------------------------------------------

def sandbox_root():
    state = Path(os.environ.get('OVIS_STATE_DIR', str(Path.home() / '.local/state/medo-ovis')))
    return state / 'side-chats' / 'tmp'


def agy_command(parent, scratch):
    """The ACP server with every path read-only except Antigravity's store and a private temp folder."""
    bwrap = shutil.which('bwrap')
    if not bwrap:
        raise SideChatError('Antigravity side chats need bubblewrap (bwrap) to keep the project read-only.')
    store = str(Path(parent['store']).resolve())
    return [bwrap, '--die-with-parent', '--new-session', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
            '--bind', store, store, '--bind', str(scratch), str(scratch), '--setenv', 'TMPDIR', str(scratch),
            '--chdir', parent['cwd'], '--', agy_sessions.binary(),
            # The account's command allowlist does not apply here: every command asks, and is declined.
            '--settings', json.dumps({'permissions': {'allow': []}}), 'acp']


class AcpClient:
    def __init__(self, process):
        self.process = process
        self.pending = {}
        self.updates = queue.Queue()
        self.requests = queue.Queue()
        self.next_id = 0
        self.lock = threading.Lock()
        self.write_lock = threading.Lock()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        try:
            for line in self.process.stdout:
                try:
                    message = json.loads(line)
                except ValueError:
                    continue
                if 'method' in message and 'id' in message:
                    self.requests.put(message)
                elif 'method' in message:
                    self.updates.put(message)
                else:
                    with self.lock:
                        reply = self.pending.get(message.get('id'))
                    if reply is not None:
                        reply.put(message)
        except (OSError, ValueError):
            pass
        finally:
            self.updates.put({'method': 'st/closed'})
            with self.lock:
                for reply in self.pending.values():
                    reply.put({'error': {'message': 'Antigravity ended.'}})

    def write(self, value):
        with self.write_lock:
            self.process.stdin.write(json.dumps({'jsonrpc': '2.0', **value}) + '\n')
            self.process.stdin.flush()

    def start(self, method, params):
        with self.lock:
            self.next_id += 1
            number = self.next_id
            reply = self.pending[number] = queue.Queue()
        self.write({'id': number, 'method': method, 'params': params})
        return number, reply

    def rpc(self, method, params, timeout=120):
        number, reply = self.start(method, params)
        try:
            result = reply.get(timeout=timeout)
        except queue.Empty:
            raise SideChatError('Antigravity did not reply in time.') from None
        finally:
            with self.lock:
                self.pending.pop(number, None)
        if 'error' in result:
            raise SideChatError(result['error'].get('message') or 'Antigravity could not complete the request.')
        return result['result']


def agy_activity_label(update):
    title = short(update.get('title') or update.get('name') or 'tool', 120)
    kind = update.get('kind')
    return {'read': 'Read ', 'search': 'Searched ', 'execute': 'Command ', 'edit': 'Edit ', 'delete': 'Delete ',
            'move': 'Move ', 'fetch': 'Fetched '}.get(kind, '') + title


AGY_INSTRUCTIONS = INSTRUCTIONS + (
    '\nTerminal commands are unavailable in this side chat and are declined. Use your file listing, file reading '
    'and search tools instead.'
)
AGY_CONTINUE = ('S.T. declined that command: terminal commands are unavailable in this side chat. Continue without '
                'them, using your file listing, file reading and search tools, and answer my last question.')
AGY_CONTINUATIONS = 2


def agy_prompt(client, side, text, control, errors, deadline):
    """One ACP turn: (stop reason, answer text, declined labels). Every permission request is declined."""
    number, reply = client.start('session/prompt', {'sessionId': side, 'prompt': [{'type': 'text', 'text': text}]})
    chunks, declined, refused = [], [], set()
    result = None
    try:
        while result is None:
            if time.monotonic() > deadline:
                control.stop()
                raise SideChatError('The side chat took too long and was stopped.')
            while True:
                try:
                    request = client.requests.get_nowait()
                except queue.Empty:
                    break
                if request['method'] == 'session/request_permission':
                    call = (request.get('params') or {}).get('toolCall') or {}
                    options = (request.get('params') or {}).get('options') or []
                    reject = next((o for o in options if o.get('kind') == 'reject_once'), None) or next((o for o in options if str(o.get('kind', '')).startswith('reject')), None)
                    outcome = {'outcome': 'selected', 'optionId': reject['optionId']} if reject else {'outcome': 'cancelled'}
                    client.write({'id': request['id'], 'result': {'outcome': outcome}})
                    declined.append(agy_activity_label(call))
                    refused.add(call.get('toolCallId'))
                    emit({'event': 'activity', 'key': call.get('toolCallId'), 'label': agy_activity_label(call), 'status': 'declined'})
                else:
                    client.write({'id': request['id'], 'error': {'code': -32601, 'message': 'Side chats cannot do that.'}})
            try:
                result = reply.get(timeout=0.2)
            except queue.Empty:
                pass
            while True:
                try:
                    message = client.updates.get_nowait()
                except queue.Empty:
                    break
                if message.get('method') == 'st/closed' and result is None:
                    try:
                        result = reply.get(timeout=1)
                    except queue.Empty:
                        detail = short((errors[0] if errors else '').strip().splitlines()[-1] if errors and errors[0].strip() else '', 300)
                        raise SideChatError(detail or 'Antigravity ended before the answer finished.') from None
                update = (message.get('params') or {}).get('update') or {}
                kind = update.get('sessionUpdate')
                if kind == 'agent_message_chunk':
                    chunk = (update.get('content') or {}).get('text') or ''
                    chunks.append(chunk)
                    emit({'event': 'text', 'delta': chunk})
                elif kind in ('tool_call', 'tool_call_update') and update.get('toolCallId') not in refused:
                    state = {'completed': 'done', 'failed': 'failed'}.get(update.get('status'), 'running')
                    if update.get('toolCallId') and not (state == 'running' and kind == 'tool_call_update'):
                        emit({'event': 'activity', 'key': update['toolCallId'], 'label': agy_activity_label(update), 'status': state})
    finally:
        with client.lock:
            client.pending.pop(number, None)
    if 'error' in result:
        raise SideChatError(result['error'].get('message') or 'Antigravity could not answer.')
    return (result.get('result') or {}).get('stopReason'), ''.join(chunks), declined


def run_agy(parent, side, question, control, popen=subprocess.Popen, command=agy_command):
    if not os.access(agy_sessions.binary(), os.X_OK):
        raise SideChatError('Antigravity CLI is not installed on this server.')
    root = sandbox_root()
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    scratch = Path(tempfile.mkdtemp(prefix='agy-', dir=root))
    env = {**os.environ, 'ANTIGRAVITY_APP_DATA_DIR': parent['store']}
    process = popen(command(parent, scratch), cwd=parent['cwd'], env=env, stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
    errors = []
    threading.Thread(target=lambda: errors.append(process.stderr.read()[-4000:]), daemon=True).start()
    client = AcpClient(process)
    meta = {'antigravity': {'systemPrompt': {'append': AGY_INSTRUCTIONS}}}
    try:
        client.rpc('initialize', {'protocolVersion': 1, 'clientCapabilities': {'fs': {'readTextFile': False, 'writeTextFile': False}, 'terminal': False},
                                  'clientInfo': {'name': 'st-side-chat', 'version': '1.0.0'}}, timeout=60)
        if side:
            client.rpc('session/resume', {'sessionId': side, 'cwd': parent['cwd'], 'mcpServers': [], '_meta': meta})
        else:
            side = client.rpc('session/fork', {'sessionId': parent['id'], 'cwd': parent['cwd'], 'mcpServers': [], '_meta': meta})['sessionId']
        emit({'event': 'session', 'id': side})
        if control.stopped.is_set():
            return {'status': 'interrupted', 'text': '', 'error': None}
        control.on_stop(lambda: client.write({'method': 'session/cancel', 'params': {'sessionId': side}}))
        deadline = time.monotonic() + TURN_LIMIT
        answers, text, declined = [], question, []
        for attempt in range(AGY_CONTINUATIONS + 1):
            stop, answer, refused = agy_prompt(client, side, text, control, errors, deadline)
            declined += refused
            if answer.strip():
                answers.append(answer.strip())
            # Antigravity ends its turn when a step is declined; continue it with the reason.
            if stop == 'cancelled' or control.stopped.is_set() or not refused or answer.strip() or attempt == AGY_CONTINUATIONS:
                break
            emit({'event': 'activity', 'key': f'continue-{attempt}', 'label': 'Asked Antigravity to continue without commands', 'status': 'done'})
            text = AGY_CONTINUE
        answer = '\n\n'.join(answers)
        if stop == 'cancelled' or control.stopped.is_set():
            return {'status': 'interrupted', 'text': answer, 'error': None}
        if not answer and declined:
            return {'status': 'failed', 'text': '', 'error': 'Antigravity stopped after S.T. declined ' + declined[-1]
                    + '. Side chats are read-only; ask it to read files instead of running commands.'}
        return {'status': 'completed', 'text': answer, 'error': None}
    finally:
        try:
            process.stdin.close()
        except OSError:
            pass
        stop_process(process)
        shutil.rmtree(scratch, ignore_errors=True)


def remove_agy(parent, side):
    env = {**os.environ, 'ANTIGRAVITY_APP_DATA_DIR': parent['store']}
    subprocess.run([agy_sessions.binary(), 'conversations', 'clean', '--yes', side], env=env, cwd=str(Path.home()),
                   stdin=subprocess.DEVNULL, capture_output=True, timeout=60)
    brain = (Path(parent['store']) / 'brain').resolve()
    folder = brain / side
    if folder.is_dir() and not folder.is_symlink() and folder.resolve().parent == brain:
        shutil.rmtree(folder, ignore_errors=True)


# Entry ---------------------------------------------------------------------

RUNNERS = {'codex': run_codex, 'claude': run_claude, 'agy': run_agy}
REMOVERS = {'codex': remove_codex, 'claude': remove_claude, 'agy': remove_agy}


def handle(request, control):
    parent = parent_of(request.get('chatId'))
    side = request.get('side')
    if side is not None and (not isinstance(side, str) or not UUID.fullmatch(side)):
        raise SideChatError('Choose a side chat.')
    if request.get('mode') == 'remove':
        if side:
            REMOVERS[parent['provider']](parent, side)
        emit({'event': 'done', 'status': 'completed', 'text': '', 'error': None})
        return
    question = request.get('question')
    if not isinstance(question, str) or not question.strip() or len(question) > MAX_QUESTION:
        raise SideChatError('Ask a question of up to 20,000 characters.')
    check_cwd(parent)
    result = RUNNERS[parent['provider']](parent, side, question.strip(), control)
    emit({'event': 'done', **result})


def main():
    line = sys.stdin.readline(MAX_QUESTION * 4 + 4096)
    control = Control(sys.stdin)
    try:
        request = json.loads(line)
        if not isinstance(request, dict):
            raise SideChatError('Invalid side chat request.')
        handle(request, control)
    except SideChatError as error:
        emit({'event': 'done', 'status': 'failed', 'text': '', 'error': str(error)})
    except Exception as error:  # surfaced to the owner's own page, never to another user
        emit({'event': 'done', 'status': 'failed', 'text': '', 'error': short(f'{type(error).__name__}: {error}', 400)})


if __name__ == '__main__':
    main()
