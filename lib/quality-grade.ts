// =============================================================================
// quality-grade.ts — the one place a reading becomes Excellent / Good / Fair / Poor
// =============================================================================
// Cell History charts, the dashboard's signal cards, Connection Quality and
// Device Metrics all grade from this table, so a chart and a meter can never
// disagree about where "fair" starts. The colour half (`gradeColor`,
// `gradientStops`) stays in `components/cellular/history/quality-grade.ts`
// because it needs the ramp tokens; everything here is plain numbers.
//
// Thresholds:
//  * RSRP / RSRQ / SINR / latency: the app's own thresholds (types/modem-status).
//  * Everything else: product brackets, not standards - CQI 7 is where 16QAM
//    starts, MCS 10/20 roughly separate QPSK / 16-64QAM / 256QAM operation, a
//    TX power within ~3 dB of the 23 dBm class limit means the uplink is out of
//    headroom (cell edge), loss above 2 % is felt by real-time traffic.
// =============================================================================

import {
  LATENCY_THRESHOLDS,
  RSRP_THRESHOLDS,
  RSRQ_THRESHOLDS,
  SINR_THRESHOLDS,
  type SignalQuality,
  type SignalThresholds,
} from "@/types/modem-status";
import type { MetricBarTone } from "@/components/ui/metric-bar";

/**
 * `higher`: value >= excellent is excellent, >= good is good, >= fair is fair,
 * below is poor. `lower`: value <= excellent is excellent, <= good ..., above
 * fair is poor.
 */
export interface Grade {
  dir: "higher" | "lower";
  excellent: number;
  good: number;
  fair: number;
}

const fromSignal = (t: SignalThresholds): Grade => ({
  dir: "higher",
  excellent: t.excellent,
  good: t.good,
  fair: t.fair,
});

export const GRADES = {
  rsrp: fromSignal(RSRP_THRESHOLDS),
  rsrq: fromSignal(RSRQ_THRESHOLDS),
  sinr: fromSignal(SINR_THRESHOLDS),
  lte_cqi: { dir: "higher", excellent: 12, good: 10, fair: 7 },
  nr_cqi: { dir: "higher", excellent: 12, good: 10, fair: 7 },
  lte_mcs: { dir: "higher", excellent: 24, good: 20, fair: 10 },
  nr_mcs: { dir: "higher", excellent: 24, good: 20, fair: 10 },
  ul_mcs: { dir: "higher", excellent: 24, good: 20, fair: 10 },
  tx_power: { dir: "lower", excellent: 5, good: 12, fair: 20 },
  nr_tx_power: { dir: "lower", excellent: 5, good: 12, fair: 20 },
  lat: {
    dir: "lower",
    excellent: LATENCY_THRESHOLDS.excellent,
    good: LATENCY_THRESHOLDS.good,
    fair: LATENCY_THRESHOLDS.fair,
  },
  jit: { dir: "lower", excellent: 5, good: 15, fair: 30 },
  loss: { dir: "lower", excellent: 0, good: 0.5, fair: 2 },
  temp: { dir: "lower", excellent: 50, good: 60, fair: 75 },
  cpu: { dir: "lower", excellent: 50, good: 70, fair: 90 },
  mem: { dir: "lower", excellent: 60, good: 80, fair: 92 },
} as const satisfies Record<string, Grade>;

export type GradedMetric = keyof typeof GRADES;

export function gradeFor(metric: string): Grade | undefined {
  return (GRADES as Record<string, Grade>)[metric];
}

export function gradeQuality(value: number | null | undefined, grade: Grade): SignalQuality {
  if (value === null || value === undefined || !Number.isFinite(value)) return "none";
  if (grade.dir === "higher") {
    if (value >= grade.excellent) return "excellent";
    if (value >= grade.good) return "good";
    if (value >= grade.fair) return "fair";
    return "poor";
  }
  if (value <= grade.excellent) return "excellent";
  if (value <= grade.good) return "good";
  if (value <= grade.fair) return "fair";
  return "poor";
}

/**
 * The operational tone a `MetricBar` takes for a graded reading: the verdict
 * trio (success / warning / destructive), not the signal ramp. Excellent and
 * Good are the healthy end and keep `healthy` (a cool modem is `success`, a CPU
 * bar stays `primary`); Fair is `warning`; Poor is `destructive`. `null` for a
 * missing reading, so the caller passes it straight through as the empty track.
 */
export function gradeBarTone(
  value: number | null | undefined,
  grade: Grade,
  healthy: MetricBarTone = "success",
): MetricBarTone | null {
  switch (gradeQuality(value, grade)) {
    case "excellent":
    case "good":
      return healthy;
    case "fair":
      return "warning";
    case "poor":
      return "destructive";
    case "none":
      return null;
  }
}

/** True for Fair and Poor: the reading is past its "good" line. */
export function isPastGood(value: number | null | undefined, grade: Grade): boolean {
  const q = gradeQuality(value, grade);
  return q === "fair" || q === "poor";
}
