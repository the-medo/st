import { useCallback, useEffect, useRef, useState } from "react";
import { MedoAssistant } from "./MedoAssistant.tsx";
import type { MedoChat, MedoOpen } from "../../shared/medo.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { ChatView } from "./ChatView.tsx";
import { apiFetch } from "../lib/api-request-id.ts";
import { pageSearch } from "../lib/pageQuery.ts";

export function MedoConversation({
  id,
  chat,
  loading,
  onOpen,
}: {
  id: string;
  chat?: MedoChat;
  loading: boolean;
  onOpen: (paneId: string, isCurrent: () => boolean) => Promise<void>;
}) {
  const [revision, setRevision] = useState(0);
  const [active, setActive] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [address, setAddress] = useState(pageSearch);
  const query = new URLSearchParams(address);
  const autoOpen = query.get('saved') === id && query.get('open') === '1';
  const canContinue = !!chat && !chat.assistant && !chat.archived && !chat.unavailable;
  const current = useRef({ mounted: true, canContinue, onOpen });
  current.current.canContinue = canContinue;
  current.current.onOpen = onOpen;
  const pending = useRef(false);
  const attempted = useRef(false);
  useEffect(() => {
    current.current.mounted = true;
    const navigated = () => { attempted.current = false; setAddress(pageSearch()); };
    window.addEventListener('popstate', navigated);
    window.addEventListener('hashchange', navigated);
    return () => {
      current.current.mounted = false;
      window.removeEventListener('popstate', navigated);
      window.removeEventListener('hashchange', navigated);
    };
  }, []);
  const open = useCallback(async () => {
    if (pending.current || !current.current.canContinue) return;
    pending.current = true;
    setOpening(true); setError("");
    const isCurrent = () => current.current.mounted && current.current.canContinue &&
      new URLSearchParams(pageSearch()).get('saved') === id;
    if (!isCurrent()) { pending.current = false; setOpening(false); return; }
    try {
      // The sidebar uses the same server operation: reuse the proven live pane,
      // or resume this exact conversation if its previous terminal has ended.
      const response = await apiFetch('/api/medo/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId: id }) });
      const result = await response.json() as MedoOpen & { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || 'The conversation could not open.');
      if (isCurrent()) await current.current.onOpen(result.address, isCurrent);
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error ? cause.message : 'The conversation could not open.');
    } finally {
      pending.current = false;
      if (current.current.mounted) setOpening(false);
    }
  }, [id]);
  useEffect(() => {
    if (autoOpen && canContinue && !attempted.current) {
      attempted.current = true;
      void open();
    }
  }, [autoOpen, canContinue, open]);
  return (
    <main
      className="medo-conversation-page"
      aria-label={chat?.title || "Saved conversation"}
    >
      <div className="medo-conversation-notice">
        <span role="status">{loading
          ? "Loading conversation…"
          : opening
            ? "Opening conversation…"
          : !chat
            ? "This saved conversation is no longer available."
            : chat.assistant
              ? "S.T. assistant · continue below"
              : canContinue
                ? "Continue this conversation to reply."
                : chat.unavailable ||
                (chat.archived
                  ? "This conversation is archived. Saved history is read-only."
                  : !chat.paneId
                    ? "Terminal ended · Saved history is read-only."
                    : "Saved history is read-only.")}</span>
        {canContinue && <button className="btn" disabled={opening} onClick={() => void open()}>
          {opening ? 'Opening…' : error ? 'Try again' : 'Continue conversation'}
        </button>}
        {error && <span role="alert">{error}</span>}
      </div>
      {chat && (
        <MachineContext.Provider value="local">
          <div className="medo-reader-body">
            <ChatView
              key={id}
              paneId={`medo:${id}`}
              refreshKey={revision}
              connected
              ended={
                chat.assistant
                  ? !active
                  : !!chat.unavailable || chat.archived || !chat.paneId
              }
              agent={chat.provider ?? 'codex'}
              watching
              cwd={chat.cwd}
            />
          </div>
        </MachineContext.Provider>
      )}
      {chat?.assistant && (
        <MedoAssistant
          key={id}
          id={id}
          disabled={!!chat.unavailable || chat.archived}
          onChange={(state) => {
            setRevision(state.events.at(-1)?.seq ?? 0);
            setActive(["queued", "running", "waiting"].includes(state.status));
          }}
        />
      )}
    </main>
  );
}
