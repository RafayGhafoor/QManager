"use client";

import { useTranslation } from "react-i18next";

import {
  hasReading,
  valuesOf,
  type ChartRow,
} from "@/components/cellular/history/chart-data";
import { METRIC_AXIS, yDomain, type ChartMetric } from "@/components/cellular/history/derive";
import type { PlotSeries } from "@/components/cellular/history/history-chart";
import type { Grade } from "@/components/cellular/history/quality-grade";
import { cn } from "@/lib/utils";

import { LiveChart } from "./live-chart";
import { CHART, CHART_BOX } from "./shapes";

// =============================================================================
// ChartTile - one titled single-series chart, the unit of the radio panels
// =============================================================================
// The plotting contract (unit, bracket, precision, step or slope) is
// `METRIC_AXIS`'s, the same table Cell History draws from, so RSRP spans the same
// -125..-55 box here as there. `grade` colours the stroke by reading quality with
// Cell History's own thresholds (`quality-grade.ts`); a series with no grade
// carries its identity tone instead.
// =============================================================================

export interface ChartTileProps {
  title: string;
  rows: ChartRow[];
  /** The row field this tile plots. */
  field: string;
  /** Which `METRIC_AXIS` entry supplies unit, bracket and precision. */
  axis: ChartMetric;
  grade?: Grade;
  /** Stroke tone for an ungraded series. */
  tone?: string;
  windowStart: number;
  windowEnd: number;
  /** Override the bracket, e.g. a rank axis that should not float. */
  domain?: readonly [number, number] | null;
}

export function ChartTile({
  title,
  rows,
  field,
  axis,
  grade,
  tone,
  windowStart,
  windowEnd,
  domain,
}: ChartTileProps) {
  const { t } = useTranslation("cellular");
  const spec = METRIC_AXIS[axis];
  const drawn = hasReading(rows, field);
  const plots: PlotSeries[] = [
    {
      key: field,
      label: title,
      color: tone ?? spec.tone,
      kind: spec.step ? "step" : "line",
      unit: spec.unit,
      decimals: spec.decimals,
      grade,
    },
  ];
  const left =
    domain !== undefined ? domain : yDomain(spec.domain, valuesOf(rows, [field]));

  return (
    <div className={CHART.ROOT}>
      <h3 className={CHART.TITLE}>
        {title}
        {spec.unit ? <span className={CHART.UNIT}>{spec.unit}</span> : null}
      </h3>
      {drawn ? (
        <LiveChart
          rows={rows}
          series={plots}
          windowStart={windowStart}
          windowEnd={windowEnd}
          leftDomain={left}
          leftUnit={spec.unit}
          integerTicks={spec.decimals === 0}
          ariaLabel={spec.unit ? `${title} (${spec.unit})` : title}
        />
      ) : (
        <p className={cn(CHART_BOX, CHART.EMPTY)}>{t("live_metrics.charts.no_reading")}</p>
      )}
    </div>
  );
}
