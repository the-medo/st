import json
import os
from pathlib import Path
import queue
import sys
import tempfile
import textwrap
import threading
import unittest
from unittest.mock import patch

from integrations.ovis.bridge import side_chats

PARENT = '01a257c1-d22f-7a83-acc9-8b52773dcd2b'
SIDE = '01a257c1-dcf0-7be2-973f-9ca77a47440e'


class FakeDaemon:
    """The Codex control socket as the side chat sees it: written requests, iterated replies."""

    def __init__(self, notifications=(), hold=False):
        self.out = queue.Queue()
        self.requests = []
        self.notifications = list(notifications)
        self.hold = hold
        self.closed = False

    def write(self, line):
        message = json.loads(line)
        self.requests.append(message)
        method, number = message.get('method'), message.get('id')
        if number is None or method is None:
            return
        result = {'initialize': {}, 'thread/fork': {'thread': {'id': SIDE}}, 'thread/resume': {'thread': {'id': SIDE}},
                  'thread/inject_items': {}, 'turn/start': {'turn': {'id': 'turn-1'}}, 'thread/unsubscribe': {},
                  'turn/interrupt': {}, 'thread/delete': {}}[method]
        self.out.put(json.dumps({'id': number, 'result': result}))
        if method == 'turn/start' and not self.hold:
            for note in self.notifications:
                self.out.put(json.dumps(note))
        if method == 'turn/interrupt':
            self.out.put(json.dumps({'method': 'turn/completed', 'params': {'threadId': SIDE, 'turn': {'id': 'turn-1', 'status': 'interrupted'}}}))

    def __iter__(self):
        while True:
            line = self.out.get()
            if line is None:
                return
            yield line

    def terminate(self):
        self.closed = True
        self.out.put(None)

    def sent(self, method):
        return [m['params'] for m in self.requests if m.get('method') == method]


class Collected:
    def __init__(self):
        self.events = []

    def __call__(self, value):
        self.events.append(value)

    def of(self, kind):
        return [e for e in self.events if e['event'] == kind]


def control(stopped=False):
    value = side_chats.Control(iter(()) if stopped else _Blocking())
    return value


class _Blocking:
    """A stdin that stays open until the test ends."""

    def __init__(self):
        self.done = threading.Event()

    def __iter__(self):
        self.done.wait(30)
        return iter(())


