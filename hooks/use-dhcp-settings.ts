"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authFetch } from "@/lib/auth-fetch";
import type { MutationResult } from "@/types/mutation-result";
import type { DhcpSettings, DhcpStatus } from "@/types/lan-clients";

// =============================================================================
// useDhcpSettings — read and save the LAN DHCP server (network/dhcp.sh)
// =============================================================================
// Read once on mount and on refresh; no polling (the settings only change when
// someone saves them). Every POST (settings, reserve, unreserve) returns the
// re-read state, which re-bases the page.
// =============================================================================

const ENDPOINT = "/cgi-bin/quecmanager/network/dhcp.sh";

const UNMOUNTED: MutationResult = { ok: false, code: null, error: null };
const TRANSPORT_FAILED: MutationResult = { ok: false, code: "network_error", error: null };

export interface UseDhcpSettingsReturn {
  status: DhcpStatus | null;
  isLoading: boolean;
  isSaving: boolean;
  /** The last read failed (no translated text: the card owns its copy). */
  readFailed: boolean;
  save: (settings: DhcpSettings) => Promise<MutationResult>;
  /** Give `mac` a fixed address (and optionally a name). */
  reserve: (mac: string, ip: string, name: string) => Promise<MutationResult>;
  /** Remove the fixed address for `mac`. */
  unreserve: (mac: string) => Promise<MutationResult>;
  refresh: () => void;
}

export function useDhcpSettings(): UseDhcpSettingsReturn {
  const [status, setStatus] = useState<DhcpStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const mountedRef = useRef(true);

  const fetchStatus = useCallback(async () => {
    try {
      const resp = await authFetch(ENDPOINT);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      if (!mountedRef.current) return;
      if (json?.success) {
        setStatus(json as DhcpStatus);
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
    void fetchStatus();
    return () => {
      mountedRef.current = false;
    };
  }, [fetchStatus]);

  const post = useCallback(async (body: object): Promise<MutationResult> => {
    setIsSaving(true);
    try {
      const resp = await authFetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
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
      setStatus(json as DhcpStatus);
      setReadFailed(false);
      return { ok: true, code: null, error: null };
    } catch {
      return TRANSPORT_FAILED;
    } finally {
      if (mountedRef.current) setIsSaving(false);
    }
  }, []);

  const save = useCallback((settings: DhcpSettings) => post(settings), [post]);
  const reserve = useCallback(
    (mac: string, ip: string, name: string) => post({ action: "reserve", mac, ip, name }),
    [post],
  );
  const unreserve = useCallback(
    (mac: string) => post({ action: "unreserve", mac }),
    [post],
  );

  const refresh = useCallback(() => {
    void fetchStatus();
  }, [fetchStatus]);

  return { status, isLoading, isSaving, readFailed, save, reserve, unreserve, refresh };
}
