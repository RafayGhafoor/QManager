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
// PRBs in use over each carrier's total. It is NOT the cell's load: a small share
// while nobody downloads only means this device asked for little, which is why
// the throughput sits beside it on its own axis. In EN-DC both the LTE anchor and
// the NR cell report a count, so both are drawn (LTE dashed, NR solid), each as a
// share of its own carrier. A leg whose width is not in the table shows its raw
// count in the readout and is not plotted (no invented total).
// =============================================================================

const CEILING_FLOOR = 100;
const CEILING_STEP = 50;

type Leg = "lte" | "nr";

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

  // Both legs report a DL PRB count in NSA (the LTE anchor and the NR cell);
  // each is shown as a share of its OWN carrier, never of the other one.
  const legs = (["lte", "nr"] as const)
    .filter((leg) => latest[leg] !== null && latest[leg] !== undefined)
    .map((leg) => {
      const cell = latest[leg];
      const maxPrb =
        leg === "nr" ? nrMaxPrb(cell?.bw_mhz, latest.nr?.scs_khz) : lteMaxPrb(cell?.bw_mhz);
      const nowPrb = cell?.prb ?? null;
      return { leg, maxPrb, nowPrb, share: prbShare(nowPrb, maxPrb), band: cell?.band ?? null };
    });
  const plotted = legs.filter((l) => l.maxPrb !== null);

  const rows = toRows(points, {
    ...Object.fromEntries(
      plotted.map((l) => [
        `${l.leg}_share`,
        (p: RfPoint) => {
          const v = p[`${l.leg}_prb` as `${Leg}_prb`];
          return v === null ? null : Math.round((prbShare(v, l.maxPrb) ?? 0) * 10) / 10;
        },
      ]),
    ),
    dl: (p: RfPoint) => (p.dl_bps === null ? null : Math.round(p.dl_bps / 1e4) / 100),
  });

  let maxDl = 0;
  for (const row of rows) {
    const v = row.dl as number | null;
    if (v !== null && v > maxDl) maxDl = v;
  }
  const ceiling = Math.max(CEILING_FLOOR, Math.ceil(maxDl / CEILING_STEP) * CEILING_STEP);

  const legName = (leg: Leg) => t(leg === "nr" ? "live_metrics.prb.leg_nr" : "live_metrics.prb.leg_lte");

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
    ...plotted.map<PlotSeries>((l) => ({
      key: `${l.leg}_share`,
      label: t("live_metrics.prb.leg_share", { leg: legName(l.leg) }),
      color: SERIES_TONE[l.leg],
      // LTE dashed, NR solid: the app-wide identity convention.
      dash: l.leg === "lte" ? "6 3" : undefined,
      unit: "%",
      decimals: 1,
    })),
  ];
  const drawn = plotted.some((l) => hasReading(rows, `${l.leg}_share`));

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
        {legs.map((l) => (
          <PlainReadout
            key={l.leg}
            label={t("live_metrics.prb.leg_in_use", { leg: legName(l.leg) })}
            value={
              l.maxPrb === null
                ? fmt(l.nowPrb)
                : `${fmt(l.nowPrb)} / ${l.maxPrb}${l.share === null ? "" : ` · ${fmt(l.share, 0)}%`}`
            }
          />
        ))}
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
          leftDomain={[0, 100]}
          rightDomain={[0, ceiling]}
          leftUnit="%"
          className={CHART_BOX_TALL}
          ariaLabel={t("live_metrics.prb.title")}
        />
      ) : (
        <p className={cn(CHART_BOX_TALL, CHART.EMPTY)}>{t("live_metrics.charts.no_reading")}</p>
      )}
    </section>
  );
}
