// =============================================================================
// speedtest.ts — Speedtest Data Contract (TypeScript)
// =============================================================================
// Types for Ookla speedtest-cli JSON output with -f json -p yes.
// Used by useSpeedtest hook and SpeedtestDialog component.
//
// Bandwidth values from the CLI are in BYTES per second.
// Conversion: Mbps = bandwidth * 8 / 1_000_000
// =============================================================================

// --- Progress Types (from -p yes output) ------------------------------------

/** First line emitted — contains server/ISP info before any test phase */
export interface SpeedtestTestStart {
  type: "testStart";
  timestamp: string;
  isp: string;
  interface: SpeedtestInterface;
  server: SpeedtestServer;
}

/** Ping measurement progress */
export interface SpeedtestPingProgress {
  type: "ping";
  timestamp: string;
  ping: {
    jitter: number;
    latency: number;
    progress: number; // 0.0 – 1.0
  };
}

/** Download measurement progress */
export interface SpeedtestDownloadProgress {
  type: "download";
  timestamp: string;
  download: {
    bandwidth: number; // bytes/sec
    bytes: number;
    elapsed: number; // ms
    latency?: { iqm: number };
    progress: number; // 0.0 – 1.0
  };
}

/** Upload measurement progress */
export interface SpeedtestUploadProgress {
  type: "upload";
  timestamp: string;
  upload: {
    bandwidth: number; // bytes/sec
    bytes: number;
    elapsed: number; // ms
    latency?: { iqm: number };
    progress: number; // 0.0 – 1.0
  };
}

/** Union of all progress line types */
export type SpeedtestProgressLine =
  | SpeedtestTestStart
  | SpeedtestPingProgress
  | SpeedtestDownloadProgress
  | SpeedtestUploadProgress
  | SpeedtestFinalResult;

// --- Final Result (last line of output) -------------------------------------

export interface SpeedtestFinalResult {
  type: "result";
  timestamp: string;
  ping: {
    jitter: number;
    latency: number;
    low: number;
    high: number;
  };
  download: {
    bandwidth: number; // bytes/sec
    bytes: number;
    elapsed: number;
    latency: {
      iqm: number;
      low: number;
      high: number;
      jitter: number;
    };
  };
  upload: {
    bandwidth: number; // bytes/sec
    bytes: number;
    elapsed: number;
    latency: {
      iqm: number;
      low: number;
      high: number;
      jitter: number;
    };
  };
  packetLoss: number; // percentage
  isp: string;
  interface: SpeedtestInterface;
  server: SpeedtestServer;
  result: {
    id: string;
    url: string;
    persisted: boolean;
  };
}

// --- Shared Sub-Types -------------------------------------------------------

export interface SpeedtestInterface {
  internalIp: string;
  name: string;
  macAddr: string;
  isVpn: boolean;
  externalIp: string;
}

export interface SpeedtestServer {
  id: number;
  host: string;
  port: number;
  name: string;
  location: string;
  country: string;
  ip: string;
}

// --- Server List Types -------------------------------------------------------

/** A nearby server from `speedtest --servers -f json` */
export interface SpeedtestServerEntry {
  id: number;
  host: string;
  port: number;
  name: string;
  location: string;
  country: string;
}

// --- CGI Response Types -----------------------------------------------------

/** GET /cgi-bin/.../speedtest_check.sh */
export interface SpeedtestCheckResponse {
  available: boolean;
}

/** GET /cgi-bin/.../speedtest_servers.sh */
export interface SpeedtestServersResponse {
  success: boolean;
  servers?: SpeedtestServerEntry[];
  error?: string;
  detail?: string;
}

/** POST /cgi-bin/.../speedtest_start.sh */
export interface SpeedtestStartResponse {
  success: boolean;
  pid?: number;
  error?: string;
  detail?: string;
}

/** GET /cgi-bin/.../speedtest_status.sh */
export type SpeedtestStatusResponse =
  | { status: "idle" }
  | {
      status: "running";
      /** Absent on the endpoint's lock-contention answer. */
      phase?: string;
      progress?: SpeedtestProgressLine | null;
    }
  | { status: "complete"; result: SpeedtestFinalResult }
  | { status: "error"; error: string; detail?: string };

// --- Archive + schedule (speedtest_history.sh) -------------------------------

/** What the radio looked like when a test finished. Every field may be null. */
export interface SpeedtestSnapshot {
  /** "LTE" | "NSA" | "SA" */
  rat: string | null;
  lte_rsrp: number | null;
  lte_sinr: number | null;
  nr_rsrp: number | null;
  nr_sinr: number | null;
  /** Lower case, e.g. "n41" */
  nr_band: string | null;
  /** Aggregated carriers (PCC + SCCs) */
  ca: number | null;
  /** Present only while the poller's L1 sampling is on */
  prb_mean: number | null;
  nr_mcs: number | null;
  nr_ri: number | null;
}

export type SpeedtestTrigger = "manual" | "scheduled";

/** One archived test. Rates are BITS per second, unlike the live CLI lines. */
export interface SpeedtestHistoryRow {
  /** Epoch seconds; 0 when the router clock was never set. */
  ts: number;
  trigger: SpeedtestTrigger;
  dl_bps: number;
  ul_bps: number;
  ping_ms: number;
  jitter_ms: number;
  server: string;
  bytes_dl: number;
  bytes_ul: number;
  snap: SpeedtestSnapshot | null;
}

export const SPEEDTEST_SCHEDULE_HOURS = [2, 4, 6, 12, 24] as const;
export type SpeedtestScheduleHours = (typeof SPEEDTEST_SCHEDULE_HOURS)[number];

export interface SpeedtestSchedule {
  enabled: boolean;
  interval_h: SpeedtestScheduleHours;
  /** Epoch seconds the next scheduled test is due, or null (not enabled / never ran) */
  next_ts: number | null;
}

/** GET /cgi-bin/.../speedtest_history.sh (rows newest LAST) */
export interface SpeedtestHistoryResponse {
  success: boolean;
  rows?: SpeedtestHistoryRow[];
  schedule?: SpeedtestSchedule;
  error?: string;
  detail?: string;
}

/** POST /cgi-bin/.../speedtest_history.sh */
export interface SpeedtestHistoryMutationResponse {
  success: boolean;
  schedule?: SpeedtestSchedule;
  error?: string;
  detail?: string;
}

// --- Utility Functions -------------------------------------------------------

/** Convert bytes/sec to Mbps */
export function bytesToMbps(bytesPerSec: number): number {
  return (bytesPerSec * 8) / 1_000_000;
}

/** Format Mbps for display, no unit (two decimals under 100 Mbps, one above). */
export function formatSpeed(bytesPerSec: number): string {
  const mbps = bytesToMbps(bytesPerSec);
  return mbps >= 100 ? mbps.toFixed(1) : mbps.toFixed(2);
}

/** Format bytes for data transferred display */
export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(0)} KB`;
  return `${bytes} B`;
}