class CodexSideChatTests(unittest.TestCase):
    def setUp(self):
        self.emitted = Collected()
        patcher = patch.object(side_chats, 'emit', self.emitted)
        patcher.start()
        self.addCleanup(patcher.stop)

    def note(self, method, **params):
        return {'method': method, 'params': {'threadId': SIDE, **params}}

    def test_new_side_chat_forks_attached_read_only_and_marks_the_boundary(self):
        daemon = FakeDaemon([
            self.note('item/agentMessage/delta', itemId='a', delta='Checking. '),
            self.note('item/completed', item={'id': 'cmd', 'type': 'commandExecution', 'command': "/bin/bash -lc 'ls -la'", 'status': 'completed', 'exitCode': 0}),
            self.note('item/agentMessage/delta', itemId='b', delta='The codeword is MANGO-7.'),
            {'method': 'item/agentMessage/delta', 'params': {'threadId': PARENT, 'itemId': 'x', 'delta': 'main thread'}},
            self.note('turn/completed', turn={'id': 'turn-1', 'status': 'completed'}),
        ])
        result = side_chats.run_codex({'provider': 'codex', 'id': PARENT, 'cwd': '/tmp'}, None, 'What codeword?', control(),
                                      client=side_chats.CodexClient(daemon))
        fork = daemon.sent('thread/fork')[0]
        self.assertEqual(fork, {'threadId': PARENT, 'attachToSource': True, 'excludeTurns': True, 'sandbox': 'read-only', 'approvalPolicy': 'never'})
        boundary = daemon.sent('thread/inject_items')[0]
        self.assertEqual(boundary['threadId'], SIDE)
        self.assertEqual(boundary['items'][0]['role'], 'developer')
        self.assertIn('reference context only', boundary['items'][0]['content'][0]['text'])
        self.assertEqual(daemon.sent('turn/start')[0], {'threadId': SIDE, 'input': [{'type': 'text', 'text': 'What codeword?'}]})
        self.assertFalse(any(p.get('threadId') == PARENT for p in daemon.sent('turn/start')), 'never writes to the parent')
        self.assertEqual(result, {'status': 'completed', 'text': 'Checking. \n\nThe codeword is MANGO-7.', 'error': None})
        self.assertEqual(self.emitted.of('session'), [{'event': 'session', 'id': SIDE}])
        self.assertEqual(''.join(e['delta'] for e in self.emitted.of('text')), 'Checking. \n\nThe codeword is MANGO-7.')
        self.assertEqual(self.emitted.of('activity'), [{'event': 'activity', 'key': 'cmd', 'label': 'Ran ls -la', 'status': 'done'}])
        self.assertEqual(daemon.sent('thread/unsubscribe'), [{'threadId': SIDE}])
        self.assertTrue(daemon.closed)

    def test_follow_up_resumes_only_a_fork_attached_to_this_conversation(self):
        daemon = FakeDaemon([self.note('turn/completed', turn={'id': 'turn-1', 'status': 'completed'})])
        with patch.object(side_chats, 'attached_parent', return_value=PARENT):
            side_chats.run_codex({'provider': 'codex', 'id': PARENT, 'cwd': '/tmp'}, SIDE, 'And?', control(), client=side_chats.CodexClient(daemon))
        self.assertEqual(daemon.sent('thread/resume'), [{'threadId': SIDE, 'excludeTurns': True}])
        self.assertEqual(daemon.sent('thread/fork'), [])
        with patch.object(side_chats, 'attached_parent', return_value='another'):
            with self.assertRaises(side_chats.SideChatError):
                side_chats.run_codex({'provider': 'codex', 'id': PARENT, 'cwd': '/tmp'}, SIDE, 'And?', control(),
                                     client=side_chats.CodexClient(FakeDaemon()))

    def test_stop_interrupts_the_side_turn(self):
        daemon = FakeDaemon(hold=True)
        running = control()
        threading.Timer(0.3, running.stop).start()
        result = side_chats.run_codex({'provider': 'codex', 'id': PARENT, 'cwd': '/tmp'}, None, 'Long?', running, client=side_chats.CodexClient(daemon))
        self.assertEqual(daemon.sent('turn/interrupt'), [{'threadId': SIDE, 'turnId': 'turn-1'}])
        self.assertEqual(result['status'], 'interrupted')

    def test_server_requests_are_declined(self):
        daemon = FakeDaemon([{'id': 99, 'method': 'item/commandExecution/requestApproval', 'params': {'threadId': SIDE}},
                             self.note('turn/completed', turn={'id': 'turn-1', 'status': 'completed'})])
        side_chats.run_codex({'provider': 'codex', 'id': PARENT, 'cwd': '/tmp'}, None, 'Q', control(), client=side_chats.CodexClient(daemon))
        self.assertIn({'id': 99, 'error': {'code': -32601, 'message': 'Side chats are read-only.'}}, daemon.requests)

    def test_remove_deletes_only_an_attached_fork(self):
        daemon = FakeDaemon()
        with patch.object(side_chats, 'attached_parent', return_value=PARENT):
            side_chats.remove_codex({'id': PARENT}, SIDE, client=side_chats.CodexClient(daemon))
        self.assertEqual(daemon.sent('thread/delete'), [{'threadId': SIDE}])
        other = FakeDaemon()
        with patch.object(side_chats, 'attached_parent', return_value=None):
            side_chats.remove_codex({'id': PARENT}, SIDE, client=side_chats.CodexClient(other))
        self.assertEqual(other.sent('thread/delete'), [])
        other.terminate()


