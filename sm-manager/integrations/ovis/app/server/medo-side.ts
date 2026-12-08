/**
 * Side chats: read-only forks beside an S.T. conversation (integrations/ovis/bridge/side_chats.py).
 *
 * Each question runs as one `medo-side.py` process that forks or resumes the provider's own side
 * session and streams JSON events back. S.T. keeps the questions, answers and short tool labels in
 * this deployment's private state directory, one file per side chat, so the three providers read the
 * same way and nothing is copied into their conversations. The provider keeps the fork's context for
 * follow-ups. A server restart ends a running answer: its runner sees stdin close and stops the turn.
 */
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MedoProvider, MedoSideActivity, MedoSideChat, MedoSideExchange } from '../shared/medo.ts';
import { badRequest, jsonResponse, readJsonObject } from './http.ts';

const script = fileURLToPath(new URL('./medo-side.py', import.meta.url));
const CHAT = /^(?:(?:claude|agy):)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SIDE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PROVIDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_QUESTION = 20_000;
const MAX_ANSWER = 400_000;
const MAX_ACTIVITY = 80;
const MAX_EXCHANGES = 200;
const MAX_RUNNING = 4;
const RUN_LIMIT_MS = 20 * 60_000;

export type SideEvent =
  | { event: 'session'; id: string }
  | { event: 'text'; delta: string }
  | { event: 'activity'; key?: string | null; label?: string; status: MedoSideActivity['status'] }
  | { event: 'done'; status: 'completed' | 'interrupted' | 'failed'; text?: string; error?: string | null };

export interface SideRequest { mode?: 'remove'; chatId: string; side: string | null; question?: string }
export interface SideRun { stop(): void; done: Promise<void> }
export type SideRunner = (request: SideRequest, onEvent: (event: SideEvent) => void) => SideRun;

interface StoredSideChat { version: 1; id: string; chatId: string; provider: MedoProvider; providerId: string | null; title: string; createdAt: number; updatedAt: number; exchanges: MedoSideExchange[] }

export function providerOf(chatId: string): MedoProvider {
  return chatId.startsWith('claude:') ? 'claude' : chatId.startsWith('agy:') ? 'agy' : 'codex';
}

function titleOf(question: string): string {
  const line = question.trim().split('\n').find((part) => part.trim()) ?? 'Side chat';
  const words = line.replace(/\s+/g, ' ').trim();
  return words.length > 80 ? `${words.slice(0, 79)}…` : words;
}

/** One exchange per process; `stop` on stdin interrupts it, and closing stdin does too. */
export const processRunner: SideRunner = (request, onEvent) => {
  const child = Bun.spawn(['python3', script], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: { ...process.env } });
  child.stdin.write(`${JSON.stringify(request)}\n`);
  child.stdin.flush();
  let finished = false;
  const limit = setTimeout(() => { try { child.stdin.write('stop\n'); child.stdin.flush(); } catch { /* ended */ } setTimeout(() => child.kill(), 15_000); }, RUN_LIMIT_MS);
  const done = (async () => {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done: ended } = await reader.read();
      if (ended) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        try {
          const event = JSON.parse(line) as SideEvent;
          if (event.event === 'done') finished = true;
          onEvent(event);
        } catch { /* not an event */ }
      }
    }
    const [stderr] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    clearTimeout(limit);
    try { child.stdin.end(); } catch { /* closed */ }
    if (!finished) {
      const detail = stderr.trim().split('\n').at(-1)?.slice(0, 300);
      onEvent({ event: 'done', status: 'failed', error: detail || 'The side chat ended without an answer.' });
    }
  })();
  return {
    stop() { try { child.stdin.write('stop\n'); child.stdin.flush(); } catch { /* already ended */ } },
    done,
  };
};

export class SideChats {
  private chats: Map<string, StoredSideChat> | null = null;
  private runs = new Map<string, SideRun>();

  constructor(private readonly dir: string, private readonly runner: SideRunner = processRunner) {}

