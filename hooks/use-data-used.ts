"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { startVisibleInterval } from "@/lib/visible-interval";
import { authFetch } from "@/lib/auth-fetch";
import { resolveErrorMessage } from "@/lib/i18n/resolve-error";
import type {
  DailyUsage,
  DataQuota,
  DataUsed,
  DataUsedMutationResult,
  DataUsedResponse,
  SetQuotaRequest,
} from "@/types/data-used";

// =============================================================================
// useDataUsed: the persistent Data Used total, its daily series and the quota
// =============================================================================
// GET /cgi-bin/quecmanager/network/data_used.sh (polled every 10 s). The total
// runs from install; there is no reset.
//
// The sampler refreshes every 30 s; 10 s keeps the card within a third of a
// sample. A failed poll keeps the last value and sets `error` (cleared by the
// next good answer), so a surface with nothing to show can say the read failed
// instead of passing it off as "no totals yet". `data` is null until a sample
// exists or while the counter is unavailable.
//
// `daily` (router-local-date totals, oldest first, today last) and `quota` come
// with every GET, available counter or not; both stay empty / null from a
// backend that predates them. `setQuota` POSTs `{action:"set_quota"}` and
// returns its outcome as a result (the caller owns the toast), then refreshes.
// =============================================================================

const ENDPOINT = "/cgi-bin/quecmanager/network/data_used.sh";
const POLL_MS = 10_000;

const SUCCEEDED: DataUsedMutationResult = { ok: true, error: null, code: null };
const UNMOUNTED: DataUsedMutationResult = { ok: false, error: null, code: null };
const TRANSPORT_FAILED: DataUsedMutationResult = {
  ok: false,
  error: null,
  code: null,
};

export interface UseDataUsedReturn {
  data: DataUsed | null;
  /** Router-local-date totals, oldest first. Empty until the first answer. */
  daily: DailyUsage[];
  /** Monthly quota, null until the first answer (or from an older backend). */
  quota: DataQuota | null;
  isLoading: boolean;
  /**
   * True while the last read failed (transport, HTTP status or an unsuccessful
   * envelope). The last good `data`, `daily` and `quota` stay; a consumer with
   * nothing to show renders its error state and offers `refresh`.
   */
  error: boolean;
  isSaving: boolean;
  setQuota: (request: SetQuotaRequest) => Promise<DataUsedMutationResult>;
  refresh: () => Promise<void>;
}

function toDataUsed(json: DataUsedResponse): DataUsed | null {
  if (!json.success || !json.available) return null;
  return {
    rxBytes: json.rx_bytes,
    txBytes: json.tx_bytes,
    since: json.since > 0 ? json.since : null,
    stale: json.stale,
    source: json.source === "wds" ? "wds" : "netdev",
  };
}

export function useDataUsed(): UseDataUsedReturn {
  const { t } = useTranslation("errors");
  const [data, setData] = useState<DataUsed | null>(null);
  const [daily, setDaily] = useState<DailyUsage[]>([]);
  const [quota, setQuotaState] = useState<DataQuota | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  const fetchData = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const resp = await authFetch(ENDPOINT);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json: DataUsedResponse = await resp.json();
      if (!mountedRef.current) return;
      setData(toDataUsed(json));
      if (json.success) {
        if (json.daily) setDaily(json.daily);
        if (json.quota) setQuotaState(json.quota);
      }
      setError(!json.success);
    } catch {
      // Keep the last value, say the read failed; the next poll retries.
      if (mountedRef.current) setError(true);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setIsLoading(false);
    }
  }, []);

  const setQuota = useCallback(
    async (request: SetQuotaRequest): Promise<DataUsedMutationResult> => {
      setIsSaving(true);
      try {
        const resp = await authFetch(ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "set_quota", ...request }),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const json: {
          success?: boolean;
          error?: unknown;
          quota?: DataQuota;
        } = await resp.json();
        if (!mountedRef.current) return UNMOUNTED;
        if (!json.success) {
          const code =
            typeof json.error === "string" && json.error !== ""
              ? json.error
              : null;
          const message = code ? resolveErrorMessage(t, code, undefined, "") : "";
          return { ok: false, error: message || null, code };
        }
        if (json.quota) setQuotaState(json.quota);
        return SUCCEEDED;
      } catch {
        return TRANSPORT_FAILED;
      } finally {
        if (mountedRef.current) setIsSaving(false);
      }
    },
    [t],
  );

  useEffect(() => {
    mountedRef.current = true;
    const stop = startVisibleInterval(fetchData, POLL_MS);
    return () => {
      mountedRef.current = false;
      stop();
    };
  }, [fetchData]);

  return {
    data,
    daily,
    quota,
    isLoading,
    error,
    isSaving,
    setQuota,
    refresh: fetchData,
  };
}
