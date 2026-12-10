import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, FolderOpen, RefreshCw } from 'lucide-react';
import type { SlashCommand } from '../../shared/protocol.ts';
import type { MedoNewRequest, MedoOpen, MedoProject, MedoProvider, MedoProviders } from '../../shared/medo.ts';
import { paneStorageId } from '../../shared/machines.ts';
import { apiFetch } from '../lib/api-request-id.ts';
import { composerDraftKey, composerDrafts } from '../lib/composerDraft.ts';
import { useMachineId } from '../lib/machineContext.tsx';
import { fetchAgentCommands, fetchFolderFiles, uploadFolderAttachment } from '../lib/api.ts';
import { useMachineSessions } from '../lib/machineSessionContext.tsx';
import { loadLaunchChoices, rememberLaunch, saveLaunchDraft, type LaunchChoice } from '../lib/medoLaunchChoices.ts';
import { useMedoDefaults } from '../lib/useMedoDefaults.ts';
import { useUsage } from '../lib/usage.ts';
import { AgentMark } from './AgentMark.tsx';
import { Composer, type ComposerLaunch } from './Composer.tsx';
import { DirectoryBrowser } from './DirectoryBrowser.tsx';
import { MedoProjectPicker } from './MedoProjectPicker.tsx';
import { MedoLaunchUsage } from './MedoLaunchUsage.tsx';
import { MedoDialog } from './MedoProjects.tsx';
import './MedoNewConversation.css';

const PROVIDERS = [{ id: 'codex', label: 'Codex' }, { id: 'claude', label: 'Claude' }, { id: 'agy', label: 'Antigravity' }] as const;
const EFFORT_LABELS: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Maximum', ultra: 'Ultra', minimal: 'Minimal', none: 'None' };
/**
 * The message box's own key: the page has no pane yet, so its draft is kept under this one, across
 * new pages, until it is sent (the conversation composer keeps an unsent draft the same way).
 */
const DRAFT_PANE = 'st-new-conversation';
const NO_COMMANDS: readonly SlashCommand[] = [];
export type MedoNewPage = { key: number; projectId: string | null; folderId?: string; prompt?: string; start: (request: MedoNewRequest) => Promise<MedoOpen> };

