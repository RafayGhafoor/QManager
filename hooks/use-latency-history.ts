"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { authFetch } from "@/lib/auth-fetch";
import type { PingHistoryEntry } from "@/types/modem-status";

// =============================================================================
// useLatencyHistory — Polling Hook for Ping History Chart
// =============================================================================
// Fetches the ping history NDJSON (converted to JSON array by the CGI endpoint)
// at a 30-second interval: one full read, then only newer rows (`?since=`). Historical data does not need real-time refresh.
// Polling pauses while the tab is hidden and resumes (with one immediate read)
// when it becomes visible again.
//
// Returns raw PingHistoryEntry array for the component to aggregate into
// hourly, 12-hour, and daily buckets.
//
// Usage:
//   const { data, isLoading, error, refresh } = useLatencyHistory();
// =============================================================================

/** CGI endpoint that serves the NDJSON file as a JSON array */
const HISTORY_ENDPOINT =
  "/cgi-bin/quecmanager/at_cmd/fetch_ping_history.sh";

/** Poll every 30s — historical data does not need real-time cadence */
const DEFAULT_POLL_INTERVAL = 30_000;

/**
 * The ring is 24 h of 10 s probes (~700 KB). After one full read, each poll
 * asks only for rows newer than the last one held (`?since=`), and a full read
 * every RESYNC_MS re-aligns with the ring (daemon restart, rows the ring has
 * dropped). A server that ignores `since` still works: rows are merged by ts.
 */
const RESYNC_MS = 30 * 60_000;

export interface UseLatencyHistoryOptions {
  /** Polling interval in ms (default: 30000) */
  pollInterval?: number;
  /** Whether polling is active (default: true) */
  enabled?: boolean;
}

export interface UseLatencyHistoryReturn {
  /** Raw history entries from backend (oldest first) */
  data: PingHistoryEntry[];
  /** True during the very first fetch */
  isLoading: boolean;
  /** Error message if the last fetch failed */
  error: string | null;
  /** Manually trigger an immediate refresh */
  refresh: () => void;
}

export function useLatencyHistory(
  options: UseLatencyHistoryOptions = {}
): UseLatencyHistoryReturn {
  const { pollInterval = DEFAULT_POLL_INTERVAL, enabled = true } = options;

  const [data, setData] = useState<PingHistoryEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Rows held (oldest first), the time of the last full read, the ring's
  // length at that read (the trim cap), and an in-flight guard so a slow
  // answer is never overtaken by the next tick.
  const rowsRef = useRef<PingHistoryEntry[]>([]);
  const fullAtRef = useRef(0);
  const capRef = useRef(0);
  const inFlightRef = useRef(false);

  const fetchHistory = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const held = rowsRef.current;
      const lastTs = held.length ? held[held.length - 1].ts : 0;
      const full = !lastTs || Date.now() - fullAtRef.current > RESYNC_MS;
      const url = full ? HISTORY_ENDPOINT : `${HISTORY_ENDPOINT}?since=${lastTs}`;
      const response = await authFetch(url);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const json: PingHistoryEntry[] = await response.json();

      if (!mountedRef.current) return;

      let next: PingHistoryEntry[];
      if (full) {
        next = json;
        fullAtRef.current = Date.now();
        capRef.current = json.length;
      } else {
        const fresh = json.filter((e) => e.ts > lastTs);
        if (fresh.length === 0) {
          setError(null);
          setIsLoading(false);
          return;
        }
        next = held.concat(fresh);
        const cap = Math.max(capRef.current, 1);
        if (next.length > cap) next = next.slice(next.length - cap);
      }
      rowsRef.current = next;

      setData(next);
      setError(null);
      setIsLoading(false);
    } catch (err) {
      if (!mountedRef.current) return;

      const message =
        err instanceof Error
          ? err.message
          : "Failed to fetch ping history";
      setError(message);
      setIsLoading(false);
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  const refresh = useCallback(() => {
    fetchHistory();
  }, [fetchHistory]);

  useEffect(() => {
    mountedRef.current = true;

    if (!enabled) {
      return () => {
        mountedRef.current = false;
      };
    }

    const stop = () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
    const start = () => {
      if (!intervalRef.current) {
        intervalRef.current = setInterval(fetchHistory, pollInterval);
      }
    };
    // A hidden tab reads nothing (known-issues 15): the device has one core and
    // nobody is looking at the strips. Becoming visible reads once at once —
    // the answer aged while the tab was away — and then resumes the cadence.
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        fetchHistory();
        start();
      } else {
        stop();
      }
    };

    if (document.visibilityState === "visible") {
      fetchHistory();
      start();
    }
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      mountedRef.current = false;
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [fetchHistory, pollInterval, enabled]);

  return { data, isLoading, error, refresh };
}
