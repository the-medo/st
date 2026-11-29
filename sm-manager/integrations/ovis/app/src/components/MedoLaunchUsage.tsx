import { useEffect, useState } from 'react';
import type { MedoProviderOption } from '../../shared/medo.ts';
import type { UsageReport } from '../../shared/usage.ts';
import { useT } from '../lib/i18n.ts';
import { expiredUsageNote, launchAccount } from '../lib/medoProviders.ts';
import { useSettings } from '../lib/settings.ts';
import { recordedNote } from '../lib/usage.ts';
import { problemText, UsageRows } from './UsageMeters.tsx';
import './UsageMeters.css';

/**
 * One agent's plan limits beside its choice on the new-conversation page: the plan, every window
 * it reports (usually the 5-hour session and the week, plus any per-model week) with its meter and
 * when it starts over, usage beyond the plan, and limit resets left. Only the account that agent
 * launches with is shown.
 */
export function MedoLaunchUsage({ label, option, report, loading }: {
  label: string;
  option: MedoProviderOption | undefined;
  report: UsageReport | null;
  /** the agents are still being listed: which account they launch with is not known yet */
  loading: boolean;
}) {
  const t = useT();
  const { settings } = useSettings();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, [report]);
  const account = launchAccount(option, report);
  const recorded = account ? recordedNote(account, now) : null;
  const problem = expiredUsageNote(label, account) ?? (account ? problemText(t, account, false) : null);
  const empty = account !== undefined && account.windows.length === 0 && !account.credits && !account.resets;
  return <section className="medo-launch-usage" aria-label={`${label} usage`}>
    {(account?.plan || account?.account) && <header className="medo-launch-usage-head">
      {account.plan && <span className="usage-plan" title="Plan">{account.plan}</span>}
      {account.account && <span className="usage-account" title={account.account}>{account.account}</span>}
    </header>}
    {account === undefined
      ? <p className="usage-note">{!report || loading ? 'Checking usage…' : `No usage is reported for the account ${label} uses on this server.`}</p>
      : <>
        {recorded && <p className="usage-note usage-recorded">{recorded.map((line) => <span key={line}>{line}</span>)}</p>}
        {problem && <p className={`usage-note${account.problem === 'failed' ? ' is-problem' : ''}`} role="status">{problem}</p>}
        <div className="medo-launch-usage-rows"><UsageRows usage={account} now={now} count={settings.usageCount} /></div>
        {empty && !problem && <p className="usage-note">No limits reported</p>}
      </>}
  </section>;
}
