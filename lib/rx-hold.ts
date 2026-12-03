// =============================================================================
// rx-hold.ts — last real reading of each antenna port, per radio
// =============================================================================
// The RM551E powers 5G receive chains 3 and 4 down while the link is idle and
// back up within a second when data flows (measured 2026-12-03 on the X75:
// ports 3/4 reported in 97% of minutes moving >= 5 Mbit/s, 41% of idle minutes,
// and `AT+QRSRP` flipped -140,-140 -> -91,-61 three seconds into a download).
// A page opened while idle would therefore show those chains as missing even
// though the modem uses them for every transfer. This store keeps each port's
// last real reading with its time, so the UI can say "idle, last seen 2 min
// ago" instead of "not reporting".
//
// Kept in sessionStorage (per tab, survives a reload, not a new session) and
// fed from the modem status poll by `recordAntennaSignal`.
// =============================================================================

import {
  ANTENNA_PORTS,
  normalizeSignalValue,
  type SignalPerAntenna,
} from "@/types/modem-status";

export type RxPrefix = "lte" | "nr";

export interface HeldPort {
  rsrp: number | null;
  rsrq: number | null;
  sinr: number | null;
  /** Epoch ms of the last poll in which this port reported. */
  at: number;
}

type HoldState = Record<RxPrefix, (HeldPort | null)[]>;

/** A held reading older than this is not shown. */
export const RX_HOLD_MAX_AGE_MS = 30 * 60 * 1000;

const STORAGE_KEY = "qm.rx-hold.v1";

function emptyState(): HoldState {
  return {
    lte: ANTENNA_PORTS.map(() => null),
    nr: ANTENNA_PORTS.map(() => null),
  };
}

let state: HoldState = emptyState();
let loaded = false;
let version = 0;
const listeners = new Set<() => void>();

/** Changes whenever the hold changes (useSyncExternalStore snapshot). */
export function rxHoldVersion(): number {
  return version;
}

function isHeld(v: unknown): v is HeldPort {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.at === "number" && Number.isFinite(o.at);
}

function load(): void {
  if (loaded) return;
  loaded = true;
  if (typeof window === "undefined") return;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<Record<RxPrefix, unknown[]>>;
    const next = emptyState();
    for (const prefix of ["lte", "nr"] as const) {
      const arr = parsed[prefix];
      if (!Array.isArray(arr)) continue;
      ANTENNA_PORTS.forEach((_, i) => {
        next[prefix][i] = isHeld(arr[i]) ? (arr[i] as HeldPort) : null;
      });
    }
    state = next;
  } catch {
    // A corrupt entry is simply ignored.
  }
}

function save(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage full or disabled: the hold still works for this page view.
  }
}

/**
 * Fold one status sample into the hold. Returns true when anything changed.
 * `now` is injectable for tests.
 */
export function recordAntennaSignal(
  signal: SignalPerAntenna | undefined | null,
  now: number = Date.now(),
): boolean {
  load();
  if (!signal) return false;
  let changed = false;
  const next: HoldState = { lte: [...state.lte], nr: [...state.nr] };
  for (const prefix of ["lte", "nr"] as const) {
    ANTENNA_PORTS.forEach((_, i) => {
      const rsrp = normalizeSignalValue(signal[`${prefix}_rsrp`]?.[i], "rsrp");
      const rsrq = normalizeSignalValue(signal[`${prefix}_rsrq`]?.[i], "rsrq");
      const sinr = normalizeSignalValue(signal[`${prefix}_sinr`]?.[i], "sinr");
      if (rsrp === null && rsrq === null && sinr === null) return;
      next[prefix][i] = { rsrp, rsrq, sinr, at: now };
      changed = true;
    });
  }
  if (changed) {
    state = next;
    version += 1;
    save();
    listeners.forEach((fn) => fn());
  }
  return changed;
}

/** The held reading for a port, or null when none is recent enough. */
export function heldPort(
  prefix: RxPrefix,
  index: number,
  now: number = Date.now(),
  maxAgeMs: number = RX_HOLD_MAX_AGE_MS,
): HeldPort | null {
  load();
  const h = state[prefix][index];
  if (!h) return null;
  return now - h.at <= maxAgeMs ? h : null;
}

/** How many ports of a radio reported within the window (0-4). */
export function recentPortCount(
  prefix: RxPrefix,
  now: number = Date.now(),
  maxAgeMs: number = RX_HOLD_MAX_AGE_MS,
): number {
  return ANTENNA_PORTS.filter(
    (_, i) => heldPort(prefix, i, now, maxAgeMs) !== null,
  ).length;
}

export function subscribeRxHold(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Test hook: forget everything (memory only). */
export function resetRxHoldForTests(): void {
  state = emptyState();
  loaded = true;
}

/** Whole minutes since a held reading was taken (0 when under a minute). */
export function heldAgeMinutes(
  held: HeldPort,
  now: number = Date.now(),
): number {
  return Math.max(0, Math.floor((now - held.at) / 60000));
}
