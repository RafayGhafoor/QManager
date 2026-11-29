import type { SpeedtestStep } from "@/lib/speedtest-phases";
import type {
  SpeedtestFinalResult,
  SpeedtestProgressLine,
  SpeedtestStartResponse,
  SpeedtestStatusResponse,
} from "@/types/speedtest";

// =============================================================================
// Speedtest store — ONE poller for every consumer of a test run
// =============================================================================
// The dashboard tile (`watch`) and the dialog both used to mount their own
// `useSpeedtest()`, each running its own poll loop against `speedtest_status.sh`
// - two requests per 500 ms tick on a CPU that Ookla is already saturating.
// This store owns the run state and the single loop; every hook instance is a
// subscriber. Modelled on `lib/modem-status-store.ts` (ledger B5.28).
//
//   - The loop runs while a test is in flight (LIVE_INTERVAL_MS) or while at
//     least one subscriber WATCHES (DETECT_INTERVAL_MS, to notice a run started
//     elsewhere - or by the schedule). Nobody watching and nothing running: no
//     polling at all.
//   - setTimeout, NOT setInterval: under load the endpoint can take ~30 s to
//     answer, and an interval would stack requests onto a saturated core. The
//     next poll is booked only after the current one settles.
//   - The loop PAUSES while the tab is hidden (every request refreshes the
//     router's UI heartbeat and pins the poller in its `active` tier); it
//     resumes with an immediate poll on becoming visible.
//   - The state is kept when the last subscriber leaves, so a reopened dialog
//     shows the last run instead of a blank.
// =============================================================================

/** Cadence while a test is actively running; the dialog's meter is timed to it. */
export const LIVE_INTERVAL_MS = 500;
/** Cadence for `watch` subscribers just checking whether a run has appeared. */
export const DETECT_INTERVAL_MS = 10_000;
/**
 * Ookla's ping phase finishes inside one second, so at the live cadence it
 * would be gone in a frame or two. Hold it on screen this long so the
 * three-step sequence reads as three steps. Presentation only.
 */
export const PING_FLOOR_MS = 600;

export type SpeedtestPhase =
  | "idle"
  | "initializing"
  | "ping"
  | "download"
  | "upload"
  | "complete"
  | "error";

/** Last bandwidth seen per phase (bytes/s), so a failed run can report what it managed. */
export interface SpeedtestPhaseFigures {
  download?: number;
  upload?: number;
}

export interface SpeedtestState {
  phase: SpeedtestPhase;
  /** 0-1 progress within the current phase */
  progress: number;
  currentProgress: SpeedtestProgressLine | null;
  result: SpeedtestFinalResult | null;
  /** Backend detail for a failed run (machine voice) */
  error: string | null;
  /** Backend error code, e.g. "timeout" - lets the UI pick its own sentence */
  errorCode: string | null;
  failedAt: SpeedtestStep | null;
  phaseFigures: SpeedtestPhaseFigures;
}

export const INITIAL_SPEEDTEST_STATE: SpeedtestState = {
  phase: "idle",
  progress: 0,
  currentProgress: null,
  result: null,
  error: null,
  errorCode: null,
  failedAt: null,
  phaseFigures: {},
};

export function isRunningPhase(p: SpeedtestPhase): boolean {
  return (
    p === "initializing" || p === "ping" || p === "download" || p === "upload"
  );
}

/**
 * The status endpoint's `phase`, narrowed to one the store can adopt.
 *
 * The CGI's contract is deliberately looser than `SpeedtestPhase`: it answers
 * `"running"` (or no phase at all, its lock-contention answer) when the last
 * line is not a step it models. Returning null for those is the point: an
 * unknown string in `phase` would make `isRunning` false and stop the loop
 * mid-run.
 */
export function asRunningPhase(p: unknown): SpeedtestPhase | null {
  switch (p) {
    case "initializing":
    case "ping":
    case "download":
    case "upload":
      return p;
    default:
      return null;
  }
}

/** Narrow a phase to a step chip, or null when the phase is off-sequence. */
export function asStep(p: SpeedtestPhase): SpeedtestStep | null {
  return p === "ping" || p === "download" || p === "upload" ? p : null;
}

export interface SpeedtestStoreDeps {
  /** One status read; null on a transport failure (the loop just retries). */
  fetchStatus: () => Promise<SpeedtestStatusResponse | null>;
  /** The start POST; throws on a transport failure, null on a non-2xx. */
  postStart: (serverId: number | null) => Promise<SpeedtestStartResponse | null>;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  /** Omit to poll regardless of visibility (tests, non-browser hosts). */
  visibility?: {
    isHidden: () => boolean;
    onChange: (listener: () => void) => () => void;
  };
}

