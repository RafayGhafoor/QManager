"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { ChartContainer, type ChartConfig } from "@/components/ui/chart";
import { useChartBarMotion } from "@/hooks/use-chart-motion";

import type { Histogram, ScatterPoint } from "./calc";

// =============================================================================
// distribution-charts - the recharts half of the Distributions card
// =============================================================================
// Loaded through `next/dynamic` by the card, like Cell History's chart stack, so
// the page's first paint is shells and tables. A bar is one value (rank 2, MCS
// 17) and its height is the share of the window spent there; `color` may be a
// function so a graded metric (CQI, MCS) fills each bar by the quality of the
// value it stands for.
// =============================================================================

const BOX = "h-[150px] w-full";

interface TipProps {
  active?: boolean;
  payload?: readonly { payload?: { label?: string; pct?: number; count?: number } }[];
}

function BinTip({ active, payload }: TipProps) {
  const bin = payload?.[0]?.payload;
  if (!active || !bin) return null;
  return (
    <div className="rounded-tile border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <div className="font-semibold tabular-nums">{bin.label}</div>
      <div className="tabular-nums text-on-surface-variant">
        {(bin.pct ?? 0).toFixed(1)}% · {bin.count}
      </div>
    </div>
  );
}

export function HistogramChart({
  histogram,
  color,
  ariaLabel,
}: {
  histogram: Histogram;
  color: (value: number) => string;
  ariaLabel: string;
}) {
  const motion = useChartBarMotion();
  const data = histogram.bins.map((bin) => ({
    label: bin.label,
    mid: (bin.from + bin.to) / 2,
    pct: Math.round(bin.pct * 10) / 10,
    count: bin.count,
  }));
  const config: ChartConfig = { pct: { label: ariaLabel, color: "var(--on-surface)" } };
  return (
    <ChartContainer config={config} className={BOX} role="img" aria-label={ariaLabel}>
      <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={8} />
        <YAxis width={40} tickLine={false} axisLine={false} unit="%" allowDecimals={false} domain={[0, 100]} />
        <Tooltip content={<BinTip />} cursor={{ fill: "var(--surface-container)" }} isAnimationActive={false} />
        <Bar dataKey="pct" radius={[2, 2, 0, 0]} maxBarSize={22} {...motion}>
          {data.map((row) => (
            <Cell key={row.label} fill={color(row.mid)} />
          ))}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

interface DotTipProps {
  active?: boolean;
  payload?: readonly { payload?: ScatterPoint }[];
  xLabel: string;
  yLabel: string;
}

function DotTip({ active, payload, xLabel, yLabel }: DotTipProps) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  return (
    <div className="rounded-tile border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <div className="tabular-nums">
        {xLabel}: <span className="font-semibold">{p.x}</span>
      </div>
      <div className="tabular-nums">
        {yLabel}: <span className="font-semibold">{p.y}</span>
      </div>
    </div>
  );
}

export function ScatterPlot({
  points,
  color,
  xLabel,
  yLabel,
  xDomain,
  yDomain,
  ariaLabel,
}: {
  points: ScatterPoint[];
  color: string;
  xLabel: string;
  yLabel: string;
  xDomain: readonly [number | "auto", number | "auto"];
  yDomain: readonly [number | "auto", number | "auto"];
  ariaLabel: string;
}) {
  const config: ChartConfig = { y: { label: ariaLabel, color } };
  return (
    <ChartContainer config={config} className="h-[200px] w-full" role="img" aria-label={ariaLabel}>
      <ScatterChart margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
        <CartesianGrid stroke="var(--border)" />
        <XAxis
          dataKey="x"
          type="number"
          name={xLabel}
          domain={[xDomain[0], xDomain[1]]}
          tickLine={false}
          axisLine={false}
        />
        <YAxis
          dataKey="y"
          type="number"
          name={yLabel}
          width={44}
          domain={[yDomain[0], yDomain[1]]}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip
          content={<DotTip xLabel={xLabel} yLabel={yLabel} />}
          cursor={{ strokeDasharray: "3 3", stroke: "var(--on-surface-variant)" }}
          isAnimationActive={false}
        />
        <Scatter data={points} fill={color} fillOpacity={0.55} isAnimationActive={false} />
      </ScatterChart>
    </ChartContainer>
  );
}
