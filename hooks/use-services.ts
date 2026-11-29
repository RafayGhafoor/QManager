"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authFetch } from "@/lib/auth-fetch";
import type {
  ServiceHealth,
  ServiceId,
  ServiceState,
  ServicesResponse,
} from "@/types/services";

// =============================================================================
// useServices: health of the optional services present on this box
// =============================================================================
// GET /cgi-bin/quecmanager/system/services.sh, polled every 30 s and paused
// while the tab is hidden (a visible tab reads again the moment it returns).
// `data` is null until the first read; a failed poll keeps the last value.
// Unknown ids or states from a newer backend are dropped / mapped to "unknown"
// so the UI never renders an undefined row. See docs/features/services-health.md.
// =============================================================================

const ENDPOINT = "/cgi-bin/quecmanager/system/services.sh";
const POLL_MS = 30_000;

const KNOWN_IDS: readonly ServiceId[] = [
  "nanoproxy",
  "prx_tunnel",
  "smartdns",
  "video_optimizer",
  "data_call",
];
const KNOWN_STATES: readonly ServiceState[] = ["ok", "down", "off", "unknown"];

function parse(json: ServicesResponse): ServiceHealth[] | null {
  if (!json.success || !Array.isArray(json.services)) return null;
  const out: ServiceHealth[] = [];
  for (const s of json.services) {
    if (!KNOWN_IDS.includes(s.id as ServiceId)) continue;
    out.push({
      id: s.id as ServiceId,
      state: KNOWN_STATES.includes(s.state as ServiceState)
        ? (s.state as ServiceState)
        : "unknown",
      detail: typeof s.detail === "string" ? s.detail : "",
    });
  }
  return out;
}

export interface UseServicesReturn {
  data: ServiceHealth[] | null;
  isLoading: boolean;
  /** True once a read failed and no value has ever arrived. */
  isError: boolean;
  refresh: () => Promise<void>;
}

export function useServices(): UseServicesReturn {
  const [data, setData] = useState<ServiceHealth[] | null>(null);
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
      const json: ServicesResponse = await resp.json();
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
    // The first read fires even in a hidden tab so the surface can populate.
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
