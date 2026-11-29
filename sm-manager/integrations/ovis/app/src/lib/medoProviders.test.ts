import { expect, test } from 'bun:test';
import type { MedoProviderOption } from '../../shared/medo.ts';
import type { ProviderUsage, UsageReport } from '../../shared/usage.ts';
import { expiredUsageNote, launchAccount } from './medoProviders.ts';
import { savedConversation, withSavedConversation } from './savedConversation.ts';

const option: MedoProviderOption = { id: 'codex', label: 'Codex', installed: true, usageKey: 'codex:active', error: null, models: [] };
const account = (key: string, used: number): ProviderUsage => ({ id: 'codex', key, account: null, plan: null, problem: null, checked_at: '2026-11-27T12:00:00Z',
  windows: [{ kind: 'week', scope: null, used_percent: used, resets_at: null, starts_at: null }] });

test('saved Claude URLs keep their provider namespace through reloads', () => {
  const id = 'claude:00000000-0000-4000-8000-000000000001';
  const search = withSavedConversation('?pane=t1&view=terminal', id);
  expect(savedConversation(search)).toBe(id);
  expect(search).not.toContain('pane=');
  expect(savedConversation('?saved=claude:../../outside')).toBeNull();
});


test('expired usage access asks for a refresh and does not claim the login is gone', () => {
  const active = account('codex:active', 20);
  const note = expiredUsageNote('Codex', { ...active, problem: 'expired' });
  expect(note).toContain('Open Codex, then refresh usage');
  expect(note).toContain('stored login may still be valid');
  expect(expiredUsageNote('Codex', active)).toBeNull();
  expect(expiredUsageNote('Codex', { ...active, problem: 'failed' })).toBeNull();
  expect(expiredUsageNote('Codex', undefined)).toBeNull();
});

test('usage details come from the launched account only', () => {
  const active = { ...account('codex:active', 27), plan: 'pro', resets: { available: 1, expires_at: '2026-12-25T00:00:00Z' } };
  const report: UsageReport = { providers: [account('codex:other', 1), { ...active, id: 'claude', key: 'codex:active' }, active] };
  expect(launchAccount(option, report)).toBe(active);
  expect(launchAccount({ ...option, usageKey: null }, report)).toBeUndefined();
  expect(launchAccount(option, null)).toBeUndefined();
  expect(launchAccount(undefined, report)).toBeUndefined();
});

test('Antigravity uses its single local account; never a hub account or a guess between two', () => {
  const agy: MedoProviderOption = { id: 'agy', label: 'Antigravity', installed: true, usageKey: null, error: null, models: [] };
  const local: ProviderUsage = { ...account('antigravity:me', 10), id: 'antigravity' };
  const hub: ProviderUsage = { ...account('antigravity:cliproxy:team', 50), id: 'antigravity' };
  expect(launchAccount(agy, { providers: [hub, local, account('codex:active', 5)] })).toBe(local);
  expect(launchAccount(agy, { providers: [local, { ...local, key: 'antigravity:second' }] })).toBeUndefined();
  expect(launchAccount(agy, { providers: [hub] })).toBeUndefined();
  // Codex and Claude still need the server's exact key.
  expect(launchAccount({ ...option, usageKey: null }, { providers: [account('codex:active', 5)] })).toBeUndefined();
});
