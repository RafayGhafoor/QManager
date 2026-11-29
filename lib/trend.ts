// =============================================================================
// trend.ts — is this reading getting better or worse than it was?
// =============================================================================
// Compares the mean of the last 15 minutes with the mean of the 45 minutes
// before them, over a series the dashboard already reads (the cell-history
// archive for RSRP and SINR, the ping archive for latency). Pure: no fetching,
// no clock.
//
// The window is anchored on `endTs`, the archive's own "now" (`window.end`,
// the router's wall clock at generation), never on the browser clock: the two
// can be hours apart on a unit that has just booted, and a trend read against
// the wrong clock would compare nothing with nothing.
//
// A change smaller than the metric's dead-band is "flat". A trend with too
// little data on either side is `null`, and the UI shows nothing: a guess from
// two samples is the kind of number that makes an indicator untrustworthy.
// =============================================================================

import type { CarrierSeries } from "@/types/cell-history";

export interface TrendPoint {
  /** Bucket start, epoch seconds. */
  ts: number;
  v: number | null;
}

export type TrendMetric = "rsrp" | "sinr" | "latency";

export interface TrendSpec {
  /** Which way is an improvement. */
  betterWhen: "higher" | "lower";
  /** Smaller changes than this (in the metric's unit) read as flat. */
  deadband: number;
  unit: "dB" | "ms";
}

export const TREND_SPECS: Record<TrendMetric, TrendSpec> = {
  rsrp: { betterWhen: "higher", deadband: 1, unit: "dB" },
  sinr: { betterWhen: "higher", deadband: 2, unit: "dB" },
  latency: { betterWhen: "lower", deadband: 5, unit: "ms" },
};

/** The recent window, seconds. */
export const TREND_RECENT_S = 15 * 60;
/** The whole look-back, seconds; the prior window is this minus the recent one. */
export const TREND_SPAN_S = 60 * 60;
/** Fewest readings (one per minute-bucket) each side needs for a verdict. */
export const TREND_MIN_RECENT = 3;
export const TREND_MIN_PRIOR = 10;

export type TrendDirection = "up" | "down" | "flat";
export type TrendVerdict = "better" | "worse" | "same";

export interface Trend {
  direction: TrendDirection;
  verdict: TrendVerdict;
  /** recent mean - prior mean, in the metric's unit. */
  delta: number;
  recentMean: number;
  priorMean: number;
  recentCount: number;
  priorCount: number;
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function computeTrend(
  points: readonly TrendPoint[] | null | undefined,
  endTs: number | null | undefined,
  spec: TrendSpec,
): Trend | null {
  if (!points || points.length === 0) return null;
  if (typeof endTs !== "number" || !Number.isFinite(endTs)) return null;

  const recentFrom = endTs - TREND_RECENT_S;
  const priorFrom = endTs - TREND_SPAN_S;
  const recent: number[] = [];
  const prior: number[] = [];

  for (const p of points) {
    if (p.v === null || !Number.isFinite(p.v) || !Number.isFinite(p.ts)) continue;
    if (p.ts > endTs || p.ts <= priorFrom) continue;
    if (p.ts > recentFrom) recent.push(p.v);
    else prior.push(p.v);
  }

  if (recent.length < TREND_MIN_RECENT || prior.length < TREND_MIN_PRIOR) return null;

  const recentMean = mean(recent);
  const priorMean = mean(prior);
  const delta = recentMean - priorMean;
  const flat = Math.abs(delta) < spec.deadband;
  const direction: TrendDirection = flat ? "flat" : delta > 0 ? "up" : "down";
  const verdict: TrendVerdict = flat
    ? "same"
    : (delta > 0) === (spec.betterWhen === "higher")
      ? "better"
      : "worse";

  return {
    direction,
    verdict,
    delta,
    recentMean,
    priorMean,
    recentCount: recent.length,
    priorCount: prior.length,
  };
}

/** "+3" / "-3" / "0" at the precision a trend is read at (whole units). */
export function formatTrendDelta(delta: number): string {
  const rounded = Math.round(delta);
  if (rounded === 0) return "0";
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

/**
 * The carrier whose series a card's trend should read. The archive keys
 * carriers by band and channel, so the one the card shows right now is found by
 * channel number; when it has no history (a handover this hour), the radio
 * technology's usual primary stands in: the carrier that spent the most time as
 * PCC, then the one with the most samples. `null` when the technology has none.
 */
export function pickCarrier(
  carriers: readonly CarrierSeries[] | null | undefined,
  tech: "LTE" | "NR",
  arfcn: number | null | undefined,
): CarrierSeries | null {
  if (!carriers) return null;
  const ofTech = carriers.filter((c) => c.tech === tech && c.samples > 0);
  if (ofTech.length === 0) return null;
  if (typeof arfcn === "number") {
    const exact = ofTech.find((c) => c.arfcn === arfcn);
    if (exact) return exact;
  }
  return [...ofTech].sort(
    (a, b) => b.role_pct_pcc - a.role_pct_pcc || b.samples - a.samples,
  )[0];
}
