import type { MedoProviderOption } from '../../shared/medo.ts';
import type { ProviderUsage, UsageReport } from '../../shared/usage.ts';
import { isHubAccount } from './usage.ts';

/** The usage service's name for each CLI's subscription. */
const USAGE_ID = { codex: 'codex', claude: 'claude', agy: 'antigravity' } as const;

/**
 * The usage account of the sign-in the selected CLI launches with; never another account of the same provider.
 * Antigravity keeps one sign-in on this PC (its token file or keyring item), so its only listed account is it.
 */
export function launchAccount(provider: MedoProviderOption | undefined, report: UsageReport | null): ProviderUsage | undefined {
  if (!provider || !report) return undefined;
  const id = USAGE_ID[provider.id];
  if (provider.usageKey) return report.providers.find((item) => item.id === id && item.key === provider.usageKey);
  if (provider.id !== 'agy') return undefined;
  const accounts = report.providers.filter((item) => item.id === id && !isHubAccount(item));
  return accounts.length === 1 ? accounts[0] : undefined;
}

/**
 * An expired usage token is not an expired login: the CLI renews the token the next time it runs,
 * so the note says how to refresh it and never that the sign-in is gone. null for any other state.
 */
export function expiredUsageNote(label: string, account: ProviderUsage | undefined): string | null {
  return account?.problem === 'expired'
    ? `${label}’s usage access needs refreshing. Open ${label}, then refresh usage here; your stored login may still be valid.`
    : null;
}
