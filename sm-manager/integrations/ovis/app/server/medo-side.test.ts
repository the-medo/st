import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleMedoRequest } from './medo.ts';
import { SideChats, type SideEvent, type SideRequest, type SideRunner } from './medo-side.ts';

const CODEX = '01a257c1-d22f-7a83-acc9-8b52773dcd2b';
const CLAUDE = 'claude:3b6e38ec-fdfc-432a-8495-18298acda5ab';
const FORK = '652b298b-bf58-4ff5-b310-9ee3b35c2054';
const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function scripted(script: (request: SideRequest, emit: (event: SideEvent) => void, stopped: () => boolean) => Promise<void> | void) {
  const requests: SideRequest[] = [];
  const runner: SideRunner = (request, onEvent) => {
    requests.push(request);
    let stopped = false;
    const done = Promise.resolve().then(() => script(request, onEvent, () => stopped));
    return { stop: () => { stopped = true; }, done };
  };
  return { runner, requests };
}

function store(runner: SideRunner) {
  const directory = mkdtempSync(join(tmpdir(), 'medo-side-'));
  directories.push(directory);
  return { chats: new SideChats(join(directory, 'side-chats'), runner), dir: join(directory, 'side-chats') };
}

test('a first question forks once; follow-ups resume the same provider fork', async () => {
  const { runner, requests } = scripted((request, emit) => {
    if (!request.side) emit({ event: 'session', id: FORK });
    emit({ event: 'activity', key: 't1', label: 'Read src/app.ts', status: 'running' });
    emit({ event: 'text', delta: 'It is ' });
    emit({ event: 'activity', key: 't1', status: 'done' });
    emit({ event: 'text', delta: 'PINEAPPLE.' });
    emit({ event: 'done', status: 'completed', text: 'It is PINEAPPLE.' });
  });
  const { chats, dir } = store(runner);
  const first = chats.ask(CLAUDE, null, '  Which codeword did I give you?\nAnd why?  ');
  expect(first).toMatchObject({ chatId: CLAUDE, provider: 'claude', title: 'Which codeword did I give you?', running: true });
  await chats.settled();
  const done = chats.get(first.id)!;
  expect(done.running).toBe(false);
  expect(done.exchanges[0]).toMatchObject({ question: 'Which codeword did I give you?\nAnd why?', answer: 'It is PINEAPPLE.', status: 'completed', error: null,
    activity: [{ key: 't1', label: 'Read src/app.ts', status: 'done' }] });
  chats.ask(CLAUDE, first.id, 'And again?');
  await chats.settled();
  expect(requests.map((request) => request.side)).toEqual([null, FORK]);
  expect(requests[1]).toEqual({ chatId: CLAUDE, side: FORK, question: 'And again?' });
  // private, one file per side chat, and the provider id never leaves the server
  const file = join(dir, `${first.id}.json`);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(file, 'utf8')).providerId).toBe(FORK);
  expect(JSON.stringify(chats.list(CLAUDE))).not.toContain(FORK);
  expect(chats.list(CODEX)).toEqual([]);
});

test('a running side chat refuses a second question, stops on request and survives a restart as interrupted', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { runner } = scripted(async (_request, emit, stopped) => {
    emit({ event: 'session', id: FORK });
    emit({ event: 'text', delta: 'Partial' });
    await gate;
    emit({ event: 'done', status: stopped() ? 'interrupted' : 'completed' });
  });
  const { chats, dir } = store(runner);
  const chat = chats.ask(CODEX, null, 'Long question');
  expect(() => chats.ask(CODEX, chat.id, 'Another')).toThrow('still answering');
  // a new server sees the answer as interrupted
  const restarted = new SideChats(dir, runner);
  expect(restarted.get(chat.id)!.exchanges[0]).toMatchObject({ status: 'interrupted', error: 'S.T. restarted before this answer finished.' });
  chats.stop(chat.id);
  release();
  await chats.settled();
  expect(chats.get(chat.id)!.exchanges[0]).toMatchObject({ status: 'interrupted', answer: 'Partial' });
});