  private load(): Map<string, StoredSideChat> {
    if (this.chats) return this.chats;
    const chats = new Map<string, StoredSideChat>();
    let names: string[] = [];
    try { names = readdirSync(this.dir).filter((name) => name.endsWith('.json')); } catch { /* none yet */ }
    for (const name of names) {
      try {
        const value = JSON.parse(readFileSync(join(this.dir, name), 'utf8')) as StoredSideChat;
        if (value?.version !== 1 || !SIDE.test(value.id) || `${value.id}.json` !== name || !CHAT.test(value.chatId)) continue;
        // An answer still marked running belonged to a previous server; its runner stopped with it.
        let changed = false;
        for (const exchange of value.exchanges) {
          if (exchange.status === 'running') {
            Object.assign(exchange, { status: 'interrupted', error: 'S.T. restarted before this answer finished.', finishedAt: exchange.finishedAt ?? Date.now() });
            changed = true;
          }
        }
        chats.set(value.id, value);
        if (changed) this.save(value);
      } catch { /* unreadable side chat files are skipped */ }
    }
    this.chats = chats;
    return chats;
  }

  private save(chat: StoredSideChat): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = join(this.dir, `.${chat.id}.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, JSON.stringify(chat), { mode: 0o600, flag: 'wx' });
      chmodSync(temporary, 0o600);
      renameSync(temporary, join(this.dir, `${chat.id}.json`));
    } finally {
      try { unlinkSync(temporary); } catch { /* renamed */ }
    }
  }

  private view(chat: StoredSideChat): MedoSideChat {
    const { version: _version, providerId: _providerId, ...rest } = chat;
    return { ...rest, running: this.runs.has(chat.id), exchanges: chat.exchanges.map((exchange) => ({ ...exchange, activity: [...exchange.activity] })) };
  }

  list(chatId: string): MedoSideChat[] {
    if (!CHAT.test(chatId)) throw new SideChatInputError('Choose a conversation.');
    return [...this.load().values()].filter((chat) => chat.chatId === chatId)
      .sort((a, b) => b.updatedAt - a.updatedAt).map((chat) => this.view(chat));
  }

  get(id: string): MedoSideChat | null {
    const chat = this.load().get(id);
    return chat ? this.view(chat) : null;
  }

  ask(chatId: string, sideId: string | null, question: string): MedoSideChat {
    if (!CHAT.test(chatId)) throw new SideChatInputError('Choose a conversation.');
    const text = question.trim();
    if (!text || question.length > MAX_QUESTION) throw new SideChatInputError('Ask a question of up to 20,000 characters.');
    if (this.runs.size >= MAX_RUNNING) throw new SideChatInputError('Several side chats are already answering. Wait for one to finish.');
    const chats = this.load();
    let chat: StoredSideChat;
    if (sideId !== null) {
      const found = SIDE.test(sideId) ? chats.get(sideId) : undefined;
      if (!found || found.chatId !== chatId) throw new SideChatInputError('This side chat no longer exists.');
      if (this.runs.has(found.id)) throw new SideChatInputError('This side chat is still answering. Stop it or wait for the answer.');
      if (found.exchanges.length >= MAX_EXCHANGES) throw new SideChatInputError('This side chat is full. Start a new side chat.');
      chat = found;
    } else {
      const now = Date.now();
      chat = { version: 1, id: randomUUID(), chatId, provider: providerOf(chatId), providerId: null, title: titleOf(text), createdAt: now, updatedAt: now, exchanges: [] };
      chats.set(chat.id, chat);
    }
    const exchange: MedoSideExchange = { id: randomUUID(), question: text, answer: '', status: 'running', error: null, activity: [], startedAt: Date.now(), finishedAt: null };
    chat.exchanges.push(exchange);
    chat.updatedAt = exchange.startedAt;
    this.save(chat);
    let ended = false;
    const run = this.runner({ chatId, side: chat.providerId, question: text }, (event) => {
      if (ended) return;
      if (event.event === 'session') {
        if (typeof event.id === 'string' && PROVIDER_ID.test(event.id) && chat.providerId !== event.id) {
          chat.providerId = event.id;
          this.save(chat);
        }
      } else if (event.event === 'text') {
        if (typeof event.delta === 'string' && exchange.answer.length < MAX_ANSWER) exchange.answer = (exchange.answer + event.delta).slice(0, MAX_ANSWER);
      } else if (event.event === 'activity') {
        const key = typeof event.key === 'string' && event.key ? event.key : `step-${exchange.activity.length}`;
        const known = exchange.activity.find((item) => item.key === key);
        if (known) {
          known.status = event.status;
          if (event.label) known.label = event.label;
        } else if (exchange.activity.length < MAX_ACTIVITY && event.label) {
          exchange.activity.push({ key, label: event.label.slice(0, 200), status: event.status });
        }
      } else if (event.event === 'done') {
        ended = true;
        const final = typeof event.text === 'string' && event.text.trim() ? event.text.slice(0, MAX_ANSWER) : exchange.answer;
        Object.assign(exchange, { status: event.status, answer: final, error: event.error ? String(event.error).slice(0, 1000) : null, finishedAt: Date.now() });
        for (const item of exchange.activity) if (item.status === 'running') item.status = event.status === 'completed' ? 'done' : 'failed';
        chat.updatedAt = exchange.finishedAt!;
        this.runs.delete(chat.id);
        this.save(chat);
      }
    });
    this.runs.set(chat.id, run);
    void run.done.finally(() => { if (this.runs.get(chat.id) === run) this.runs.delete(chat.id); });
    return this.view(chat);
  }

  stop(sideId: string): MedoSideChat {
    const chat = SIDE.test(sideId) ? this.load().get(sideId) : undefined;
    if (!chat) throw new SideChatInputError('This side chat no longer exists.');
    this.runs.get(sideId)?.stop();
    return this.view(chat);
  }

  /** Forget a side chat and delete its provider fork; the conversation itself is untouched. */
  async remove(sideId: string): Promise<void> {
    const chat = SIDE.test(sideId) ? this.load().get(sideId) : undefined;
    if (!chat) return;
    const running = this.runs.get(sideId);
    if (running) {
      running.stop();
      await Promise.race([running.done, Bun.sleep(20_000)]);
    }
    let failure: string | null = null;
    if (chat.providerId) {
      await this.runner({ mode: 'remove', chatId: chat.chatId, side: chat.providerId }, (event) => {
        if (event.event === 'done' && event.status === 'failed') failure = event.error ?? 'The side chat could not be removed.';
      }).done;
    }
    if (failure) throw new SideChatInputError(failure);
    this.load().delete(sideId);
    try { unlinkSync(join(this.dir, `${sideId}.json`)); } catch { /* already gone */ }
  }

  /** Wait for answers in progress (tests). */
  async settled(): Promise<void> {
    await Promise.all([...this.runs.values()].map((run) => run.done));
  }
}

export class SideChatInputError extends Error {}

let shared: SideChats | null = null;
export function sideChats(): SideChats {
  shared ??= new SideChats(join(process.env['OVIS_STATE_DIR'] || join(homedir(), '.local/state/medo-ovis'), 'side-chats'));
  return shared;
}

/** GET and POST /api/medo/side, after handleMedoRequest's access gate. */
export async function handleSideRequest(request: Request, url: URL, chats: SideChats = sideChats()): Promise<Response> {
  try {
    if (request.method === 'GET') {
      return jsonResponse({ sideChats: chats.list(url.searchParams.get('chat') ?? '') }, 200, { 'cache-control': 'no-store' });
    }
    if (request.method !== 'POST') return badRequest('method_not_allowed', 'Use GET or POST for side chats.');
    const payload = await readJsonObject(request);
    if (payload instanceof Response) return payload;
    const side = payload['side'];
    if (payload['action'] === 'ask') {
      if (typeof payload['chat'] !== 'string' || typeof payload['question'] !== 'string' || (side !== undefined && side !== null && typeof side !== 'string'))
        return badRequest('invalid_side_chat', 'Choose a conversation and ask a question.');
      return jsonResponse({ sideChat: chats.ask(payload['chat'], (side as string | null | undefined) ?? null, payload['question']) });
    }
    if (typeof side !== 'string') return badRequest('invalid_side_chat', 'Choose a side chat.');
    if (payload['action'] === 'stop') return jsonResponse({ sideChat: chats.stop(side) });
    if (payload['action'] === 'remove') { await chats.remove(side); return jsonResponse({ ok: true }); }
    return badRequest('unknown_action', 'Choose ask, stop or remove.');
  } catch (error) {
    if (error instanceof SideChatInputError) return jsonResponse({ error: { code: 'side_chat_refused', message: error.message } }, 400);
    throw error;
  }
}
