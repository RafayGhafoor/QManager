// =============================================================================
// traffic-history-store.ts — the last few minutes of live WAN rate
// =============================================================================
// `status.traffic` carries only the CURRENT rate (the backend keeps no ring), so
// the dashboard's sparkline keeps its own: a module-level ring buffer fed from
// the shared status poll, mirrored into sessionStorage so a reload or a trip to
// another page and back does not blank the last five minutes.
//
//   * Timestamps are the BROWSER's clock at the moment a sample landed. The
//     modem's clock may read 1970 until NTP arrives (PRODUCT.md > Operating
//     Context), and a chart axis must not jump when it steps. The device's own
//     `ts` is kept only to recognise a re-delivery of the same sample.
//   * A null rate (first cycle, interface change, no route) is not a sample.
//   * The window is WINDOW_MS; older samples drop on every push. A browser clock
//     that goes backwards by more than CLOCK_BACK_MS (a manual change, a restore
//     from sleep with a corrected clock) resets the ring rather than drawing a
//     line that doubles back on itself.
//   * Storage is best effort: private windows and blocked site data throw, and
//     the buffer then lives in memory only.
//
// The store is an external store (`subscribe` / `getSnapshot`); a snapshot is an
// immutable array that is replaced, never mutated, so `useSyncExternalStore`
// sees a stable reference between pushes.
// =============================================================================

export interface TrafficSample {
  /** Browser epoch ms when the sample landed. */
  at: number;
  /** Device epoch seconds of the sample, or null when it did not say. */
  dts: number | null;
  /** Download, bits per second. */
  rx: number;
  /** Upload, bits per second. */
  tx: number;
}

/** The sparkline's window. */
export const TRAFFIC_WINDOW_MS = 5 * 60_000;
/** Hard cap: 5 minutes at the poller's 2 s base cycle is 150. */
export const TRAFFIC_MAX_SAMPLES = 200;
/** A clock that steps back further than this resets the ring. */
const CLOCK_BACK_MS = 30_000;
/** Mirror to storage at most this often. */
const PERSIST_EVERY_MS = 5_000;

export const TRAFFIC_STORAGE_KEY = "qm.traffic.v1";

export interface TrafficStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface TrafficHistoryStoreDeps {
  /** Null / throwing storage is tolerated. */
  storage?: () => TrafficStorage | null;
}

export interface PushInput {
  at: number;
  dts: number | null;
  rx: number | null;
  tx: number | null;
}

function isSample(v: unknown): v is TrafficSample {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.at === "number" &&
    typeof s.rx === "number" &&
    typeof s.tx === "number" &&
    (s.dts === null || typeof s.dts === "number")
  );
}

export function createTrafficHistoryStore(deps: TrafficHistoryStoreDeps = {}) {
  const listeners = new Set<() => void>();
  let samples: readonly TrafficSample[] = [];
  let hydrated = false;
  let lastPersistAt = 0;

  const storage = (): TrafficStorage | null => {
    try {
      return deps.storage ? deps.storage() : null;
    } catch {
      return null;
    }
  };

  const emit = () => listeners.forEach((l) => l());

  const hydrate = () => {
    if (hydrated) return;
    hydrated = true;
    try {
      const raw = storage()?.getItem(TRAFFIC_STORAGE_KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const rows = parsed.filter(isSample).sort((a, b) => a.at - b.at);
      samples = rows.slice(-TRAFFIC_MAX_SAMPLES);
    } catch {
      samples = [];
    }
  };

  const persist = (now: number, force = false) => {
    if (!force && now - lastPersistAt < PERSIST_EVERY_MS) return;
    lastPersistAt = now;
    try {
      const s = storage();
      if (!s) return;
      if (samples.length === 0) s.removeItem(TRAFFIC_STORAGE_KEY);
      else s.setItem(TRAFFIC_STORAGE_KEY, JSON.stringify(samples));
    } catch {
      // Memory only.
    }
  };

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getSnapshot(): readonly TrafficSample[] {
      hydrate();
      return samples;
    },

    /** Add one reading. Returns true when it was kept. */
    push(input: PushInput): boolean {
      hydrate();
      if (input.rx === null || input.tx === null) return false;
      if (!Number.isFinite(input.rx) || !Number.isFinite(input.tx)) return false;
      const last = samples[samples.length - 1];
      let base = samples;
      if (last) {
        // The same device sample delivered twice (two polls inside one cycle).
        if (input.dts !== null && last.dts === input.dts) return false;
        if (input.dts === null && input.at - last.at < 500) return false;
        // The browser clock went backwards: start again.
        if (input.at < last.at - CLOCK_BACK_MS) base = [];
        else if (input.at <= last.at) return false;
      }
      const floor = input.at - TRAFFIC_WINDOW_MS;
      const kept = base.filter((s) => s.at >= floor);
      kept.push({ at: input.at, dts: input.dts, rx: input.rx, tx: input.tx });
      samples = kept.slice(-TRAFFIC_MAX_SAMPLES);
      persist(input.at);
      emit();
      return true;
    },

    clear() {
      hydrated = true;
      samples = [];
      persist(0, true);
      emit();
    },
  };
}

export interface TrafficSummary {
  peakRx: number | null;
  peakTx: number | null;
}

export function summarizeTraffic(samples: readonly TrafficSample[]): TrafficSummary {
  if (samples.length === 0) return { peakRx: null, peakTx: null };
  let peakRx = 0;
  let peakTx = 0;
  for (const s of samples) {
    if (s.rx > peakRx) peakRx = s.rx;
    if (s.tx > peakTx) peakTx = s.tx;
  }
  return { peakRx, peakTx };
}

/**
 * The chart's top: never below `floor`, then the next "nice" step up, so a quiet
 * link reads quiet and a reading does not redraw at a new height on every poll
 * (DESIGN.md > The Area-Fill Rule).
 */
export function niceCeiling(maxBps: number, floorBps: number): number {
  const target = Math.max(maxBps, floorBps);
  const steps = [1, 2, 5];
  let mag = 1;
  while (mag * 10 < target) mag *= 10;
  for (const s of steps) if (s * mag >= target) return s * mag;
  return 10 * mag;
}

/** The index of the sample nearest to `at`, or -1 for an empty window. */
export function nearestSample(samples: readonly TrafficSample[], at: number): number {
  if (samples.length === 0) return -1;
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].at < at) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && at - samples[lo - 1].at <= samples[lo].at - at) return lo - 1;
  return lo;
}

/** The app-wide instance, backed by sessionStorage. */
export const trafficHistory = createTrafficHistoryStore({
  storage: () => (typeof window === "undefined" ? null : window.sessionStorage),
});
