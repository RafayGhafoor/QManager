"use client";

import {
  qualityInkClass,
  qualityMeterTone,
} from "@/components/cellular/signal-quality-display";
import { MetricBar } from "@/components/ui/metric-bar";
import {
  getSignalQuality,
  signalToProgress,
  type SignalThresholds,
} from "@/types/modem-status";
import { cn } from "@/lib/utils";

import { fmt } from "./shapes";

/**
 * A table figure graded like the dashboard meter: ramp ink on the numeral and a
 * short bar beside it (ink alone is not a channel), an empty track when absent.
 */
export function GradedCell({
  value,
  thresholds,
  decimals = 0,
}: {
  value: number | null;
  thresholds: SignalThresholds;
  decimals?: number;
}) {
  const quality = getSignalQuality(value, thresholds);
  return (
    <span className="inline-flex items-center justify-end gap-2">
      <span className={cn("tabular-nums", qualityInkClass(quality))}>{fmt(value, decimals)}</span>
      <span className="w-12">
        <MetricBar
          value={value === null ? null : signalToProgress(value, thresholds)}
          warnAt={101}
          dangerAt={102}
          colorOverride={qualityMeterTone(quality)}
        />
      </span>
    </span>
  );
}
