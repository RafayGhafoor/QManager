"use client";

import { useTranslation } from "react-i18next";

import {
  qualityInkClass,
  qualityMeterTone,
} from "@/components/cellular/signal-quality-display";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import type { MaterialSymbolName } from "@/components/ui/material-symbol-names";
import { MetricBar } from "@/components/ui/metric-bar";
import {
  getSignalQuality,
  signalToProgress,
  type SignalThresholds,
} from "@/types/modem-status";
import { cn } from "@/lib/utils";

import { READOUT, fmt } from "./shapes";

// =============================================================================
// QualityReadout - one headline figure, graded exactly like the dashboard meter
// =============================================================================
// The numeral takes the quality ramp's ink and a bar sits beside it (ramp ink
// without a bar is a bug, DESIGN.md > Signal quality), with the quality word for
// screen readers. A missing reading is an empty track and a dash, never a red zero.
// =============================================================================

export function QualityReadout({
  label,
  value,
  unit,
  thresholds,
  decimals = 0,
}: {
  label: string;
  value: number | null;
  unit: string;
  thresholds: SignalThresholds;
  decimals?: number;
}) {
  const { t } = useTranslation("common");
  const quality = getSignalQuality(value, thresholds);
  return (
    <div className={READOUT.ROOT}>
      <span className={READOUT.LABEL}>{label}</span>
      {value === null ? (
        <span className={READOUT.ABSENT}>{fmt(null)}</span>
      ) : (
        <span className={cn(READOUT.VALUE, qualityInkClass(quality))}>
          {fmt(value, decimals)}
          <span className={READOUT.UNIT}>{unit}</span>
          <span className="sr-only">{t(`quality.${quality}`)}</span>
        </span>
      )}
      <MetricBar
        value={value === null ? null : signalToProgress(value, thresholds)}
        warnAt={101}
        dangerAt={102}
        colorOverride={qualityMeterTone(quality)}
      />
    </div>
  );
}

/** A plain figure with a unit: nothing to grade, so it stays neutral ink. */
export function PlainReadout({
  label,
  value,
  unit,
  tone,
  glyph,
}: {
  label: string;
  value: string;
  unit?: string;
  /** A direction ink class, for a download or upload rate only. */
  tone?: string;
  /** The arrow a direction hue always travels with. */
  glyph?: MaterialSymbolName;
}) {
  const absent = value === fmt(null);
  return (
    <div className={READOUT.ROOT}>
      <span className={READOUT.LABEL}>{label}</span>
      <span className={absent ? READOUT.ABSENT : cn(READOUT.VALUE, tone)}>
        {glyph && !absent ? <MaterialSymbol name={glyph} size={16} className="self-center" /> : null}
        {value}
        {!absent && unit ? <span className={READOUT.UNIT}>{unit}</span> : null}
      </span>
    </div>
  );
}
