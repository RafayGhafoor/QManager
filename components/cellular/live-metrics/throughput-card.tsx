"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { hasReading } from "@/components/cellular/history/chart-data";
import type { PlotSeries } from "@/components/cellular/history/history-chart";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import { cn } from "@/lib/utils";

import { toRows, type RfPoint } from "./buffer";
import { LiveChart } from "./live-chart";
import { CARD, CHART, CHART_BOX_TALL, FULL, HEAD, SERIES_TONE } from "./shapes";

// =============================================================================
// ThroughputCard - download and upload rate over the window
// =============================================================================
// Direction hues, each with its arrow (a direction hue alone never says which
// way). The area fill needs a floored scale (DESIGN.md > The Area-Fill Rule), so
// the ceiling never drops under 100 Mbit/s and steps in 50s: a quiet minute does
// not stretch a 3 Mbit/s trickle into a wall.
// =============================================================================

const CEILING_FLOOR = 100;
const CEILING_STEP = 50;

export function ThroughputCard({
  points,
  windowStart,
  windowEnd,
}: {
  points: RfPoint[];
  windowStart: number;
  windowEnd: number;
}) {
  const { t } = useTranslation("cellular");
  const rows = useMemo(
    () =>
      toRows(points, {
        dl: (p) => (p.dl_bps === null ? null : Math.round(p.dl_bps / 1e4) / 100),
        ul: (p) => (p.ul_bps === null ? null : Math.round(p.ul_bps / 1e4) / 100),
      }),
    [points],
  );

  let max = 0;
  for (const row of rows) {
    for (const key of ["dl", "ul"] as const) {
      const v = row[key];
      if (v !== null && v > max) max = v;
    }
  }
  const ceiling = Math.max(CEILING_FLOOR, Math.ceil(max / CEILING_STEP) * CEILING_STEP);

  const plots: PlotSeries[] = [
    {
      key: "dl",
      label: t("live_metrics.throughput.download"),
      color: SERIES_TONE.down,
      kind: "area",
      unit: "Mbit/s",
      decimals: 2,
      opacity: 1,
    },
    {
      key: "ul",
      label: t("live_metrics.throughput.upload"),
      color: SERIES_TONE.up,
      kind: "area",
      unit: "Mbit/s",
      decimals: 2,
      opacity: 1,
    },
  ];

  const drawn = hasReading(rows, "dl") || hasReading(rows, "ul");

  return (
    <section className={cn(CARD, FULL)}>
      <header className={HEAD.ROOT}>
        <h2 className={HEAD.TITLE}>{t("live_metrics.throughput.title")}</h2>
        <p className={HEAD.DESC}>{t("live_metrics.throughput.description")}</p>
      </header>
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium">
        <li className="inline-flex items-center gap-1 text-downlink-on-surface">
          <MaterialSymbol name="arrow_downward" size={14} />
          {t("live_metrics.throughput.download")}
        </li>
        <li className="inline-flex items-center gap-1 text-uplink-on-surface">
          <MaterialSymbol name="arrow_upward" size={14} />
          {t("live_metrics.throughput.upload")}
        </li>
      </ul>
      {drawn ? (
        <LiveChart
          rows={rows}
          series={plots}
          windowStart={windowStart}
          windowEnd={windowEnd}
          leftDomain={[0, ceiling]}
          leftUnit="Mbit/s"
          className={CHART_BOX_TALL}
          ariaLabel={t("live_metrics.throughput.title")}
        />
      ) : (
        <p className={cn(CHART_BOX_TALL, CHART.EMPTY)}>{t("live_metrics.charts.no_reading")}</p>
      )}
    </section>
  );
}