FAKE_CLAUDE = textwrap.dedent('''\
    #!{python}
    import json, os, sys
    question = sys.stdin.read()
    with open(os.environ['FAKE_RECORD'], 'w') as record:
        json.dump({{'args': sys.argv[1:], 'cwd': os.getcwd(), 'config': os.environ.get('CLAUDE_CONFIG_DIR'), 'question': question}}, record)
    fork = '--fork-session' in sys.argv
    session = 'f0000000-0000-4000-8000-000000000001' if fork else sys.argv[sys.argv.index('--resume') + 1]
    def out(value): print(json.dumps(value), flush=True)
    out({{'type': 'system', 'subtype': 'init', 'session_id': session}})
    out({{'type': 'assistant', 'message': {{'content': [{{'type': 'tool_use', 'id': 't1', 'name': 'Read', 'input': {{'file_path': '/repo/a.ts'}}}}]}}}})
    out({{'type': 'user', 'message': {{'content': [{{'type': 'tool_result', 'tool_use_id': 't1', 'content': 'x'}}]}}}})
    out({{'type': 'stream_event', 'event': {{'type': 'content_block_start', 'content_block': {{'type': 'text', 'text': ''}}}}}})
    out({{'type': 'stream_event', 'event': {{'type': 'content_block_delta', 'delta': {{'type': 'text_delta', 'text': 'It is '}}}}}})
    out({{'type': 'stream_event', 'event': {{'type': 'content_block_delta', 'delta': {{'type': 'text_delta', 'text': 'PINEAPPLE.'}}}}}})
    out({{'type': 'assistant', 'message': {{'content': [{{'type': 'text', 'text': 'It is PINEAPPLE.'}}]}}}})
    out({{'type': 'result', 'subtype': 'success', 'is_error': False, 'result': 'It is PINEAPPLE.', 'session_id': session}})
''')


class ClaudeSideChatTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.binary = root / 'claude'
        self.binary.write_text(FAKE_CLAUDE.format(python=sys.executable))
        self.binary.chmod(0o755)
        self.record = root / 'record.json'
        self.cwd = root / 'project'
        self.cwd.mkdir()
        self.parent = {'provider': 'claude', 'id': PARENT, 'cwd': str(self.cwd), 'store': str(root / 'claude-store')}
        self.emitted = Collected()
        for patcher in (patch.object(side_chats, 'emit', self.emitted),
                        patch.dict(os.environ, {'ST_OVIS_CLAUDE_BIN': str(self.binary), 'FAKE_RECORD': str(self.record)})):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_first_question_forks_with_read_tools_only(self):
        result = side_chats.run_claude(self.parent, None, 'Which codeword?', control())
        record = json.loads(self.record.read_text())
        args = record['args']
        self.assertIn('--fork-session', args)
        self.assertEqual(args[args.index('--resume') + 1], PARENT)
        self.assertEqual(args[args.index('--tools') + 1], 'Read,Grep,Glob')
        self.assertIn('--strict-mcp-config', args)
        self.assertEqual(json.loads(args[args.index('--settings') + 1]), {'disableAllHooks': True})
        self.assertIn('reference context only', args[args.index('--append-system-prompt') + 1])
        self.assertEqual((record['cwd'], record['config'], record['question']), (str(self.cwd), self.parent['store'], 'Which codeword?'))
        self.assertEqual(result, {'status': 'completed', 'text': 'It is PINEAPPLE.', 'error': None})
        self.assertEqual(self.emitted.of('session'), [{'event': 'session', 'id': 'f0000000-0000-4000-8000-000000000001'}])
        self.assertEqual(''.join(e['delta'] for e in self.emitted.of('text')), 'It is PINEAPPLE.')
        self.assertEqual([(e['label'] if 'label' in e else None, e['status']) for e in self.emitted.of('activity')],
                         [('Read /repo/a.ts', 'running'), (None, 'done')])

    def test_follow_up_resumes_the_fork_itself(self):
        side_chats.run_claude(self.parent, SIDE, 'And?', control())
        args = json.loads(self.record.read_text())['args']
        self.assertNotIn('--fork-session', args)
        self.assertEqual(args[args.index('--resume') + 1], SIDE)

    def test_remove_deletes_only_the_fork_transcript(self):
        projects = Path(self.parent['store']) / 'projects' / '-project'
        projects.mkdir(parents=True)
        (projects / (SIDE + '.jsonl')).write_text('{}')
        (projects / (PARENT + '.jsonl')).write_text('{}')
        side_chats.remove_claude(self.parent, SIDE)
        self.assertEqual(sorted(p.name for p in projects.iterdir()), [PARENT + '.jsonl'])


