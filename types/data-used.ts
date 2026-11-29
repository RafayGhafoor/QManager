// =============================================================================
// data-used.ts: types for the Data Used counter and the storage CGI
// =============================================================================
// Mirrors network/data_used.sh and system/storage.sh
// (docs/features/data-used.md).
// =============================================================================

/** One router-local day: [`YYYY-MM-DD`, download bytes, upload bytes]. */
export type DailyUsage = [date: string, rxBytes: number, txBytes: number];

/** Monthly data quota. `monthly_gb` null = no quota set. */
export interface DataQuota {
  monthly_gb: number | null;
  /** Day of the month the billing cycle restarts, 1 to 28. */
  reset_day: number;
}

/**
 * Fields every GET carries, available or not. Optional: an older backend does
 * not send them.
 */
export interface DataUsedExtras {
  /** Router-local-date totals, oldest first, at most 400, today last. */
  daily?: DailyUsage[];
  quota?: DataQuota;
}

/** POST network/data_used.sh `set_quota`. Omitted keys stay unchanged. */
export interface SetQuotaRequest {
  /** Positive number up to 100000, or null to clear the quota. */
  monthly_gb?: number | null;
  /** Integer 1 to 28. */
  reset_day?: number;
}

/**
 * A quota save's outcome. `error` is already translated (resolveErrorMessage)
 * and `code` is the CGI error slug; both null on success. Read them from the
 * returned result, never from hook state after the await. A null `error` on
 * failure means "use the caller's own generic copy" (transport failure).
 */
export interface DataUsedMutationResult {
  ok: boolean;
  error: string | null;
  code: string | null;
}

/** GET network/data_used.sh. `available` is false before the first sample. */
export type DataUsedResponse =
  | ({ success: true; available: false } & DataUsedExtras)
  | ({
      success: true;
      available: true;
      /** Download bytes since install. */
      rx_bytes: number;
      /** Upload bytes since install. */
      tx_bytes: number;
      /** Epoch seconds counting began; 0 when the clock read 1970. */
      since: number;
      /** Epoch seconds of the last sample; 0 when the clock read 1970. */
      updated: number;
      /** False while the cellular netdev is missing (counting paused). */
      iface_present: boolean;
      /** The counter has not been refreshed for 90 s (sampler stopped). */
      stale: boolean;
      /**
       * Where the last sample came from: `wds` is the modem's own per-call
       * counter (QMI WDS packet statistics, complete); `netdev` is the
       * default-route interface fallback, which can miss hardware-offloaded LAN
       * traffic.
       * Absent from older backends, read as `netdev`.
       */
      source?: DataUsedSource;
    } & DataUsedExtras);

export type DataUsedSource = "wds" | "netdev";

export interface DataUsed {
  rxBytes: number;
  txBytes: number;
  /** Epoch seconds, or null when unknown. */
  since: number | null;
  stale: boolean;
  source: DataUsedSource;
}

/** GET system/storage.sh */
export interface StorageResponse {
  success: boolean;
  storage: {
    mount: string;
    total_kb: number;
    used_kb: number;
    available_kb: number;
  } | null;
}