interface Subscriber {
  listener: () => void;
  watch: boolean;
}

export function createSpeedtestStore(deps: SpeedtestStoreDeps) {
  let state: SpeedtestState = INITIAL_SPEEDTEST_STATE;
  const subscribers = new Set<Subscriber>();
  let timer: unknown = null;
  let inFlight = false;
  /** True while start()'s POST is in flight: answers about the PREVIOUS run are ignored. */
  let starting = false;
  let pingShownAt: number | null = null;
  let deferred: unknown = null;
  let hidden = false;
  let stopVisibility: (() => void) | null = null;

  const emit = () => {
    for (const s of Array.from(subscribers)) s.listener();
  };

  const set = (patch: Partial<SpeedtestState>) => {
    state = { ...state, ...patch };
    emit();
  };

  // ---------------------------------------------------------------------------
  // Phase application, with the ping floor
  // ---------------------------------------------------------------------------
  const commitPhase = (p: SpeedtestPhase, extra?: Partial<SpeedtestState>) => {
    if (p === "ping" && pingShownAt === null) pingShownAt = deps.now();
    if (p !== "ping") pingShownAt = null;
    // A run that is not the one we were following starts clean: the previous
    // run's failure and salvaged figures must not leak into it.
    const entering = isRunningPhase(p) && !isRunningPhase(state.phase);
    state = {
      ...state,
      ...(entering
        ? { error: null, errorCode: null, failedAt: null, phaseFigures: {} }
        : null),
      ...extra,
      phase: p,
    };
    emit();
  };

  const applyPhase = (next: SpeedtestPhase, extra?: Partial<SpeedtestState>) => {
    if (deferred !== null) {
      deps.clearTimeout(deferred);
      deferred = null;
    }
    const leavingPing =
      state.phase === "ping" && next !== "ping" && next !== "error";
    const shownFor =
      pingShownAt !== null ? deps.now() - pingShownAt : Number.POSITIVE_INFINITY;
    if (leavingPing && shownFor < PING_FLOOR_MS) {
      // The figures belong to the new step and land now; only the phase (the
      // label and the step chips) waits for the floor.
      if (extra) set(extra);
      deferred = deps.setTimeout(() => {
        deferred = null;
        commitPhase(next);
      }, PING_FLOOR_MS - shownFor);
      return;
    }
    commitPhase(next, extra);
  };

  // ---------------------------------------------------------------------------
  // Applying a status answer
  // ---------------------------------------------------------------------------
  const applyStatus = (data: SpeedtestStatusResponse) => {
    if (starting && data.status !== "running") return;

    switch (data.status) {
      case "idle":
        // A run we were following cannot end in "idle": a finished run leaves
        // a result and a failed one an error until the next start. Idle here
        // means the verdict was lost; report a failure rather than silently
        // dropping back to the start view.
        if (isRunningPhase(state.phase)) {
          applyPhase("error", {
            failedAt: asStep(state.phase),
            error: "Process exited without producing results",
            errorCode: "speedtest_failed",
            currentProgress: null,
          });
        }
        break;

      case "running": {
        const next = asRunningPhase(data.phase);
        const patch: Partial<SpeedtestState> = {};
        const p = data.progress;
        if (p && typeof p === "object") {
          patch.currentProgress = p;
          if (p.type === "ping") patch.progress = p.ping.progress;
          else if (p.type === "download") {
            patch.progress = p.download.progress;
            patch.phaseFigures = {
              ...state.phaseFigures,
              download: p.download.bandwidth,
            };
          } else if (p.type === "upload") {
            patch.progress = p.upload.progress;
            patch.phaseFigures = {
              ...state.phaseFigures,
              upload: p.upload.bandwidth,
            };
          } else patch.progress = 0;
        }
        // No phase (lock contention) or an unrecognised one keeps the phase we
        // already have; defaulting to "initializing" would snap a download back
        // to "Connecting" every time the lock was busy.
        if (next) applyPhase(next, patch);
        else if (!isRunningPhase(state.phase)) applyPhase("initializing", patch);
        else if (Object.keys(patch).length > 0) set(patch);
        break;
      }

      case "complete":
        applyPhase("complete", {
          progress: 1,
          result: data.result,
          currentProgress: null,
        });
        break;

      case "error":
        // Only a run we were following ends in the error view. A stale error
        // (a scheduled run that timed out overnight) is kept by the backend
        // until the next start; showing it every time the dialog opens, and
        // overwriting `failedAt` on each 10 s watch poll, would be wrong.
        if (isRunningPhase(state.phase)) {
          applyPhase("error", {
            failedAt: asStep(state.phase),
            error: data.detail || data.error,
            errorCode: data.error,
            currentProgress: null,
          });
        }
        break;
    }
  };

  // ---------------------------------------------------------------------------
  // The loop
  // ---------------------------------------------------------------------------
  const watchers = () => {
    for (const s of subscribers) if (s.watch) return true;
    return false;
  };

  /** Next delay, or null when nothing needs polling right now. */
  const desiredDelay = (): number | null => {
    if (hidden || subscribers.size === 0) return null;
    if (isRunningPhase(state.phase)) return LIVE_INTERVAL_MS;
    return watchers() ? DETECT_INTERVAL_MS : null;
  };

  const clearTimer = () => {
    if (timer !== null) deps.clearTimeout(timer);
    timer = null;
  };

  const book = (delay: number) => {
    clearTimer();
    if (desiredDelay() === null) return;
    timer = deps.setTimeout(() => void tick(), delay);
  };

  const pollOnce = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const data = await deps.fetchStatus();
      if (data) applyStatus(data);
    } catch {
      // A failed poll is not a verdict: retry on the next tick.
    } finally {
      inFlight = false;
    }
  };

  const tick = async () => {
    timer = null;
    await pollOnce();
    const next = desiredDelay();
    if (next !== null && timer === null) book(next);
  };

  /** Re-evaluate the loop now: poll at once if anything wants polling. */
  const kick = () => {
    if (inFlight) return; // its completion books the next tick with the new cadence
    book(0);
  };

  const syncVisibility = () => {
    const nowHidden = deps.visibility?.isHidden() ?? false;
    if (nowHidden === hidden) return;
    hidden = nowHidden;
    if (hidden) clearTimer();
    else kick();
  };

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------
  const subscribe = (listener: () => void, watch = false): (() => void) => {
    const sub: Subscriber = { listener, watch };
    subscribers.add(sub);
    if (subscribers.size === 1 && deps.visibility) {
      hidden = deps.visibility.isHidden();
      stopVisibility = deps.visibility.onChange(syncVisibility);
    }
    if (watch || isRunningPhase(state.phase)) kick();
    return () => {
      if (!subscribers.delete(sub)) return;
      if (subscribers.size === 0) {
        clearTimer();
        stopVisibility?.();
        stopVisibility = null;
        hidden = false;
        if (deferred !== null) {
          deps.clearTimeout(deferred);
          deferred = null;
        }
      }
    };
  };

  const start = async (serverId: number | null) => {
    if (deferred !== null) {
      deps.clearTimeout(deferred);
      deferred = null;
    }
    // Reset, enter `initializing`; the loop wakes because the phase is running.
    pingShownAt = null;
    state = { ...INITIAL_SPEEDTEST_STATE, phase: "initializing" };
    emit();
    starting = true;
    kick();
    try {
      const data = await deps.postStart(serverId);
      if (!data) {
        applyPhase("error", {
          error: "Failed to start speedtest (HTTP error)",
          errorCode: "start_failed",
        });
        return;
      }
      if (!data.success) {
        // Another tab / the schedule started it: follow along.
        if (data.error === "already_running") return;
        applyPhase("error", {
          error: data.detail || data.error || "Unknown error",
          errorCode: data.error ?? "start_failed",
        });
      }
    } catch (err) {
      applyPhase("error", {
        error: err instanceof Error ? err.message : "Failed to start speedtest",
        errorCode: "start_failed",
      });
    } finally {
      starting = false;
    }
  };

  /** A single read, for a dialog opening: adopt a run in flight or a cached result. */
  const refresh = async () => {
    try {
      const data = await deps.fetchStatus();
      if (!data) return;
      if (data.status === "running") {
        const next =
          asRunningPhase(data.phase) ??
          (isRunningPhase(state.phase) ? state.phase : "initializing");
        applyPhase(next, data.progress ? { currentProgress: data.progress } : undefined);
        kick();
      } else if (data.status === "complete") {
        applyPhase("complete", { result: data.result, progress: 1 });
      }
      // idle or error: the user can start a new test
    } catch {
      // silent
    }
  };

  return {
    subscribe,
    getSnapshot: () => state,
    start,
    refresh,
    /** Test hooks */
    subscriberCount: () => subscribers.size,
    isPolling: () => timer !== null || inFlight,
  };
}

export type SpeedtestStore = ReturnType<typeof createSpeedtestStore>;
