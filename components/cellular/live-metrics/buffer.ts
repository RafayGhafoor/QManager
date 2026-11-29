// =============================================================================
// buffer.ts - the in-memory 1 Hz ring behind every Live RF chart
// =============================================================================
// Ten minutes at one sample a second, held in the page and nowhere else: closing
// the tab forgets it, which is the point (the archive lives on Cell History).
// A point is a flat record of numbers so a chart row is a straight copy and a
// histogram is one `.map`. An absent reading is `null`, never zero.
// =============================================================================

import type { ChartRow } from "@/components/cellular/history/chart-data";
import type { RfLiveSnapshot } from "@/types/rf-live";

/** Ten minutes at 1 Hz. */
export const RING_CAPACITY = 600;

/** A silence longer than this between two points breaks the line. */
export const GAP_SECONDS = 4;

export const WINDOWS_SECONDS = [60, 300, 600] as const;
export type WindowSeconds = (typeof WINDOWS_SECONDS)[number];

export const POINT_KEYS = [
  "lte_rsrp", "lte_rsrq", "lte_sinr", "lte_cqi", "lte_ri", "lte_mcs", "lte_ul_mcs", "lte_tx", "lte_prb",
  "nr_rsrp", "nr_rsrq", "nr_sinr", "nr_cqi", "nr_ri", "nr_mcs", "nr_ul_mcs", "nr_tx", "nr_prb",
  "dl_bps", "ul_bps", "modem_dl_bps", "modem_ul_bps",
  "lte_ta", "nr_ta", "nr_pathloss",
] as const;
export type PointKey = (typeof POINT_KEYS)[number];

export type RfPoint = { t: number; seq: number; mono: number } & Record<PointKey, number | null>;

/**
 * One snapshot -> one point, stamped with the browser's receive time `t` (epoch
 * seconds). The router's own clock is not trusted for the x axis: it can be unset
 * (1970) right after boot, and the charts only need a consistent timeline.
 * Returns null for an error snapshot, which carries no readings.
 */
export function pointFromSnapshot(snap: RfLiveSnapshot, t: number): RfPoint | null {
  if (snap.error) return null;
  const l = snap.lte ?? null;
  const n = snap.nr ?? null;
  return {
    t,
    seq: snap.seq,
    mono: snap.mono,
    lte_rsrp: l?.rsrp ?? null,
    lte_rsrq: l?.rsrq ?? null,
    lte_sinr: l?.sinr ?? null,
    lte_cqi: l?.cqi ?? null,
    lte_ri: l?.ri ?? null,
    lte_mcs: l?.mcs ?? null,
    lte_ul_mcs: l?.ul_mcs ?? null,
    lte_tx: l?.tx.pusch ?? null,
    lte_prb: l?.prb ?? null,
    nr_rsrp: n?.rsrp ?? null,
    nr_rsrq: n?.rsrq ?? null,
    nr_sinr: n?.sinr ?? null,
    nr_cqi: n?.cqi ?? null,
    nr_ri: n?.ri ?? null,
    nr_mcs: n?.mcs ?? null,
    nr_ul_mcs: n?.ul_mcs ?? null,
    nr_tx: n?.tx.pusch ?? null,
    nr_prb: n?.prb ?? null,
    dl_bps: snap.traffic?.rx_bps ?? null,
    ul_bps: snap.traffic?.tx_bps ?? null,
    modem_dl_bps: snap.modem?.dl_bps ?? null,
    modem_ul_bps: snap.modem?.ul_bps ?? null,
    lte_ta: l?.ta ?? null,
    nr_ta: n?.ta ?? null,
    nr_pathloss: n?.pathloss ?? null,
  };
}

/**
 * Append `point` and trim to `capacity`, returning a NEW array (React state).
 * A point with the same seq and sampler uptime as the last one is the same
 * second polled twice and is dropped; a sampler restart (seq starts over) is a
 * new second and is kept.
 */
export function pushPoint(
  points: readonly RfPoint[],
  point: RfPoint,
  capacity = RING_CAPACITY,
): RfPoint[] {
  const last = points[points.length - 1];
  if (last && last.seq === point.seq && last.mono === point.mono) return points as RfPoint[];
  const next = points.length >= capacity ? points.slice(points.length - capacity + 1) : points.slice();
  next.push(point);
  return next;
}

/** The points whose time falls inside [endSec - windowSec, endSec]. */
export function windowPoints(
  points: readonly RfPoint[],
  windowSec: number,
  endSec: number,
): RfPoint[] {
  const start = endSec - windowSec;
  return points.filter((p) => p.t >= start && p.t <= endSec);
}

/**
 * Points -> chart rows over the given fields, with an all-null row cut into every
 * silence longer than `GAP_SECONDS` so a hidden tab or a modem-busy stretch
 * breaks the line instead of drawing a straight chord across it.
 */
export function toRows(
  points: readonly RfPoint[],
  fields: Readonly<Record<string, (p: RfPoint) => number | null>>,
): ChartRow[] {
  const keys = Object.keys(fields);
  const empty = (t: number): ChartRow => {
    const row = { ts: t, ms: Math.round(t * 1000) } as ChartRow;
    for (const key of keys) row[key] = null;
    return row;
  };
  const out: ChartRow[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const prev = points[i - 1];
    if (prev && p.t - prev.t > GAP_SECONDS) out.push(empty((prev.t + p.t) / 2));
    const row = empty(p.t);
    for (const key of keys) row[key] = fields[key](p);
    out.push(row);
  }
  return out;
}

/** The newest point's reading of `key`, or null. */
export function lastValue(points: readonly RfPoint[], key: PointKey): number | null {
  for (let i = points.length - 1; i >= 0; i--) {
    const v = points[i][key];
    if (v !== null) return v;
  }
  return null;
}

/** Peak of a series over the points, or null when it has no reading. */
export function peak(points: readonly RfPoint[], key: PointKey): number | null {
  let max: number | null = null;
  for (const p of points) {
    const v = p[key];
    if (v !== null && (max === null || v > max)) max = v;
  }
  return max;
}

/**
 * Mean of the newest `n` readings of `key` (nulls skipped), or null. Smooths a
 * one-second MCS flicker for the estimate panel, which is about the link's
 * standing state and not one slot.
 */
export function recentMean(points: readonly RfPoint[], key: PointKey, n = 10): number | null {
  let sum = 0;
  let count = 0;
  for (let i = points.length - 1; i >= 0 && count < n; i--) {
    const v = points[i][key];
    if (v === null) continue;
    sum += v;
    count += 1;
  }
  return count === 0 ? null : sum / count;
}
