"use client";

import dynamic from "next/dynamic";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { gradeColor, GRADES, type Grade } from "@/components/cellular/history/quality-grade";
import { Skeleton } from "@/components/ui/skeleton";
import type { RfLiveSnapshot } from "@/types/rf-live";
import { cn } from "@/lib/utils";

import type { RfPoint } from "./buffer";
import { histogram, scatterPoints } from "./calc";
import { CARD, CHART, FULL, HEAD, SERIES_TONE } from "./shapes";

// =============================================================================
// DistributionsCard - how the window was spent, not how it ended
// =============================================================================
// Histograms of rank, CQI and DL MCS per radio (the share of the window at each
// value, with n), and two scatters: SINR against DL MCS (does the link adapt to
// signal) and PRBs against download rate (is the rate scheduler-bound). All of
// it reads the in-memory window; nothing here is archived.
// =============================================================================

const loading = () => <Skeleton className="h-[150px] w-full rounded-tile" />;
const HistogramChart = dynamic(
  () => import("./distribution-charts").then((m) => m.HistogramChart),
  { ssr: false, loading },
);
const ScatterPlot = dynamic(
  () => import("./distribution-charts").then((m) => m.ScatterPlot),
  { ssr: false, loading: () => <Skeleton className="h-[200px] w-full rounded-tile" /> },
);

type Leg = "lte" | "nr";

const SPATIAL = () => SERIES_TONE.spatial;

function HistTile({
  title,
  values,
  min,
  max,
  step,
  color,
}: {
  title: string;
  values: (number | null)[];
  min: number;
  max: number;
  step?: number;
  color: (value: number) => string;
}) {
  const { t } = useTranslation("cellular");
  const h = useMemo(() => histogram(values, { min, max, step }), [values, min, max, step]);
  return (
    <div className={CHART.ROOT}>
      <h3 className={CHART.TITLE}>
        {title}
        <span className={CHART.UNIT}>{t("live_metrics.distributions.n", { count: h.n })}</span>
      </h3>
      {h.n === 0 ? (
        <p className={cn("h-[150px] w-full", CHART.EMPTY)}>{t("live_metrics.charts.no_reading")}</p>
      ) : (
        <HistogramChart histogram={h} color={color} ariaLabel={title} />
      )}
    </div>
  );
}

export function DistributionsCard({
  latest,
  points,
}: {
  latest: RfLiveSnapshot;
  points: RfPoint[];
}) {
  const { t } = useTranslation("cellular");
  const legs: Leg[] = [];
  if (latest.lte) legs.push("lte");
  if (latest.nr) legs.push("nr");

  const col = (key: keyof RfPoint) => points.map((p) => p[key] as number | null);
  const graded = (g: Grade) => (v: number) => gradeColor(v, g);
  const prbLeg: Leg = latest.nr ? "nr" : "lte";

  const prbVsDl = useMemo(
    () =>
      scatterPoints(
        points,
        (p) => p[`${prbLeg}_prb`],
        (p) => (p.dl_bps === null ? null : Math.round(p.dl_bps / 1e4) / 100),
      ),
    [points, prbLeg],
  );
  const sinrVsMcs = useMemo(
    () =>
      Object.fromEntries(
        legs.map((leg) => [
          leg,
          scatterPoints(
            points,
            (p) => p[`${leg}_sinr`],
            (p) => p[`${leg}_mcs`],
          ),
        ]),
      ) as Record<Leg, ReturnType<typeof scatterPoints>>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [points, legs.join()],
  );

  return (
    <section className={cn(CARD, FULL)}>
      <header className={HEAD.ROOT}>
        <h2 className={HEAD.TITLE}>{t("live_metrics.distributions.title")}</h2>
        <p className={HEAD.DESC}>{t("live_metrics.distributions.description")}</p>
      </header>

      {legs.map((leg) => (
        <div key={leg} className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold">{t(`live_metrics.rat.${leg}`)}</h3>
          <div className={cn(CHART.GRID, "@2xl/card:grid-cols-3")}>
            <HistTile
              title={t("live_metrics.charts.rank")}
              values={col(`${leg}_ri`)}
              min={1}
              max={4}
              color={SPATIAL}
            />
            <HistTile
              title={t("live_metrics.charts.cqi")}
              values={col(`${leg}_cqi`)}
              min={0}
              max={15}
              color={graded(GRADES[`${leg}_cqi`])}
            />
            <HistTile
              title={t("live_metrics.charts.dl_mcs")}
              values={col(`${leg}_mcs`)}
              min={0}
              max={27}
              step={3}
              color={graded(GRADES[`${leg}_mcs`])}
            />
          </div>
        </div>
      ))}

      <div className={CHART.GRID}>
        {legs.map((leg) => (
          <div key={leg} className={CHART.ROOT}>
            <h3 className={CHART.TITLE}>
              {t("live_metrics.distributions.sinr_mcs", { rat: t(`live_metrics.rat.${leg}`) })}
            </h3>
            {sinrVsMcs[leg].length === 0 ? (
              <p className={cn("h-[200px] w-full", CHART.EMPTY)}>{t("live_metrics.charts.no_reading")}</p>
            ) : (
              <ScatterPlot
                points={sinrVsMcs[leg]}
                color={leg === "nr" ? SERIES_TONE.nr : SERIES_TONE.lte}
                xLabel={t("live_metrics.charts.sinr")}
                yLabel={t("live_metrics.charts.dl_mcs")}
                xDomain={["auto", "auto"]}
                yDomain={[0, 28]}
                ariaLabel={t("live_metrics.distributions.sinr_mcs", { rat: t(`live_metrics.rat.${leg}`) })}
              />
            )}
          </div>
        ))}
        <div className={CHART.ROOT}>
          <h3 className={CHART.TITLE}>{t("live_metrics.distributions.prb_dl")}</h3>
          {prbVsDl.length === 0 ? (
            <p className={cn("h-[200px] w-full", CHART.EMPTY)}>{t("live_metrics.charts.no_reading")}</p>
          ) : (
            <ScatterPlot
              points={prbVsDl}
              color={SERIES_TONE.down}
              xLabel={t("live_metrics.prb.count")}
              yLabel="Mbit/s"
              xDomain={[0, "auto"]}
              yDomain={[0, "auto"]}
              ariaLabel={t("live_metrics.distributions.prb_dl")}
            />
          )}
        </div>
      </div>
    </section>
  );
}
