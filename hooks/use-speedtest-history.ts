import { useCallback, useEffect, useRef, useState } from "react";

import { authFetch } from "@/lib/auth-fetch";
import type {
  SpeedtestHistoryMutationResponse,
  SpeedtestHistoryResponse,
  SpeedtestHistoryRow,
  SpeedtestSchedule,
  SpeedtestScheduleHours,
} from "@/types/speedtest";

// =============================================================================
// useSpeedtestHistory - the speed test archive and its schedule
// =============================================================================
// Reads `speedtest_history.sh` once when wanted (the History view opens, and
// again when a run completes: `refreshKey`). It does not poll: the archive
// gains a row per test, and a test already notifies this hook through the run
// store. Mutations return their result (the call's own `error` / `detail`) so
// the caller can toast the terminal moment from the handler.
// =============================================================================

const ENDPOINT = "/cgi-bin/quecmanager/at_cmd/speedtest_history.sh";

export interface SpeedtestMutationResult {
  ok: boolean;
  error?: string;
  detail?: string;
}

export interface UseSpeedtestHistoryOptions {
  /** Whether reading is wanted at all (the History view is showing). */
  enabled?: boolean;
  /** Changes when a test finishes; a new value re-reads. */
  refreshKey?: unknown;
}

export interface UseSpeedtestHistoryReturn {
  /** Rows, NEWEST LAST (the order the archive is in). Null until the first read. */
  rows: SpeedtestHistoryRow[] | null;
  schedule: SpeedtestSchedule | null;
  isLoading: boolean;
  /** The read failed and there is nothing to show. */
  hasError: boolean;
  refresh: () => Promise<void>;
  setSchedule: (
    enabled: boolean,
    intervalH: SpeedtestScheduleHours,
  ) => Promise<SpeedtestMutationResult>;
  clearHistory: () => Promise<SpeedtestMutationResult>;
}

export function useSpeedtestHistory(
  options: UseSpeedtestHistoryOptions = {},
): UseSpeedtestHistoryReturn {
  const { enabled = true, refreshKey } = options;

  const [rows, setRows] = useState<SpeedtestHistoryRow[] | null>(null);
  const [schedule, setScheduleState] = useState<SpeedtestSchedule | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    setIsLoading(true);
    try {
      const resp = await authFetch(ENDPOINT);
      const data: SpeedtestHistoryResponse | null = resp.ok
        ? await resp.json()
        : null;
      // Only the newest read may land.
      if (!mountedRef.current || seq !== seqRef.current) return;
      if (data?.success && Array.isArray(data.rows)) {
        setRows(data.rows);
        if (data.schedule) setScheduleState(data.schedule);
        setHasError(false);
      } else {
        setHasError(true);
      }
    } catch {
      if (mountedRef.current && seq === seqRef.current) setHasError(true);
    } finally {
      if (mountedRef.current && seq === seqRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refreshKey, refresh]);

  const post = useCallback(
    async (body: Record<string, unknown>) => {
      try {
        const resp = await authFetch(ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!resp.ok) return { ok: false, data: null };
        const data: SpeedtestHistoryMutationResponse = await resp.json();
        return { ok: data.success === true, data };
      } catch {
        return { ok: false, data: null };
      }
    },
    [],
  );

  const setSchedule = useCallback(
    async (
      nextEnabled: boolean,
      intervalH: SpeedtestScheduleHours,
    ): Promise<SpeedtestMutationResult> => {
      const { ok, data } = await post({
        action: "set_schedule",
        enabled: nextEnabled,
        interval_h: intervalH,
      });
      if (ok && data?.schedule && mountedRef.current) {
        setScheduleState(data.schedule);
      }
      return { ok, error: data?.error, detail: data?.detail };
    },
    [post],
  );

  const clearHistory = useCallback(async (): Promise<SpeedtestMutationResult> => {
    const { ok, data } = await post({ action: "clear_history" });
    if (ok && mountedRef.current) setRows([]);
    return { ok, error: data?.error, detail: data?.detail };
  }, [post]);

  return {
    rows,
    schedule,
    isLoading,
    hasError,
    refresh,
    setSchedule,
    clearHistory,
  };
}
