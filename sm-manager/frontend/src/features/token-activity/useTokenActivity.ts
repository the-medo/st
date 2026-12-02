import { useEffect } from "react";
import { usePoll } from "../../lib/api";
import type { Activity } from "./calendar";

export function useTokenActivity() {
  const { data, error, refresh } = usePoll<Activity>(
    "/api/agent-token-activity",
    60 * 60 * 1000,
    true,
    "when-stale",
  );
  // On first install the initial response can arrive while the backfill is running.
  useEffect(() => {
    if (!data?.indexing || data.updated_at !== null) return;
    const timer = setTimeout(refresh, 5000);
    return () => clearTimeout(timer);
  }, [data, refresh]);
  return { data, error, refresh };
}
