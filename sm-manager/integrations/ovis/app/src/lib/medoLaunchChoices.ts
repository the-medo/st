import type { MedoProvider } from '../../shared/medo.ts';

export type LaunchChoice = { model: string; effort: string; customModel?: string };
type LaunchChoices = { provider: MedoProvider; choices: Record<MedoProvider, LaunchChoice> };
const key = (machine: string) => `ovis:st-launch-choices:v1:${machine}`;

function readChoice(value: Partial<LaunchChoice> | null | undefined): LaunchChoice {
  return {
    model: typeof value?.model === 'string' ? value.model : '',
    effort: typeof value?.effort === 'string' ? value.effort : '',
    ...(typeof value?.customModel === 'string' ? { customModel: value.customModel } : {}),
  };
}

// The unfinished form is private to the tab. Separate local keys for successful launches
// let two tabs starting different agents remember both sets of choices.
export function loadLaunchChoices(machine: string): LaunchChoices {
  const prefix = key(machine);
  let draft: Partial<LaunchChoices> | null = null;
  try { draft = JSON.parse(sessionStorage.getItem(prefix) ?? 'null'); } catch {}
  let provider = draft?.provider;
  if (!provider) {
    try { provider = JSON.parse(localStorage.getItem(prefix) ?? 'null'); } catch {}
  }
  const load = (id: MedoProvider): LaunchChoice => {
    if (draft?.choices?.[id]) return readChoice(draft.choices[id]);
    try { return readChoice(JSON.parse(localStorage.getItem(`${prefix}:${id}`) ?? 'null')); }
    catch { return readChoice(null); }
  };
  return {
    provider: provider === 'claude' || provider === 'agy' ? provider : 'codex',
    choices: { codex: load('codex'), claude: load('claude'), agy: load('agy') },
  };
}

export function saveLaunchDraft(machine: string, value: LaunchChoices): void {
  try { sessionStorage.setItem(key(machine), JSON.stringify(value)); } catch {}
}

export function rememberLaunch(machine: string, provider: MedoProvider, choice: LaunchChoice): void {
  const prefix = key(machine);
  try {
    localStorage.setItem(`${prefix}:${provider}`, JSON.stringify(choice));
    localStorage.setItem(prefix, JSON.stringify(provider));
    sessionStorage.removeItem(prefix);
  } catch { /* The conversation has already started even if storage is unavailable. */ }
}
