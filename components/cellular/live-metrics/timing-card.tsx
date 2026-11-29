"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { hasReading } from "@/components/cellular/history/chart-data";
import type { PlotSeries } from "@/components/cellular/history/history-chart";
import { HintIcon } from "@/components/ui/hint-icon";
import { formatDistance } from "@/types/modem-status";
import type { RfLiveSnapshot } from "@/types/rf-live";
import { cn } from "@/lib/utils";

import { toRows, type RfPoint } from "./buffer";
import { lteTaDistanceM, nrTaDistanceM, nrTaStepM } from "./calc";
import { LiveChart } from "./live-chart";
import { PlainReadout } from "./readout";
import { CARD, CHART, CHART_BOX, FULL, HEAD, READOUT, SERIES_TONE, fmt } from "./shapes";

// =============================================================================
// TimingCard - timing advance as a distance estimate, and NR path loss
// =============================================================================
// Distance is an ESTIMATE: one-way, free space, from the timing advance the
// modem reports (see calc.ts for the formulas and their sources). LTE moves in
// 78 m steps; NR's step depends on the carrier's sub-carrier spacing, which is
// why the resolution shown comes from the NR cell's own SCS. Timing advance and
// path loss are the slow half of the feed (read every third second), so their
// lines are drawn as steps.
// =============================================================================

export function TimingCard({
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
  const lte = latest.lte ?? null;
  const nr = latest.nr ?? null;

  const rows = useMemo(
    () =>
      toRows(points, {
        lte_m: (p) => {
          const m = lteTaDistanceM(p.lte_ta);
          return m === null ? null : Math.round(m);
        },
        nr_m: (p) => {
          const m = nrTaDistanceM(p.nr_ta);
          return m === null ? null : Math.round(m);
        },
        loss: (p) => p.nr_pathloss,
      }),
    [points],
  );

  const lteM = lteTaDistanceM(lte?.ta ?? null);
  const nrM = nrTaDistanceM(nr?.ta ?? null);
  const step = nrTaStepM(nr?.scs_khz);
  const dist = (m: number | null) => (m === null ? fmt(null) : formatDistance(m / 1000));

  const distPlots: PlotSeries[] = [];
  if (hasReading(rows, "lte_m")) {
    distPlots.push({
      key: "lte_m",
      label: t("live_metrics.rat.lte"),
      color: SERIES_TONE.lte,
      kind: "step",
      unit: "m",
      decimals: 0,
    });
  }
  if (hasReading(rows, "nr_m")) {
    distPlots.push({
      key: "nr_m",
      label: t("live_metrics.rat.nr"),
      color: SERIES_TONE.nr,
      kind: "step",
      unit: "m",
      decimals: 0,
    });
  }
  const lossPlots: PlotSeries[] = [
    {
      key: "loss",
      label: t("live_metrics.timing.pathloss"),
      color: SERIES_TONE.nr,
      unit: "dB",
      decimals: 0,
    },
  ];

  return (
    <section className={cn(CARD, FULL)}>
      <header className={HEAD.ROOT}>
        <h2 className={cn(HEAD.TITLE, "flex items-center gap-1.5")}>
          {t("live_metrics.timing.title")}
          <HintIcon label={t("live_metrics.timing.hint_label")}>{t("live_metrics.timing.hint")}</HintIcon>
        </h2>
        <p className={HEAD.DESC}>{t("live_metrics.timing.description")}</p>
      </header>

      <div className={READOUT.GRID}>
        {lte ? (
          <>
            <PlainReadout label={t("live_metrics.timing.lte_ta")} value={fmt(lte.ta)} />
            <PlainReadout label={t("live_metrics.timing.lte_distance")} value={dist(lteM)} />
          </>
        ) : null}
        {nr ? (
          <>
            <PlainReadout label={t("live_metrics.timing.nr_ta")} value={fmt(nr.ta)} />
            <PlainReadout label={t("live_metrics.timing.nr_distance")} value={dist(nrM)} />
            <PlainReadout
              label={t("live_metrics.timing.nr_resolution")}
              value={step === null ? fmt(null) : `±${fmt(step, 0)}`}
              unit="m"
            />
            <PlainReadout label={t("live_metrics.timing.pathloss")} value={fmt(nr.pathloss)} unit="dB" />
          </>
        ) : null}
      </div>

      <div className={CHART.GRID}>
        <div className={CHART.ROOT}>
          <h3 className={CHART.TITLE}>
            {t("live_metrics.timing.distance_chart")}
            <span className={CHART.UNIT}>m</span>
          </h3>
          {distPlots.length > 0 ? (
            <LiveChart
              rows={rows}
              series={distPlots}
              windowStart={windowStart}
              windowEnd={windowEnd}
              leftDomain={null}
              leftUnit="m"
              integerTicks
              ariaLabel={t("live_metrics.timing.distance_chart")}
            />
          ) : (
            <p className={cn(CHART_BOX, CHART.EMPTY)}>{t("live_metrics.charts.no_reading")}</p>
          )}
        </div>
        <div className={CHART.ROOT}>
          <h3 className={CHART.TITLE}>
            {t("live_metrics.timing.pathloss")}
            <span className={CHART.UNIT}>dB</span>
          </h3>
          {hasReading(rows, "loss") ? (
            <LiveChart
              rows={rows}
              series={lossPlots}
              windowStart={windowStart}
              windowEnd={windowEnd}
              leftDomain={null}
              leftUnit="dB"
              integerTicks
              ariaLabel={t("live_metrics.timing.pathloss")}
            />
          ) : (
            <p className={cn(CHART_BOX, CHART.EMPTY)}>{t("live_metrics.charts.no_reading")}</p>
          )}
        </div>
      </div>
    </section>
  );
}