FAKE_ACP = textwrap.dedent('''\
    import json, os, sys
    log = open(os.environ['FAKE_RECORD'], 'a')
    def out(value): print(json.dumps({'jsonrpc': '2.0', **value}), flush=True)
    for line in sys.stdin:
        message = json.loads(line)
        log.write(json.dumps(message) + '\\n'); log.flush()
        method = message.get('method')
        if method == 'initialize': out({'id': message['id'], 'result': {'protocolVersion': 1}})
        elif method == 'session/fork': out({'id': message['id'], 'result': {'sessionId': 'a0000000-0000-4000-8000-000000000002'}})
        elif method == 'session/resume': out({'id': message['id'], 'result': {}})
        elif method == 'session/prompt':
            session = message['params']['sessionId']
            prompt = message['id']
            out({'method': 'session/update', 'params': {'sessionId': session, 'update': {'sessionUpdate': 'tool_call', 'toolCallId': 'r1', 'title': 'File a.ts', 'kind': 'read', 'status': 'in_progress'}}})
            out({'method': 'session/update', 'params': {'sessionId': session, 'update': {'sessionUpdate': 'tool_call_update', 'toolCallId': 'r1', 'title': 'File a.ts', 'kind': 'read', 'status': 'completed'}}})
            out({'id': 500, 'method': 'session/request_permission', 'params': {'sessionId': session, 'toolCall': {'toolCallId': 'c1', 'title': 'rm -rf build', 'kind': 'execute'},
                 'options': [{'optionId': 'yes', 'kind': 'allow_once'}, {'optionId': 'no', 'kind': 'reject_once'}]}})
            answer = json.loads(sys.stdin.readline())
            log.write(json.dumps(answer) + '\\n'); log.flush()
            out({'method': 'session/update', 'params': {'sessionId': session, 'update': {'sessionUpdate': 'tool_call_update', 'toolCallId': 'c1', 'title': 'rm -rf build', 'kind': 'execute', 'status': 'failed'}}})
            if os.environ.get('FAKE_MODE') == 'stop-after-decline' and 'S.T. declined' not in message['params']['prompt'][0]['text']:
                out({'id': prompt, 'result': {'stopReason': 'end_turn'}})
                continue
            out({'method': 'session/update', 'params': {'sessionId': session, 'update': {'sessionUpdate': 'agent_message_chunk', 'content': {'type': 'text', 'text': 'KIWI-9'}}}})
            out({'id': prompt, 'result': {'stopReason': 'end_turn'}})
''')


class AgySideChatTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.server = root / 'acp.py'
        self.server.write_text(FAKE_ACP)
        self.record = root / 'record.jsonl'
        self.cwd = root / 'project'
        self.cwd.mkdir()
        self.parent = {'provider': 'agy', 'id': PARENT, 'cwd': str(self.cwd), 'store': str(root / 'agy-store')}
        self.emitted = Collected()
        for patcher in (patch.object(side_chats, 'emit', self.emitted),
                        patch.dict(os.environ, {'ST_OVIS_AGY_BIN': sys.executable, 'FAKE_RECORD': str(self.record), 'OVIS_STATE_DIR': str(root / 'state')})):
            patcher.start()
            self.addCleanup(patcher.stop)

    def messages(self):
        return [json.loads(line) for line in self.record.read_text().splitlines()]

    def test_fork_with_side_instructions_and_declined_commands(self):
        result = side_chats.run_agy(self.parent, None, 'Codeword?', control(), command=lambda parent, scratch: [sys.executable, str(self.server)])
        sent = self.messages()
        fork = next(m for m in sent if m.get('method') == 'session/fork')['params']
        self.assertEqual((fork['sessionId'], fork['cwd'], fork['mcpServers']), (PARENT, str(self.cwd), []))
        self.assertIn('reference context only', fork['_meta']['antigravity']['systemPrompt']['append'])
        prompt = next(m for m in sent if m.get('method') == 'session/prompt')['params']
        self.assertEqual(prompt, {'sessionId': 'a0000000-0000-4000-8000-000000000002', 'prompt': [{'type': 'text', 'text': 'Codeword?'}]})
        self.assertIn({'jsonrpc': '2.0', 'id': 500, 'result': {'outcome': {'outcome': 'selected', 'optionId': 'no'}}}, sent)
        self.assertEqual(result, {'status': 'completed', 'text': 'KIWI-9', 'error': None})
        self.assertEqual([(e['label'], e['status']) for e in self.emitted.of('activity')],
                         [('Read File a.ts', 'running'), ('Read File a.ts', 'done'), ('Command rm -rf build', 'declined')])
        self.assertEqual(list((Path(os.environ['OVIS_STATE_DIR']) / 'side-chats' / 'tmp').iterdir()), [], 'private temp folder removed')

    def test_a_turn_ended_by_a_declined_command_is_continued_without_commands(self):
        with patch.dict(os.environ, {'FAKE_MODE': 'stop-after-decline'}):
            result = side_chats.run_agy(self.parent, None, 'Codeword?', control(), command=lambda parent, scratch: [sys.executable, str(self.server)])
        prompts = [m['params']['prompt'][0]['text'] for m in self.messages() if m.get('method') == 'session/prompt']
        self.assertEqual(prompts[0], 'Codeword?')
        self.assertIn('terminal commands are unavailable', prompts[1])
        self.assertEqual(result, {'status': 'completed', 'text': 'KIWI-9', 'error': None})
        self.assertIn(('Asked Antigravity to continue without commands', 'done'), [(e['label'], e['status']) for e in self.emitted.of('activity')])

    def test_follow_up_resumes_the_fork(self):
        side_chats.run_agy(self.parent, SIDE, 'And?', control(), command=lambda parent, scratch: [sys.executable, str(self.server)])
        sent = self.messages()
        self.assertEqual(next(m for m in sent if m.get('method') == 'session/resume')['params']['sessionId'], SIDE)
        self.assertFalse(any(m.get('method') == 'session/fork' for m in sent))

    def test_sandbox_keeps_everything_but_the_store_read_only(self):
        with patch.object(side_chats.shutil, 'which', return_value='/usr/bin/bwrap'):
            command = side_chats.agy_command(self.parent, Path('/state/tmp/agy-1'))
        self.assertEqual(command[:2], ['/usr/bin/bwrap', '--die-with-parent'])
        self.assertIn(['--ro-bind', '/', '/'], [command[i:i + 3] for i in range(len(command))])
        store = str(Path(self.parent['store']).resolve())
        binds = [command[i + 1] for i, word in enumerate(command) if word == '--bind']
        self.assertEqual(binds, [store, '/state/tmp/agy-1'])
        self.assertEqual(command[command.index('--chdir') + 1], str(self.cwd))
        self.assertEqual(json.loads(command[command.index('--settings') + 1]), {'permissions': {'allow': []}})
        self.assertEqual(command[-1], 'acp')
        with patch.object(side_chats.shutil, 'which', return_value=None):
            with self.assertRaises(side_chats.SideChatError):
                side_chats.agy_command(self.parent, Path('/state/tmp/agy-1'))


class RequestTests(unittest.TestCase):
    def test_unknown_conversations_and_bad_side_ids_are_refused(self):
        with tempfile.TemporaryDirectory() as root, patch.object(side_chats.sidebar, 'ROOT', Path(root)):
            for chat in ('claude:' + PARENT, 'agy:' + PARENT, 'claude:../x', 42, 'x'):
                with self.assertRaises(side_chats.SideChatError):
                    side_chats.parent_of(chat)
        with patch.object(side_chats, 'parent_of', return_value={'provider': 'codex', 'id': PARENT, 'cwd': '/'}):
            with self.assertRaises(side_chats.SideChatError):
                side_chats.handle({'chatId': PARENT, 'side': '../../etc', 'question': 'q'}, control())
            with self.assertRaises(side_chats.SideChatError):
                side_chats.handle({'chatId': PARENT, 'side': None, 'question': ' '}, control())

    def test_assistant_conversations_have_no_side_chats(self):
        row = {'id': PARENT, 'cwd': '/', 'history_mode': 'paginated'}
        with patch.object(side_chats.sidebar, 'checked_thread', return_value=(row, {'unavailable': None})), \
             patch.object(side_chats.assistant, 'owns', return_value=True):
            with self.assertRaises(side_chats.SideChatError):
                side_chats.parent_of(PARENT)
        with patch.object(side_chats.sidebar, 'checked_thread', return_value=(row, {'unavailable': None})), \
             patch.object(side_chats.assistant, 'owns', return_value=False):
            self.assertEqual(side_chats.parent_of(PARENT), {'provider': 'codex', 'id': PARENT, 'cwd': '/'})


if __name__ == '__main__':
    unittest.main()
