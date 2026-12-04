"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authFetch } from "@/lib/auth-fetch";
import { startVisibleInterval } from "@/lib/visible-interval";
import type { MutationResult } from "@/types/mutation-result";
import type { LanClientsStatus } from "@/types/lan-clients";

// =============================================================================
// useLanClients — LAN device list + internet block (network/lan_clients.sh)
// =============================================================================
// Polls every 15 s while the tab is visible (startVisibleInterval: hidden tabs
// read nothing). `pendingMac` marks the row whose block/unblock is in flight so
// only that row's control waits.
// =============================================================================

const ENDPOINT = "/cgi-bin/quecmanager/network/lan_clients.sh";
const POLL_MS = 15_000;

const UNMOUNTED: MutationResult = { ok: false, code: null, error: null };
const TRANSPORT_FAILED: MutationResult = { ok: false, code: "network_error", error: null };

export interface UseLanClientsReturn {
  status: LanClientsStatus | null;
  isLoading: boolean;
  readFailed: boolean;
  /** MAC whose block/unblock request is in flight, or null. */
  pendingMac: string | null;
  setBlocked: (mac: string, blocked: boolean) => Promise<MutationResult>;
  refresh: () => void;
}

export function useLanClients(): UseLanClientsReturn {
  const [status, setStatus] = useState<LanClientsStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [readFailed, setReadFailed] = useState(false);
  const [pendingMac, setPendingMac] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const fetchStatus = useCallback(async () => {
    try {
      const resp = await authFetch(ENDPOINT);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      if (!mountedRef.current) return;
      if (json?.success) {
        setStatus(json as LanClientsStatus);
        setReadFailed(false);
      } else {
        setReadFailed(true);
      }
    } catch {
      if (mountedRef.current) setReadFailed(true);
    } finally {
      if (mountedRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const stop = startVisibleInterval(fetchStatus, POLL_MS);
    return () => {
      mountedRef.current = false;
      stop();
    };
  }, [fetchStatus]);

  const setBlocked = useCallback(
    async (mac: string, blocked: boolean): Promise<MutationResult> => {
      setPendingMac(mac);
      try {
        const resp = await authFetch(ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: blocked ? "block" : "unblock", mac }),
        });
        if (!resp.ok) return TRANSPORT_FAILED;
        const json = await resp.json();
        if (!mountedRef.current) return UNMOUNTED;
        if (!json?.success) {
          return {
            ok: false,
            code: typeof json?.error === "string" ? json.error : null,
            error: typeof json?.detail === "string" ? json.detail : null,
          };
        }
        setStatus(json as LanClientsStatus);
        setReadFailed(false);
        return { ok: true, code: null, error: null };
      } catch {
        return TRANSPORT_FAILED;
      } finally {
        if (mountedRef.current) setPendingMac(null);
      }
    },
    [],
  );

  const refresh = useCallback(() => {
    void fetchStatus();
  }, [fetchStatus]);

  return { status, isLoading, readFailed, pendingMac, setBlocked, refresh };
}
