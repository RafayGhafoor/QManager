"use client";

import React, { useMemo } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { MaterialSymbol } from "@/components/ui/material-symbol";
import { Skeleton } from "@/components/ui/skeleton";
import { useModemStatus } from "@/hooks/use-modem-status";
import { useTrafficHistory } from "@/hooks/use-traffic-history";
import { formatBitRate } from "@/lib/bit-rate";
import { summarizeTraffic } from "@/lib/traffic-history-store";
import { staggerRowItem } from "@/lib/motion";
import { cn } from "@/lib/utils";

import { ABSENT, DIRECTION, FIGURE } from "./shapes";
import { LIVE } from "./shapes-v4";
import { TrafficSparkline } from "./traffic-sparkline";

// =============================================================================
// Live traffic — the dashboard's live download / upload
// =============================================================================
// Lives in Device & Speed above Data Used. It reads `status.traffic` (the
// default-route interface's rate, measured on the router itself, so it is not
// gated on the modem answering AT) from the shared status poll, and keeps its own
// five-minute ring for the sparkline (lib/traffic-history-store.ts).
//
// Rates are decimal bits per second ("142 Mbit/s", "456 kbit/s"): a link rate,
// compared with the ceiling the carrier quotes in the same units.
//
// THREE STATES, one pinned height (LIVE.TILE):
//   loading  the skeleton mirrors the tile
//   empty    no reading yet (first cycle, interface change, no route): absent
//            figures and one quiet line where the chart goes
//   error    the poll is failing and nothing has ever landed: same shape, a
//            different line; once data has landed a failing poll shows the last
//            chart dimmed with absent figures (a stale rate is a photograph)
// =============================================================================

function rateText(t: TFunction, bps: number): string {
  const f = formatBitRate(bps);
  if (!f) return ABSENT;
  return `${f.value} ${t(f.unit === "mbit" ? "traffic.unit_mbit" : "traffic.unit_kbit")}`;
}

function RateFigure({
  direction,
  label,
  bps,
}: {
  direction: "down" | "up";
  label: string;
  bps: number | null;
}) {
  const { t } = useTranslation("dashboard");
  const d = direction === "down" ? DIRECTION.DOWN : DIRECTION.UP;
  const f = bps === null ? null : formatBitRate(bps);
  return (
    <div className={FIGURE.ROOT}>
      <span className={FIGURE.LABEL}>
        <MaterialSymbol name={d.ICON} size={14} filled className={d.CLASS} />
        {label}
      </span>
      <span className={cn(FIGURE.VALUE, "@max-sm/card:text-lg")}>
        {f === null ? (
          ABSENT
        ) : (
          <>
            {/* No tick: the value moves every poll, so a dip each time would
                never settle. */}
            <span>{f.value}</span>
            <span className={FIGURE.UNIT}>
              {t(f.unit === "mbit" ? "traffic.unit_mbit" : "traffic.unit_kbit")}
            </span>
          </>
        )}
      </span>
    </div>
  );
}

/** Mirrors the loaded tile at the same pinned height. */
export function LiveTrafficSkeleton() {
  return <Skeleton className={cn(LIVE.TILE_H, "w-full rounded-tile")} />;
}

export function LiveTrafficRow() {
  const { t } = useTranslation("dashboard");
  const { data, isLoading, isStale, receivedAtMs, error } = useModemStatus();
  const traffic = data?.traffic ?? null;
  const samples = useTrafficHistory(traffic, receivedAtMs);
  const { peakRx } = useMemo(() => summarizeTraffic(samples), [samples]);

  if (isLoading) {
    return (
      <motion.div variants={staggerRowItem}>
        <LiveTrafficSkeleton />
      </motion.div>
    );
  }

  // A poll that is failing or late makes the current rate a photograph.
  const photograph = isStale || (error !== null && error !== undefined);
  const rx = !photograph ? (traffic?.rx_bps ?? null) : null;
  const tx = !photograph ? (traffic?.tx_bps ?? null) : null;
  const hasChart = samples.length > 1;
  const nothingEver = samples.length === 0 && traffic === null;

  const note = hasChart
    ? null
    : error && nothingEver
      ? t("traffic.unavailable")
      : t("traffic.waiting");

  return (
    <motion.div variants={staggerRowItem}>
      <div className={LIVE.TILE} role="group" aria-label={t("traffic.label")}>
        <div className={LIVE.FIGS}>
          <RateFigure direction="down" label={t("traffic.download")} bps={rx} />
          <RateFigure direction="up" label={t("traffic.upload")} bps={tx} />
        </div>

        <div className="relative">
          {hasChart ? (
            <TrafficSparkline
              samples={samples}
              stale={photograph}
              ariaLabel={t("traffic.chart_aria")}
              downLabel={t("traffic.download")}
              upLabel={t("traffic.upload")}
              formatRate={(bps) => rateText(t, bps)}
            />
          ) : (
            <div className={cn(LIVE.CHART, "grid place-items-end")}>
              <span
                aria-hidden
                className="absolute inset-x-0 bottom-0 border-b border-border"
              />
              <span className="absolute inset-0 grid place-items-center text-xs text-on-surface-variant">
                {note}
              </span>
            </div>
          )}

          {/* The window's highest download. It sits on the chart's top-right
              corner, where the line is rarely drawn, rather than taking a third
              figure column the card cannot afford at phone width. */}
          {hasChart && peakRx !== null ? (
            <span className="pointer-events-none absolute top-0 right-0 inline-flex items-center gap-1 rounded-pill bg-surface-container px-1.5 text-[11px]/4 font-semibold tabular-nums text-on-surface-variant">
              {t("traffic.peak")} {rateText(t, peakRx)}
            </span>
          ) : null}
        </div>
      </div>
    </motion.div>
  );
}

