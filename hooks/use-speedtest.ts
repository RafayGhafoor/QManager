import { useState, useEffect, useCallback, useSyncExternalStore } from "react";
import { authFetch } from "@/lib/auth-fetch";
import {
  INITIAL_SPEEDTEST_STATE,
  LIVE_INTERVAL_MS,
  asRunningPhase,
  createSpeedtestStore,
  isRunningPhase,
  type SpeedtestPhase,
  type SpeedtestPhaseFigures,
  type SpeedtestState,
} from "@/lib/speedtest-store";
import type { SpeedtestStep } from "@/lib/speedtest-phases";
import type {
  SpeedtestCheckResponse,
  SpeedtestStartResponse,
  SpeedtestStatusResponse,
  SpeedtestFinalResult,
  SpeedtestProgressLine,
  SpeedtestServerEntry,
  SpeedtestServersResponse,
} from "@/types/speedtest";

// =============================================================================
// useSpeedtest - Speedtest Lifecycle Hook
// =============================================================================
// A thin subscriber over the shared store in `lib/speedtest-store.ts`: the
// dashboard tile (`watch`) and the dialog used to each run their own poll loop;
// now there is ONE loop, paused while the tab is hidden, whose cadence is
// derived from the run state (live while running, a cheap heartbeat for a
// watcher, none otherwise). See that file for the scheduling rules.
//
// What stays per instance: the server picker (list, selection, loading/error)
// and the availability check (cached once per page load).
// =============================================================================

const CGI_BASE = "/cgi-bin/quecmanager/at_cmd";

// The store's names stay importable from here: the dialog's progress meter
// derives its transition duration from LIVE_INTERVAL_MS.
export { LIVE_INTERVAL_MS, asRunningPhase };
export type { SpeedtestPhase, SpeedtestPhaseFigures };

// -----------------------------------------------------------------------------
// The one store, wired to the network
// -----------------------------------------------------------------------------

async function fetchStatus(): Promise<SpeedtestStatusResponse | null> {
  const resp = await authFetch(`${CGI_BASE}/speedtest_status.sh`);
  if (!resp.ok) return null;
  return (await resp.json()) as SpeedtestStatusResponse;
}

async function postStart(
  serverId: number | null,
): Promise<SpeedtestStartResponse | null> {
  const body: Record<string, unknown> = {};
  if (serverId !== null) body.server_id = serverId;
  const resp = await authFetch(`${CGI_BASE}/speedtest_start.sh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) return null;
  return (await resp.json()) as SpeedtestStartResponse;
}

const store = createSpeedtestStore({
  fetchStatus,
  postStart,
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  visibility:
    typeof document === "undefined"
      ? undefined
      : {
          isHidden: () => document.visibilityState === "hidden",
          onChange: (listener) => {
            document.addEventListener("visibilitychange", listener);
            return () =>
              document.removeEventListener("visibilitychange", listener);
          },
        },
});

/** One availability read per page load, shared by every instance. */
let availabilityRead: Promise<boolean> | null = null;
function readAvailability(): Promise<boolean> {
  if (!availabilityRead) {
    availabilityRead = (async () => {
      try {
        const resp = await authFetch(`${CGI_BASE}/speedtest_check.sh`);
        if (!resp.ok) return false;
        const data: SpeedtestCheckResponse = await resp.json();
        return data.available;
      } catch {
        return false;
      }
    })();
  }
  return availabilityRead;
}

export interface UseSpeedtestOptions {
  /**
   * Poll continuously (at a cheap cadence) even when no test is running, so a
   * run started elsewhere - another tab, or the schedule - is picked up. The
   * dashboard tile sets this; the dialog does not.
   */
  watch?: boolean;
}

export interface UseSpeedtestReturn {
  /** Whether speedtest-cli binary is available on the system */
  isAvailable: boolean | null;
  /** Current phase of the speedtest lifecycle */
  phase: SpeedtestPhase;
  /** 0-1 progress within the current phase */
  progress: number;
  /** Latest progress data from the running test */
  currentProgress: SpeedtestProgressLine | null;
  /** Final result (persists after completion, also loaded from cache) */
  result: SpeedtestFinalResult | null;
  /** Error message if something went wrong */
  error: string | null;
  /** Backend error code of a failed run (e.g. "timeout"), for localised copy */
  errorCode: string | null;
  /** Which step was in flight when the run failed (null if it failed before any step) */
  failedAt: SpeedtestStep | null;
  /** Best-known figures from steps that completed before a failure */
  phaseFigures: SpeedtestPhaseFigures;
  /** Whether a test is actively running */
  isRunning: boolean;
  /** Nearby servers available for selection */
  servers: SpeedtestServerEntry[];
  /** Currently selected server ID (null = automatic) */
  selectedServer: number | null;
  /** Whether servers are being fetched */
  isLoadingServers: boolean;
  /** Set when the server list could not be fetched (the endpoint fails with HTTP 200) */
  serversError: boolean;
  /** Start a new speedtest */
  start: () => Promise<void>;
  /** Refresh status (detect a test running elsewhere, or load the cached result) */
  refreshStatus: () => Promise<void>;
  /** Fetch nearby servers */
  fetchServers: () => Promise<void>;
  /** Set server selection (null = automatic) */
  setSelectedServer: (id: number | null) => void;
}

export function useSpeedtest(
  options: UseSpeedtestOptions = {},
): UseSpeedtestReturn {
  const { watch = false } = options;

  const subscribe = useCallback(
    (cb: () => void) => store.subscribe(cb, watch),
    [watch],
  );
  const state: SpeedtestState = useSyncExternalStore(
    subscribe,
    store.getSnapshot,
    () => INITIAL_SPEEDTEST_STATE,
  );

  const [isAvailable, setIsAvailable] = useState<boolean | null>(null);
  const [servers, setServers] = useState<SpeedtestServerEntry[]>([]);
  const [selectedServer, setSelectedServer] = useState<number | null>(null);
  const [isLoadingServers, setIsLoadingServers] = useState(false);
  const [serversError, setServersError] = useState(false);

  useEffect(() => {
    let live = true;
    void readAvailability().then((ok) => {
      if (live) setIsAvailable(ok);
    });
    return () => {
      live = false;
    };
  }, []);

  // cgi_base.sh emits its failures as {"success":false,...} with HTTP 200, so
  // `resp.ok` is true on every failure mode this endpoint has: without an
  // explicit error flag the list silently collapses to "Automatic" only.
  const fetchServers = useCallback(async () => {
    setIsLoadingServers(true);
    setServersError(false);
    try {
      const resp = await authFetch(`${CGI_BASE}/speedtest_servers.sh`);
      if (!resp.ok) {
        setServersError(true);
        return;
      }
      const data: SpeedtestServersResponse = await resp.json();
      if (data.success && data.servers) setServers(data.servers);
      else setServersError(true);
    } catch {
      setServersError(true);
    } finally {
      setIsLoadingServers(false);
    }
  }, []);

  const start = useCallback(
    () => store.start(selectedServer),
    [selectedServer],
  );
  const refreshStatus = useCallback(() => store.refresh(), []);

  return {
    isAvailable,
    phase: state.phase,
    progress: state.progress,
    currentProgress: state.currentProgress,
    result: state.result,
    error: state.error,
    errorCode: state.errorCode,
    failedAt: state.failedAt,
    phaseFigures: state.phaseFigures,
    isRunning: isRunningPhase(state.phase),
    servers,
    selectedServer,
    isLoadingServers,
    serversError,
    start,
    refreshStatus,
    fetchServers,
    setSelectedServer,
  };
}
