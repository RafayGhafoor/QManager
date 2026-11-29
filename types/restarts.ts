/** GET system/restarts.sh */
export type RestartCause = "power_loss" | "restart" | "planned" | "unknown";

export interface RestartRow {
  /** Epoch seconds of the boot. */
  boot_ts: number;
  last_alive_ts: number | null;
  /** Seconds the box was down before this boot, null when unknown. */
  down_sec: number | null;
  cause: RestartCause;
}

export type RestartCounts = Record<RestartCause, number>;

export interface RestartsResponse {
  success: boolean;
  last: RestartRow | null;
  counts_7d: RestartCounts;
  uptime_s: number;
  /** false = the wall clock is not trusted yet; counts then cover the last 50 rows, not 7 days. */
  clock_ok: boolean;
}

export interface Restarts {
  last: RestartRow | null;
  counts7d: RestartCounts;
  uptimeS: number;
  clockOk: boolean;
}