test('remove deletes the provider fork through the runner, then the record', async () => {
  const { runner, requests } = scripted((request, emit) => {
    if (request.mode === 'remove') { emit({ event: 'done', status: 'completed' }); return; }
    emit({ event: 'session', id: FORK });
    emit({ event: 'done', status: 'completed', text: 'ok' });
  });
  const { chats, dir } = store(runner);
  const chat = chats.ask(CODEX, null, 'Q');
  await chats.settled();
  await chats.remove(chat.id);
  expect(requests.at(-1)).toEqual({ mode: 'remove', chatId: CODEX, side: FORK });
  expect(chats.get(chat.id)).toBeNull();
  expect(readdirSync(dir)).toEqual([]);
});

test('a failed first answer keeps no provider id, so the next question forks again', async () => {
  const { runner, requests } = scripted((_request, emit) => emit({ event: 'done', status: 'failed', error: 'Send a first message in this conversation before opening a side chat.' }));
  const { chats } = store(runner);
  const chat = chats.ask(CLAUDE, null, 'Q');
  await chats.settled();
  expect(chats.get(chat.id)!.exchanges[0]).toMatchObject({ status: 'failed', error: 'Send a first message in this conversation before opening a side chat.' });
  chats.ask(CLAUDE, chat.id, 'Again');
  await chats.settled();
  expect(requests.map((request) => request.side)).toEqual([null, null]);
});

test('/api/medo/side validates input behind the owner-only medo gate', async () => {
  const previous = process.env.MEDO_PROJECTS;
  process.env.MEDO_PROJECTS = '1';
  try {
    const { runner } = scripted((_request, emit) => emit({ event: 'done', status: 'completed', text: 'answer' }));
    const { chats } = store(runner);
    const call = async (method: string, body?: unknown, query = '', readOnly = false) => {
      const url = new URL(`http://local/api/medo/side${query}`);
      const request = new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) });
      const response = (await handleMedoRequest(request, url, readOnly, { sideChats: chats }))!;
      return { status: response.status, body: await response.json() as any };
    };
    expect((await call('GET', undefined, `?chat=${CODEX}`, true)).status).toBe(403);
    expect((await call('GET', undefined, '?chat=../etc')).body.error.message).toBe('Choose a conversation.');
    expect((await call('POST', { action: 'ask', chat: CODEX, question: 'x'.repeat(20_001) })).body.error.message).toContain('20,000');
    expect((await call('POST', { action: 'ask', chat: CODEX, side: 'nope', question: 'Q' })).body.error.message).toBe('This side chat no longer exists.');
    expect((await call('POST', { action: 'shout', side: 'x' })).status).toBe(400);
    const asked = await call('POST', { action: 'ask', chat: CODEX, question: 'What changed?' });
    expect(asked.status).toBe(200);
    await chats.settled();
    const listed = await call('GET', undefined, `?chat=${CODEX}`);
    expect(listed.body.sideChats.map((chat: any) => chat.exchanges[0].answer)).toEqual(['answer']);
    expect((await call('POST', { action: 'remove', side: asked.body.sideChat.id })).body).toEqual({ ok: true });
  } finally {
    if (previous === undefined) delete process.env.MEDO_PROJECTS; else process.env.MEDO_PROJECTS = previous;
  }
});

test('the process runner reports a runner that dies without an answer', async () => {
  const { processRunner } = await import('./medo-side.ts');
  // the real runner, with a conversation id S.T. does not know: the bridge refuses it before any provider runs
  const directory = mkdtempSync(join(tmpdir(), 'medo-side-runner-'));
  directories.push(directory);
  const previous = { root: process.env.MEDO_SIDEBAR_ROOT, data: process.env.ST_OVIS_SIDEBAR_DATA };
  process.env.ST_OVIS_SIDEBAR_DATA = directory;
  writeFileSync(join(directory, 'claude-conversations.json'), JSON.stringify({ version: 1, sessions: {} }));
  try {
    const events: SideEvent[] = [];
    await processRunner({ chatId: CLAUDE, side: null, question: 'Q' }, (event) => events.push(event)).done;
    expect(events).toEqual([{ event: 'done', status: 'failed', text: '', error: 'Choose a saved Claude conversation.' }]);
    expect(existsSync(join(directory, 'side-chats'))).toBe(false);
  } finally {
    if (previous.data === undefined) delete process.env.ST_OVIS_SIDEBAR_DATA; else process.env.ST_OVIS_SIDEBAR_DATA = previous.data;
  }
});
