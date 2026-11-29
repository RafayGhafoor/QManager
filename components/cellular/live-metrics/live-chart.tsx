"use client";

import { LazyHistoryChart } from "@/components/cellular/history/lazy-chart";
import {
  formatValue,
  type ChartFrame,
  type ChartRow,
} from "@/components/cellular/history/chart-data";
import type { PlotSeries } from "@/components/cellular/history/history-chart";
import { gradeColor } from "@/components/cellular/history/quality-grade";
import { CHART_BOX } from "@/components/cellular/history/shapes";

import {
  LIVE_SYNC_ID,
  LIVE_SYNC_TOLERANCE_MS,
  formatClockSeconds,
} from "./shapes";

// =============================================================================
// LiveChart - Cell History's chart, on a seconds axis with one shared crosshair
// =============================================================================
// Not a second chart implementation: it is `HistoryChart` (quality-graded
// strokes, gap-aware lines, isolated-point dots, the area-fill rule) with three
// live-only overrides passed through `live` - the crosshair group, an `HH:MM:SS`
// axis, and a tooltip that prints the second. Every LiveChart on the page hovers
// as one.
// =============================================================================

interface TooltipDatum {
  name?: string | number;
  value?: number | string | null;
  color?: string;
  dataKey?: string | number;
  payload?: Record<string, unknown>;
}

function withUnit(value: string, unit: string | null): string {
  if (!unit) return value;
  return unit === "%" || unit === "°C" ? `${value}${unit}` : `${value} ${unit}`;
}

/** The hover card: the second, then every series in its reading's quality colour. */
export function LiveTooltip({
  active,
  payload,
  series,
}: {
  active?: boolean;
  payload?: readonly TooltipDatum[];
  series: readonly PlotSeries[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0].payload as ChartRow | undefined;
  const byKey = new Map(series.map((item) => [item.key, item]));

  return (
    <div className="min-w-[9rem] rounded-tile border border-border bg-popover px-3 py-2 text-popover-foreground shadow-md">
      <div className="mb-1 text-xs font-semibold tabular-nums">
        {formatClockSeconds(row?.ts)}
      </div>
      <ul className="flex flex-col gap-0.5">
        {payload.map((item) => {
          const def = byKey.get(String(item.dataKey));
          if (!def) return null;
          const v = item.value;
          const num = typeof v === "number" ? v : null;
          const color =
            def.grade && num !== null ? gradeColor(num, def.grade) : def.color;
          return (
            <li key={def.key} className="flex items-center gap-2 text-xs">
              <span
                aria-hidden
                className="inline-block h-0.5 w-3 shrink-0 rounded-full"
                style={{ background: color }}
              />
              <span className="min-w-0 truncate text-on-surface-variant">{def.label}</span>
              <span className="ms-auto font-semibold tabular-nums">
                {num === null ? "—" : withUnit(formatValue(num, def.decimals), def.unit)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export interface LiveChartProps {
  rows: ChartRow[];
  series: PlotSeries[];
  windowStart: number;
  windowEnd: number;
  leftDomain: readonly [number, number] | null;
  rightDomain?: readonly [number, number] | null;
  leftUnit?: string | null;
  integerTicks?: boolean;
  ariaLabel: string;
  className?: string;
}

export function LiveChart({
  rows,
  series,
  windowStart,
  windowEnd,
  leftDomain,
  rightDomain = null,
  leftUnit = null,
  integerTicks = false,
  ariaLabel,
  className = CHART_BOX,
}: LiveChartProps) {
  const frame: ChartFrame = {
    windowStart,
    windowEnd,
    bucketSec: 1,
    longSpan: false,
    restarts: [],
  };
  return (
    <LazyHistoryChart
      {...frame}
      rows={rows}
      series={series}
      leftDomain={leftDomain}
      rightDomain={rightDomain}
      leftUnit={leftUnit}
      integerTicks={integerTicks}
      ariaLabel={ariaLabel}
      className={className}
      live={{
        syncId: LIVE_SYNC_ID,
        syncToleranceMs: LIVE_SYNC_TOLERANCE_MS,
        formatTick: formatClockSeconds,
        tooltip: <LiveTooltip series={series} />,
      }}
    />
  );
}
