"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { startVisibleInterval } from "@/lib/visible-interval";
import { authFetch } from "@/lib/auth-fetch";
import type { StorageResponse } from "@/types/data-used";
import type { StorageInstall, StorageInstallResponse } from "@/types/storage";

// =============================================================================
// useStorage: usage of the modem's writable volume (ledger B5.22)
// =============================================================================
// GET /cgi-bin/quecmanager/system/storage.sh, polled every 30 s (one df per
// request; storage moves slowly). `data` is null until read or when df failed.
// `install` is the update headroom (null until read or on a build without the
// guard): `ok: false` means Software Update would refuse (ota_insufficient_space).
// =============================================================================

const ENDPOINT = "/cgi-bin/quecmanager/system/storage.sh";
const POLL_MS = 30_000;

export interface StorageUsage {
  totalKb: number;
  usedKb: number;
}

export interface UseStorageReturn {
  data: StorageUsage | null;
  install: StorageInstall | null;
  isLoading: boolean;
}

function toInstall(i: StorageInstallResponse | undefined): StorageInstall | null {
  if (!i || typeof i.required_kb !== "number") return null;
  return {
    freeKb: typeof i.free_kb === "number" ? i.free_kb : null,
    requiredKb: i.required_kb,
    ok: i.ok !== false,
  };
}

export function useStorage(): UseStorageReturn {
  const [data, setData] = useState<StorageUsage | null>(null);
  const [install, setInstall] = useState<StorageInstall | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const mountedRef = useRef(true);

  const fetchData = useCallback(async () => {
    try {
      const resp = await authFetch(ENDPOINT);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json: StorageResponse & { install?: StorageInstallResponse } =
        await resp.json();
      if (!mountedRef.current) return;
      const s = json.success ? json.storage : null;
      setInstall(json.success ? toInstall(json.install) : null);
      setData(
        s && s.total_kb > 0 ? { totalKb: s.total_kb, usedKb: s.used_kb } : null,
      );
    } catch {
      // Keep the last value; the next poll retries.
    } finally {
      if (mountedRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const stop = startVisibleInterval(fetchData, POLL_MS);
    return () => {
      mountedRef.current = false;
      stop();
    };
  }, [fetchData]);

  return { data, install, isLoading };
}