/** The selected CLI's slash commands and skills for the folder it will start in, as its pane lists them once it runs. */
function useLaunchCommands(provider: MedoProvider, folder: string): readonly SlashCommand[] {
  const key = `${provider}\u0000${folder}`;
  const [loaded, setLoaded] = useState<{ key: string; commands: readonly SlashCommand[] } | null>(null);
  useEffect(() => {
    if (!folder) return;
    let live = true;
    // a typed folder settles first: each keystroke would otherwise scan another folder
    const timer = setTimeout(() => {
      fetchAgentCommands(provider, folder).then((commands) => { if (live) setLoaded({ key, commands }); },
        () => { if (live) setLoaded({ key, commands: NO_COMMANDS }); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [key]);
  return loaded?.key === key ? loaded.commands : NO_COMMANDS;
}

export function MedoNewConversation({ projects, initialProject, initialFolder, initialPrompt, onClose, onStart }: {
  projects: MedoProject[];
  initialProject: string | null;
  initialFolder?: string;
  /** a message the page was opened with (a planner task's), in place of the box's saved draft */
  initialPrompt?: string;
  onClose: () => void;
  onStart: (request: MedoNewRequest) => Promise<MedoOpen>;
}) {
  const sessions = useMachineSessions();
  const machineId = useMachineId();
  useLayoutEffect(() => {
    if (initialPrompt) composerDrafts.set(composerDraftKey(paneStorageId(machineId, DRAFT_PANE)), initialPrompt);
  }, []);
  const [selection, setSelection] = useState(() => loadLaunchChoices(machineId));
  const [options, setOptions] = useState<MedoProviders | null>(null);
  const [loading, setLoading] = useState(true);
  const [project, setProject] = useState(initialProject ?? projects.find((item) => item.path)?.id ?? '');
  const destinationChosen = useRef(Boolean(initialProject || projects.some((item) => item.path)));
  const [folder, setFolder] = useState(initialFolder ?? '');
  const launchable = projects.filter((item) => item.path);
  const folders = projects.find((item) => item.id === project)?.folders ?? [];
  const [cwd, setCwd] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const [pending, setPending] = useState(false);
  const [optionsError, setOptionsError] = useState('');
  const inFlight = useRef(false);
  const { report, loading: usageLoading, refresh } = useUsage(true);
  const provider = options && !options.providers.some((item) => item.id === selection.provider && item.installed)
    ? options.providers.find((item) => item.installed)?.id ?? selection.provider : selection.provider;
  const selected = options?.providers.find((item) => item.id === provider);
  const choice = selection.choices[provider];
  const model = selected?.models.find((item) => item.id === choice.model);
  const custom = provider === 'claude' && choice.model === '__custom__';
  const selectedModel = custom ? choice.customModel?.trim() ?? '' : model?.id ?? '';
  const modelValid = !custom || /^(?:claude-[a-z0-9][a-z0-9-]*)(?:\[1m\])?$/.test(selectedModel);
  const defaults = useMedoDefaults(provider, project, cwd, selectedModel, !!selected?.installed && modelValid);
  const efforts = model?.efforts ?? defaults.selected?.efforts ?? (provider === 'claude' ? ['low', 'medium', 'high', 'xhigh', 'max'] : []);
  const rememberedEffort = !choice.model || model || custom ? choice.effort : '';
  const effort = efforts.includes(rememberedEffort) ? rememberedEffort : '';
  const checkingEffort = !!rememberedEffort && !model && defaults.selected === undefined && provider === 'codex';
  const defaultModel = defaults.baseline?.model;
  const defaultModelName = defaultModel ? selected?.models.find((item) => item.id === defaultModel)?.label
    ?? selected?.models.find((item) => !item.alias && item.resolvedModel === defaultModel)?.label ?? defaultModel : undefined;
  const unavailableDefault = !project && !cwd.trim() ? 'Choose a folder' : 'Unavailable';
  // a CLI that keeps its default to itself (Antigravity) is named by the label its catalogue gives
  const defaultModelLabel = defaultModelName ?? (defaults.baseline === undefined && (project || cwd.trim()) ? 'Checking…'
    : provider === 'agy' && defaults.baseline && selected?.defaultModelLabel ? selected.defaultModelLabel : unavailableDefault);
  const defaultEffortLabel = defaults.selected === undefined ? (project || cwd.trim() ? 'Checking…' : unavailableDefault)
    : provider === 'agy' && defaults.selected ? 'Set by the model'
    : defaults.selected === null || !defaults.selected.model ? 'Unavailable'
    : defaults.selected.effort ? EFFORT_LABELS[defaults.selected.effort] ?? defaults.selected.effort
    : defaults.selected.efforts?.length === 0 ? 'Not supported' : 'Automatic';
  // where the conversation will start: the project's folder, or the one typed or picked
  const destination = project ? projects.find((item) => item.id === project)?.path ?? '' : cwd.trim();
  const unavailable = loading ? 'The agents are still loading. Try again in a moment.'
    : !selected?.installed ? optionsError || selected?.error || `${PROVIDERS.find((item) => item.id === provider)!.label} is not installed on this server.`
    : !modelValid ? 'Enter a full Claude model ID.'
    : !destination ? 'Choose a folder for this conversation.'
    : checkingEffort ? 'Checking reasoning settings. Try again in a moment.' : null;

  const commands = useLaunchCommands(provider, destination);
  const fetchFiles = useCallback((query: string, limit: number) => destination ? fetchFolderFiles(destination, query, limit) : Promise.resolve([]), [destination]);
  // an empty box still starts the conversation, with no first message
  const launch = useMemo<ComposerLaunch>(() => ({ commands, fetchFiles, sendEmpty: true }), [commands, fetchFiles]);
  // attachments land where the pane's will: in the folder the conversation starts in
  const upload = useCallback((file: File) => destination ? uploadFolderAttachment(destination, file)
    : Promise.reject(new Error('Choose a folder for this conversation first.')), [destination]);

  useEffect(() => {
    if (destinationChosen.current) return;
    const first = projects.find((item) => item.path);
    if (first) { destinationChosen.current = true; setProject(first.id); }
  }, [projects]);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch('/api/medo/providers', { signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error('Could not load the available agents. Reopen this page to try again.');
      const value = await response.json() as MedoProviders;
      if (controller.signal.aborted) return;
      setOptions(value);
    }).catch((cause: unknown) => { if (!controller.signal.aborted) setOptionsError(cause instanceof Error ? cause.message : 'Could not load the available agents.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  const updateSelection = (next: typeof selection) => {
    setSelection(next);
    saveLaunchDraft(machineId, next);
  };
  const setProvider = (provider: MedoProvider) => updateSelection({ ...selection, provider });
  const change = (next: Partial<LaunchChoice>) => updateSelection({ provider, choices: {
    ...selection.choices, [provider]: { ...choice, model: custom ? '__custom__' : selectedModel, effort, ...next },
  } });
  /** true once the conversation started; otherwise why not, which the message box shows above itself */
  const start = async (text: string): Promise<true | string> => {
    if (unavailable) return unavailable;
    if (inFlight.current) return 'A conversation is already starting.';
    inFlight.current = true; setPending(true);
    const connection = sessions?.peek('local')?.connection;
    try {
      await onStart({ ...(project ? { projectId: project, ...(folder ? { folderId: folder } : {}) } : { cwd: cwd.trim() }), provider, model: selectedModel, effort,
        ...(text ? { prompt: text } : {}), ...(connection ? { first_message_connection: connection } : {}) });
      rememberLaunch(machineId, provider, custom ? { model: '__custom__', customModel: selectedModel, effort } : { model: selectedModel, effort });
      onClose();
      return true;
    } catch (cause) { return cause instanceof Error ? cause.message : 'The conversation could not start.'; }
    finally { inFlight.current = false; setPending(false); }
  };

  return <section className="medo-new-page" aria-label="New conversation">
    <div className="medo-new-scroll"><div className="medo-new-content">
      <header className="medo-new-header">
        <h1 className="medo-new-title"><span>New conversation in</span> <MedoProjectPicker projects={launchable} value={project} disabled={pending}
          onChange={(id) => { destinationChosen.current = true; setProject(id); setFolder(''); }} /></h1>
        <button type="button" className="medo-usage-refresh" aria-busy={usageLoading || undefined} onClick={() => { if (!usageLoading) refresh(); }}>
          <RefreshCw size={12} aria-hidden="true" className={usageLoading ? 'is-spinning' : undefined} />Refresh usage
        </button></header>
      <div className="medo-new-form">
        {(folders.length > 0 || !project) && <div className="medo-new-destination">
          {folders.length > 0 && <label>Conversation folder<select aria-label="Conversation folder" value={folder} disabled={pending} onChange={(event) => setFolder(event.target.value)}><option value="">Unfiled</option>{folders.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
          {!project && <label>Folder<div className="medo-new-folder"><input aria-label="Folder" value={cwd} placeholder="Choose a folder" disabled={pending} onChange={(event) => { destinationChosen.current = true; setCwd(event.target.value); }} /><button type="button" className="btn" aria-label="Browse folders" disabled={pending} onClick={() => setBrowsing(true)}><FolderOpen size={18} /></button></div></label>}
        </div>}
        {/* each agent beside its own account's limits, all in view; the row is the choice */}
        <div className="medo-provider-choices" role="radiogroup" aria-label="Conversation provider" onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) || pending) return;
          event.preventDefault();
          // the next installed agent in the arrow's direction, wrapping as a radio group does
          const installed = PROVIDERS.filter((item) => options?.providers.find((value) => value.id === item.id)?.installed);
          const at = installed.findIndex((item) => item.id === provider);
          const next = installed[(at + (['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1) + installed.length) % installed.length]?.id;
          if (next && next !== provider) {
            setProvider(next);
            event.currentTarget.querySelector<HTMLButtonElement>(`[data-provider="${next}"]`)?.focus();
          }
        }}>
          {PROVIDERS.map((item) => {
            const option = options?.providers.find((value) => value.id === item.id);
            const isSelected = provider === item.id;
            const disabled = pending || (!loading && !option?.installed);
            return <div key={item.id} className={`medo-agent-row${isSelected ? ' is-selected' : ''}${disabled ? ' is-disabled' : ''}`} onClick={() => { if (!disabled) setProvider(item.id); }}>
              <button type="button" role="radio" aria-checked={isSelected} aria-label={item.label} data-provider={item.id}
                tabIndex={isSelected || (!selected?.installed && option?.installed) ? 0 : -1} disabled={disabled} className="medo-provider-card">
                <span className="medo-provider-logo" aria-hidden="true"><AgentMark agent={item.id} size={52} /></span>
                <span className="medo-provider-name">{item.label}</span>
                <span className="medo-provider-selection">{isSelected ? <><Check size={13} /> Selected</> : option && !option.installed ? 'Not installed' : null}</span>
              </button>
              <MedoLaunchUsage label={item.label} option={option} report={report} loading={loading} />
            </div>;
          })}
        </div>
        {(selected?.error || optionsError) && <p className="medo-new-note" role="status">{optionsError || selected?.error}</p>}
      </div>
    </div></div>
    <div className="medo-new-dock">
      {/* the selected agent's model and reasoning, right above the box that starts it */}
      <div className="medo-new-dock-row medo-new-models">
        <label>Model<select aria-label="Model" value={custom ? '__custom__' : selectedModel} disabled={pending || loading} onChange={(event) => {
          change({ model: event.target.value, effort: '' });
        }}><option value="">Default · {defaultModelLabel}</option>{selected?.models.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}{provider === 'claude' && <option value="__custom__">Other model version…</option>}</select></label>
        <label>Reasoning<select aria-label="Reasoning" value={effort} disabled={pending || loading || !efforts.length} onChange={(event) => change({ effort: event.target.value })}>
          <option value="">Default · {defaultEffortLabel}</option>{efforts.map((effort) => <option key={effort} value={effort}>{EFFORT_LABELS[effort] ?? effort}</option>)}
        </select></label>
      </div>
      {custom && <label className="medo-new-dock-row medo-new-model-id">Model ID<input aria-label="Model ID" value={choice.customModel ?? ''} maxLength={120} placeholder="claude-opus-5-5" disabled={pending} onChange={(event) => change({ customModel: event.target.value })} /><span className="medo-new-note">Enter a full Claude model ID. Availability depends on your account.</span></label>}
      {provider === 'claude' && model?.resolvedModel && <p className="medo-new-note medo-new-dock-row">{model.alias ? 'Currently ' : 'Pinned to '}<code>{model.resolvedModel}</code>{model.alias ? ' · follows future updates' : ''}</p>}
      <Composer paneId={DRAFT_PANE} connected agent={provider} cwd={destination || null} launch={launch}
        onSend={(text) => start(text.trim())} onAbort={() => {}} onUploadImage={upload} />
    </div>
    {browsing && <MedoDialog title="Choose folder" onClose={() => setBrowsing(false)}><DirectoryBrowser start={cwd} onPick={(path) => { destinationChosen.current = true; setCwd(path); setBrowsing(false); }} /></MedoDialog>}
  </section>;
}
