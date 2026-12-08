import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Ban, Check, Copy, CornerDownLeft, LoaderCircle, MessagesSquare, Plus, Square, Trash2, X } from "lucide-react";
import type { MedoChat, MedoSideChat, MedoSideExchange } from "../../shared/medo.ts";
import { paneStorageId } from "../../shared/machines.ts";
import { apiFetch } from "../lib/api-request-id.ts";
import { composerDraftKey, composerDrafts } from "../lib/composerDraft.ts";
import { SIDE_CHAT_LABEL } from "../lib/medoSideChat.ts";
import { Markdown } from "./Markdown.tsx";
import { MedoDialog } from "./MedoProjects.tsx";
import "./SideChatPanel.css";

const NEW = "new";
const MAX_QUESTION = 20_000;

async function sideRequest<T>(body: Record<string, unknown> | null, chatId?: string, signal?: AbortSignal): Promise<T> {
  const response = body === null
    ? await apiFetch(`/api/medo/side?chat=${encodeURIComponent(chatId!)}`, { signal, cache: "no-store" })
    : await apiFetch("/api/medo/side", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  const value = await response.json().catch(() => ({})) as T & { error?: { message?: string } };
  if (!response.ok) throw new Error(value.error?.message || "The side chat request failed.");
  return value;
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

function when(time: number): string {
  const date = new Date(time);
  const today = new Date().toDateString() === date.toDateString();
  return today ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : date.toLocaleDateString([], { day: "numeric", month: "short" });
}

function Exchange({ exchange, provider, onCopy, onUse }: { exchange: MedoSideExchange; provider: string; onCopy: (text: string) => void; onUse: ((text: string) => void) | null }) {
  const running = exchange.status === "running";
  return <article className="side-chat-exchange" aria-busy={running || undefined}>
    <p className="side-chat-question">{exchange.question}</p>
    {exchange.activity.length > 0 && <ul className="side-chat-activity" aria-label="What it looked at">
      {exchange.activity.map((item) => <li key={item.key} className={`is-${item.status}`}>
        {item.status === "running" ? <LoaderCircle size={13} className="side-chat-spin" aria-hidden="true" />
          : item.status === "done" ? <Check size={13} aria-hidden="true" />
          : item.status === "declined" ? <Ban size={13} aria-hidden="true" /> : <X size={13} aria-hidden="true" />}
        <span>{item.label}{item.status === "declined" ? " · declined: side chats are read-only" : item.status === "failed" ? " · failed" : ""}</span>
      </li>)}
    </ul>}
    {exchange.answer ? <div className="side-chat-answer"><Markdown>{exchange.answer}</Markdown></div>
      : running ? <p className="side-chat-status" role="status"><LoaderCircle size={14} className="side-chat-spin" aria-hidden="true" />{provider} is answering…</p> : null}
    {exchange.status === "interrupted" && <p className="side-chat-status">{exchange.error || "Stopped."}</p>}
    {exchange.status === "failed" && <p className="side-chat-error" role="alert">{exchange.error || "The side chat could not answer."}</p>}
    {!running && exchange.answer && <div className="side-chat-actions">
      <button type="button" onClick={() => onCopy(exchange.answer)}><Copy size={14} aria-hidden="true" />Copy</button>
      {onUse && <button type="button" onClick={() => onUse(exchange.answer)} title="Add this answer to the conversation's message box"><CornerDownLeft size={14} aria-hidden="true" />Add to message</button>}
    </div>}
  </article>;
}

/**
 * A read-only side chat beside an S.T. conversation: questions go to a fork of the conversation
 * (server/medo-side.ts), never to the conversation itself.
 */
export function SideChatPanel({ chat, paneId, docked, panelStart, seed, onSeedUsed, onClose }: {
  chat: MedoChat;
  /** the conversation's live pane, whose message box "Add to message" fills */
  paneId: string | null;
  docked: boolean;
  panelStart?: ReactNode;
  /** a question typed as `/side …` or `/btw …` in the conversation's message box */
  seed: { key: number; question: string } | null;
  /** a seed is asked once; the host forgets it */
  onSeedUsed: (key: number) => void;
  onClose: () => void;
}) {
  const provider = SIDE_CHAT_LABEL[chat.provider ?? "codex"];
  const [sideChats, setSideChats] = useState<MedoSideChat[] | null>(null);
  const [selected, setSelected] = useState<string>(NEW);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const focus = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const picked = useRef(false);
  const seeded = useRef<number | null>(null);
  const current = sideChats?.find((item) => item.id === selected) ?? null;
  const running = current?.running ?? false;

  const merge = useCallback((sideChat: MedoSideChat) => {
    setSideChats((list) => [sideChat, ...(list ?? []).filter((item) => item.id !== sideChat.id)]);
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const value = await sideRequest<{ sideChats: MedoSideChat[] }>(null, chat.id, signal);
      setSideChats(value.sideChats);
      if (!picked.current && value.sideChats[0] && seeded.current === null) {
        picked.current = true;
        setSelected(value.sideChats[0].id);
      }
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : "Side chats could not be loaded.");
    }
  }, [chat.id]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const anyRunning = sideChats?.some((item) => item.running) ?? false;
  useEffect(() => {
    const timer = window.setInterval(() => { void load(); }, anyRunning ? 900 : 15_000);
    return () => window.clearInterval(timer);
  }, [anyRunning, load]);

  useEffect(() => {
    if (!docked) return;
    const opener = document.activeElement;
    const surface = focus.current;
    input.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && (surface?.contains(document.activeElement) || document.activeElement === document.body)) opener.focus();
    };
  }, [docked]);

  // keep the newest text in view while it streams, unless the reader scrolled up
  useEffect(() => {
    const element = scroller.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [current, selected]);

  const ask = useCallback(async (question: string, side: string | null) => {
    const text = question.trim();
    if (!text || sending) return;
    setSending(true); setError(""); setNote("");
    try {
      const value = await sideRequest<{ sideChat: MedoSideChat }>({ action: "ask", chat: chat.id, side, question: text });
      merge(value.sideChat);
      picked.current = true;
      pinned.current = true;
      setSelected(value.sideChat.id);
      setDraft((previous) => previous.trim() === text ? "" : previous);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The question could not be sent.");
    } finally {
      setSending(false);
    }
  }, [chat.id, merge, sending]);

  useEffect(() => {
    if (!seed || seeded.current === seed.key) return;
    seeded.current = seed.key;
    onSeedUsed(seed.key);
    picked.current = true;
    setSelected(NEW);
    setConfirmRemove(false);
    if (seed.question) void ask(seed.question, null);
    else window.setTimeout(() => input.current?.focus(), 0);
  }, [ask, onSeedUsed, seed]);

  const send = () => { void ask(draft, current ? current.id : null); };
  const stop = async () => {
    if (!current) return;
    try { merge((await sideRequest<{ sideChat: MedoSideChat }>({ action: "stop", side: current.id })).sideChat); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The answer could not be stopped."); }
  };
  const remove = async () => {
    if (!current) return;
    setConfirmRemove(false);
    try {
      await sideRequest({ action: "remove", side: current.id });
      setSideChats((list) => (list ?? []).filter((item) => item.id !== current.id));
      setSelected(NEW);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The side chat could not be removed."); }
  };
  const startNew = () => { picked.current = true; setSelected(NEW); setConfirmRemove(false); setError(""); input.current?.focus(); };
  const copy = (text: string) => { void copyText(text).then(() => setNote("Copied.")); };
  const use = paneId === null ? null : (text: string) => {
    composerDrafts.set(composerDraftKey(paneStorageId("local", paneId)), (previous) => previous.trim() ? `${previous.trimEnd()}\n\n${text}` : text);
    setNote("Added to the conversation's message box.");
  };

  const body = <>
    <div className="side-chat-toolbar">
      <select aria-label="Side chats" value={current ? current.id : NEW} onChange={(event) => { picked.current = true; setConfirmRemove(false); setSelected(event.target.value); }}>
        <option value={NEW}>New side chat</option>
        {(sideChats ?? []).map((item) => <option key={item.id} value={item.id}>{item.running ? "● " : ""}{item.title} · {when(item.updatedAt)}</option>)}
      </select>
      <button type="button" aria-label="New side chat" title="New side chat" disabled={!current} onClick={startNew}><Plus size={16} /></button>
      <button type="button" aria-label="Remove side chat" title="Remove side chat" disabled={!current} onClick={() => setConfirmRemove((value) => !value)}><Trash2 size={16} /></button>
    </div>
    {confirmRemove && current && <div className="side-chat-confirm" role="group" aria-label="Remove side chat">
      <p>Remove “{current.title}”? Its answers and {provider}'s copy of it are deleted. The conversation is not affected.</p>
      <div><button type="button" className="btn" onClick={() => void remove()}>Remove</button><button type="button" className="btn" onClick={() => setConfirmRemove(false)}>Cancel</button></div>
    </div>}
    <div className="side-chat-scroll" ref={scroller} role="log" aria-label="Side chat"
      onScroll={(event) => { const element = event.currentTarget; pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40; }}>
      {!current ? <div className="side-chat-empty">
        <MessagesSquare size={22} aria-hidden="true" />
        <p>Ask about this conversation without adding to it.</p>
        <p>{provider} answers from a read-only copy of the conversation: it can read and search files but won't change anything, and the conversation never sees this side chat.</p>
        <p className="side-chat-hint">Tip: type <code>/btw</code> or <code>/side</code> followed by a question in the conversation's message box.</p>
      </div> : current.exchanges.map((exchange) => <Exchange key={exchange.id} exchange={exchange} provider={provider} onCopy={copy} onUse={use} />)}
    </div>
    {(error || note) && <p className={error ? "side-chat-error side-chat-banner" : "side-chat-note side-chat-banner"} role={error ? "alert" : "status"}>{error || note}</p>}
    <form className="side-chat-compose" onSubmit={(event) => { event.preventDefault(); send(); }}>
      <textarea ref={input} rows={2} value={draft} maxLength={MAX_QUESTION} aria-label={current ? "Follow-up question" : "Side chat question"}
        placeholder={current ? "Ask a follow-up…" : `Ask ${provider} on the side…`}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (!running) send(); } }} />
      {running
        ? <button type="button" className="side-chat-send is-stop" aria-label="Stop answer" title="Stop answer" onClick={() => void stop()}><Square size={14} /></button>
        : <button type="submit" className="side-chat-send" aria-label="Ask" title="Ask (Enter)" disabled={sending || !draft.trim()}><CornerDownLeft size={16} /></button>}
    </form>
  </>;

  return docked ? <aside id="side-chat-panel" className="side-chat-panel" aria-label="Side chat">
    {panelStart}<div ref={focus} tabIndex={-1} className="side-chat-content" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      <header><div><h2>Side chat</h2><span>{provider} · read-only, beside this conversation</span></div><button type="button" aria-label="Close side chat" onClick={onClose}><X size={18} /></button></header>{body}
    </div>
  </aside> : <MedoDialog title="Side chat" className="side-chat-dialog" onClose={onClose}><div id="side-chat-panel" className="side-chat-content side-chat-sheet">{body}</div></MedoDialog>;
}
