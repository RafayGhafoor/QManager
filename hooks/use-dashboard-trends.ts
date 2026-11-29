"use client";

import { useMemo } from "react";

import { useCellHistory } from "@/hooks/use-cell-history";
import { usePingHistory } from "@/hooks/use-ping-history";
import {
  TREND_SPECS,
  computeTrend,
  pickCarrier,
  type Trend,
  type TrendPoint,
} from "@/lib/trend";
import { normalizeMetricValue } from "@/types/modem-status";

// =============================================================================
// useDashboardTrends — 15 minutes against the 45 before, for the arrows
// =============================================================================
// RSRP and SINR come from the cell-history archive (`range=1h`, the two series
// only), latency from the ping archive (`range=1h`). The dashboard's own
// Signal History is a 2-minute RAM ring and the latency ring is 10 minutes, so
// neither can say what the last hour did.
//
// Both hooks read at most once a minute (the archive gains a row a minute and
// the CGI caches its answer for just under that) and read nothing while the tab
// is hidden. `enabled` is false when no card that shows an arrow is on the page,
// so a hidden card costs no request.
// =============================================================================

export interface SignalTrends {
  rsrp: Trend | null;
  sinr: Trend | null;
}

export interface DashboardTrends {
  lte: SignalTrends;
  nr: SignalTrends;
  latency: Trend | null;
}

const NONE: SignalTrends = { rsrp: null, sinr: null };

const clean = (
  points: readonly TrendPoint[],
  metric: "rsrp" | "sinr",
): TrendPoint[] =>
  points.map((p) => ({ ts: p.ts, v: normalizeMetricValue(p.v, metric) }));

export function useDashboardTrends(options: {
  /** A signal card is on the page. */
  signal: boolean;
  /** The Connection Quality card is on the page. */
  latency: boolean;
  /** The channel each card shows now, to read the same carrier's history. */
  lteArfcn?: number | null;
  nrArfcn?: number | null;
}): DashboardTrends {
  const { signal, latency, lteArfcn, nrArfcn } = options;

  const cells = useCellHistory("1h", { panels: ["rsrp", "sinr"], enabled: signal });
  const ping = usePingHistory("1h", { enabled: latency });

  const cellData = cells.dataRange === "1h" ? cells.data : null;
  const pingData = ping.dataRange === "1h" ? ping.data : null;

  const lte = useMemo<SignalTrends>(() => {
    if (!signal || !cellData) return NONE;
    const c = pickCarrier(cellData.carriers, "LTE", lteArfcn);
    if (!c) return NONE;
    const end = cellData.window.end;
    return {
      rsrp: computeTrend(clean(c.rsrp, "rsrp"), end, TREND_SPECS.rsrp),
      sinr: computeTrend(clean(c.sinr, "sinr"), end, TREND_SPECS.sinr),
    };
  }, [signal, cellData, lteArfcn]);

  const nr = useMemo<SignalTrends>(() => {
    if (!signal || !cellData) return NONE;
    const c = pickCarrier(cellData.carriers, "NR", nrArfcn);
    if (!c) return NONE;
    const end = cellData.window.end;
    return {
      rsrp: computeTrend(clean(c.rsrp, "rsrp"), end, TREND_SPECS.rsrp),
      sinr: computeTrend(clean(c.sinr, "sinr"), end, TREND_SPECS.sinr),
    };
  }, [signal, cellData, nrArfcn]);

  const latencyTrend = useMemo<Trend | null>(() => {
    if (!latency || !pingData) return null;
    const points: TrendPoint[] = pingData.points.map((p) => ({ ts: p.ts, v: p.avg }));
    return computeTrend(points, pingData.window.end, TREND_SPECS.latency);
  }, [latency, pingData]);

  return { lte, nr, latency: latencyTrend };
}
