import { createContext } from "react";
import type { MedoChat, MedoProvider } from "../../shared/medo.ts";

/** Providers whose S.T. conversations offer side chats (server/medo-side.ts). */
export const SIDE_CHAT_PROVIDERS: readonly MedoProvider[] = ["codex", "claude", "agy"];

export const SIDE_CHAT_LABEL: Record<MedoProvider, string> = { codex: "Codex", claude: "Claude", agy: "Antigravity" };

/** A conversation that can have side chats: one of the three CLIs, not an S.T. assistant thread. */
export function sideChatAvailable(chat: MedoChat | undefined | null): chat is MedoChat {
  return !!chat && !chat.assistant && SIDE_CHAT_PROVIDERS.includes(chat.provider ?? "codex");
}

/**
 * `/side` (Codex) and `/btw` (all three CLIs) typed in a conversation's message box: the question
 * after the command, `""` for the bare command, or `null` for any other message.
 */
export function sideChatQuestion(text: string): string | null {
  const match = /^\s*\/(?:side|btw)(?:\s+([\s\S]*))?$/iu.exec(text);
  return match === null ? null : (match[1] ?? "").trim();
}

/** Opens the side chat panel from a conversation's message box instead of sending the command to the terminal. */
export interface MedoSideChatHost {
  /** true when the message was taken as a side chat question */
  intercept(machineId: string, paneId: string, text: string): boolean;
}

export const MedoSideChatContext = createContext<MedoSideChatHost | null>(null);
