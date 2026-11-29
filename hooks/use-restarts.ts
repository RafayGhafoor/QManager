"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authFetch } from "@/lib/auth-fetch";
import type {
  RestartCause,
  RestartCounts,
  RestartRow,
  Restarts,
  RestartsResponse,
} from "@/types/restarts";

// =============================================================================
// useRestarts: last restart + 7-day counts (boot_log.jsonl summary)
// =============================================================================
// GET /cgi-bin/quecmanager/system/restarts.sh, polled every 60 s and paused
// while the tab is hidden. `data` is null until the first read; a failed poll
// keeps the last value. `clockOk: false` means the counts cover the last 50
// boots rather than 7 days (the wall clock is not trusted yet).
// See docs/features/services-health.md.
// =============================================================================

const ENDPOINT = "/cgi-bin/quecmanager/system/restarts.sh";
const POLL_MS = 60_000;

const CAUSES: readonly RestartCause[] = [
  "power_loss",
  "restart",
  "planned",
  "unknown",
];

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function parseRow(r: RestartRow | null | undefined): RestartRow | null {
  if (!r || typeof r.boot_ts !== "number") return null;
  return {
    boot_ts: r.boot_ts,
    last_alive_ts: typeof r.last_alive_ts === "number" ? r.last_alive_ts : null,
    down_sec: typeof r.down_sec === "number" ? r.down_sec : null,
    cause: CAUSES.includes(r.cause) ? r.cause : "unknown",
  };
}

function parse(json: RestartsResponse): Restarts | null {
  if (!json.success) return null;
  const counts = {} as RestartCounts;
  for (const c of CAUSES) counts[c] = num(json.counts_7d?.[c]);
  return {
    last: parseRow(json.last),
    counts7d: counts,
    uptimeS: num(json.uptime_s),
    clockOk: json.clock_ok === true,
  };
}

export interface UseRestartsReturn {
  data: Restarts | null;
  isLoading: boolean;
  isError: boolean;
  refresh: () => Promise<void>;
}

export function useRestarts(): UseRestartsReturn {
  const [data, setData] = useState<Restarts | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isError, setIsError] = useState(false);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  const fetchData = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const resp = await authFetch(ENDPOINT);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json: RestartsResponse = await resp.json();
      if (!mountedRef.current) return;
      const next = parse(json);
      if (next) {
        setData(next);
        setIsError(false);
      } else {
        setIsError(true);
      }
    } catch {
      if (mountedRef.current) setIsError(true);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void fetchData();
    const tick = () => {
      if (document.hidden) return;
      void fetchData();
    };
    const onVisibility = () => {
      if (!document.hidden) void fetchData();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const id = window.setInterval(tick, POLL_MS);
    return () => {
      mountedRef.current = false;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [fetchData]);

  return { data, isLoading, isError, refresh: fetchData };
}
