"use client";

import { useTranslation } from "react-i18next";

import { hasReading } from "@/components/cellular/history/chart-data";
import type { PlotSeries } from "@/components/cellular/history/history-chart";
import { HintIcon } from "@/components/ui/hint-icon";
import type { RfLiveSnapshot } from "@/types/rf-live";
import { cn } from "@/lib/utils";

import { toRows, type RfPoint } from "./buffer";
import { lteMaxPrb, nrMaxPrb, prbShare } from "./calc";
import { LiveChart } from "./live-chart";
import { PlainReadout } from "./readout";
import {
  CARD,
  CHART,
  CHART_BOX_TALL,
  FULL,
  HEAD,
  READOUT,
  SERIES_TONE,
  fmt,
  mbps,
} from "./shapes";

// =============================================================================
// PrbCard - this device's share of the carrier next to the rate it got
// =============================================================================
// PRBs in use over the carrier's total. It is NOT the cell's load: a small share
// while nobody downloads only means this device asked for little, which is why
// the throughput sits beside it on its own axis. The carrier is the NR cell when
// there is one (that is what carries the data in EN-DC), else the LTE cell. When
// the width is not in the table the card plots the raw PRB count instead of
// inventing a total.
// =============================================================================

const CEILING_FLOOR = 100;
const CEILING_STEP = 50;

export function PrbCard({
  latest,
  points,
  windowStart,
  windowEnd,
}: {
  latest: RfLiveSnapshot;
  points: RfPoint[];
  windowStart: number;
  windowEnd: number;
}) {
  const { t } = useTranslation("cellular");
  const useNr = latest.nr !== null && latest.nr !== undefined;
  const maxPrb = useNr
    ? nrMaxPrb(latest.nr?.bw_mhz, latest.nr?.scs_khz)
    : lteMaxPrb(latest.lte?.bw_mhz);
  const key = useNr ? "nr_prb" : "lte_prb";
  const nowPrb = (useNr ? latest.nr?.prb : latest.lte?.prb) ?? null;
  const share = prbShare(nowPrb, maxPrb);

  const rows = toRows(points, {
    prb: (p) => {
      const v = p[key];
      if (v === null) return null;
      return maxPrb === null ? v : Math.round((prbShare(v, maxPrb) ?? 0) * 10) / 10;
    },
    dl: (p) => (p.dl_bps === null ? null : Math.round(p.dl_bps / 1e4) / 100),
  });

  let maxDl = 0;
  for (const row of rows) if (row.dl !== null && row.dl > maxDl) maxDl = row.dl;
  const ceiling = Math.max(CEILING_FLOOR, Math.ceil(maxDl / CEILING_STEP) * CEILING_STEP);

  const plots: PlotSeries[] = [
    {
      key: "dl",
      label: t("live_metrics.throughput.download"),
      color: SERIES_TONE.down,
      kind: "area",
      axis: "right",
      unit: "Mbit/s",
      decimals: 2,
      opacity: 0.6,
    },
    {
      key: "prb",
      label: maxPrb === null ? t("live_metrics.prb.count") : t("live_metrics.prb.share"),
      color: SERIES_TONE.down,
      unit: maxPrb === null ? "PRB" : "%",
      decimals: maxPrb === null ? 0 : 1,
    },
  ];
  const drawn = hasReading(rows, "prb");

  return (
    <section className={cn(CARD, FULL)}>
      <header className={HEAD.ROOT}>
        <h2 className={cn(HEAD.TITLE, "flex items-center gap-1.5")}>
          {t("live_metrics.prb.title")}
          <HintIcon label={t("live_metrics.prb.hint_label")}>{t("live_metrics.prb.hint")}</HintIcon>
        </h2>
        <p className={HEAD.DESC}>{t("live_metrics.prb.description")}</p>
      </header>

      <div className={READOUT.GRID}>
        <PlainReadout
          label={t("live_metrics.prb.in_use")}
          value={maxPrb === null ? fmt(nowPrb) : `${fmt(nowPrb)} / ${maxPrb}`}
        />
        <PlainReadout
          label={t("live_metrics.prb.share")}
          value={share === null ? fmt(null) : fmt(share, 0)}
          unit="%"
        />
        <PlainReadout
          label={t("live_metrics.throughput.download")}
          value={mbps(points[points.length - 1]?.dl_bps)}
          unit="Mbit/s"
          tone="text-downlink-on-surface"
          glyph="arrow_downward"
        />
      </div>

      {drawn ? (
        <LiveChart
          rows={rows}
          series={plots}
          windowStart={windowStart}
          windowEnd={windowEnd}
          leftDomain={maxPrb === null ? null : [0, 100]}
          rightDomain={[0, ceiling]}
          leftUnit={maxPrb === null ? null : "%"}
          className={CHART_BOX_TALL}
          ariaLabel={t("live_metrics.prb.title")}
        />
      ) : (
        <p className={cn(CHART_BOX_TALL, CHART.EMPTY)}>{t("live_metrics.charts.no_reading")}</p>
      )}
    </section>
  );
}
