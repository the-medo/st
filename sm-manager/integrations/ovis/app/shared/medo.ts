/** Private project/chat sidebar, backed by the existing Steam Machine catalogue. */
export interface MedoStyle { iconText?: string; titleColor?: string; sectionColor?: string; borderColor?: string; iconColor?: string; image?: string }
export interface MedoFolder { id: string; name: string; position?: 'start' | 'end' }
export interface MedoProject { id: string; name: string; path: string; appearance?: MedoStyle; folders: MedoFolder[] }
export type MedoProvider = 'codex' | 'claude' | 'agy';
/** Server-owned state, ordered independently of catalogue response arrival and thread metadata. */
export interface MedoActivity { revision: number; completionId: string | null; unread: boolean; status: string }
export interface MedoReadReceipt { threadId: string; activity: MedoActivity }
export interface MedoChat { activity?: MedoActivity; assistant?: boolean; id: string; provider?: MedoProvider; title: string; project: string; cwd: string; updated: number; archived: boolean; done?: boolean; unavailable: string | null; folder: string | null; paneId?: string; status?: string }
export interface MobileModeState { enabled: boolean; revision: number; phoneRegistered?: boolean }
export interface MedoCatalog { mobileMode?: MobileModeState; drafts?: { address: string; project: string; title: string; folder?: string | null }[]; projects: MedoProject[]; chats: MedoChat[]; organizationRevision: number }
export interface MedoOpen { address: string; reused: boolean; first_message?: { id: string; held?: string } | { error: { message: string } } }
export interface MedoModel { id: string; label: string; efforts: string[]; defaultEffort: string; isDefault?: boolean; resolvedModel?: string; alias?: boolean }
export interface MedoProviderOption { id: MedoProvider; label: string; installed: boolean; models: MedoModel[]; error: string | null; usageKey: string | null; defaultModelLabel?: string }
/** GET /api/medo/providers: CLI choices and the account key used by /api/usage, never credentials. */
export interface MedoProviders { providers: MedoProviderOption[] }
/** POST /api/medo/new: the selected CLI and its first message, queued once through this page's connection. */
export interface MedoNewRequest { projectId?: string; folderId?: string; cwd?: string; provider: MedoProvider; model: string; effort: string; prompt?: string; first_message_connection?: string }

/** Effective launch settings, with no private configuration or credentials. */
export interface MedoDefaults { model: string | null; effort: string | null; efforts: string[] | null }

/** One tool step a side chat took, as a short label; the full output stays with the agent. */
export interface MedoSideActivity { key: string; label: string; status: 'running' | 'done' | 'failed' | 'declined' }
/** A question in a side chat and its answer, kept by S.T. so every provider reads the same way. */
export interface MedoSideExchange { id: string; question: string; answer: string; status: 'running' | 'completed' | 'interrupted' | 'failed'; error: string | null; activity: MedoSideActivity[]; startedAt: number; finishedAt: number | null }
/** A read-only fork beside a conversation. `chatId` is the catalog id of the conversation it belongs to. */
export interface MedoSideChat { id: string; chatId: string; provider: MedoProvider; title: string; createdAt: number; updatedAt: number; running: boolean; exchanges: MedoSideExchange[] }
/** GET /api/medo/side?chat=<id>: the conversation's side chats, newest first. */
export interface MedoSideChats { sideChats: MedoSideChat[] }
/** POST /api/medo/side: ask (a new side chat when `side` is absent), stop the running answer, or remove a side chat. */
export type MedoSideRequest = { action: 'ask'; chat: string; side?: string | null; question: string } | { action: 'stop'; side: string } | { action: 'remove'; side: string };
