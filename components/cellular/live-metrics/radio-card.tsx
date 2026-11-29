"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { GRADES } from "@/components/cellular/history/quality-grade";
import {
  RSRP_THRESHOLDS,
  RSRQ_THRESHOLDS,
  SINR_THRESHOLDS,
} from "@/types/modem-status";
import type { RfLteLeg, RfNrLeg } from "@/types/rf-live";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";

import { toRows, type RfPoint } from "./buffer";
import { ChartTile } from "./chart-tile";
import { QualityReadout, PlainReadout } from "./readout";
import { CARD, CHART, FULL, HEAD, KV, READOUT, SERIES_TONE, fmt } from "./shapes";

// =============================================================================
// RadioCard - one radio leg (LTE anchor or NR): readouts, synced charts, TX power
// =============================================================================
// The two legs are the same card with different keys, so they cannot drift into
// two idioms. Every chart is graded by Cell History's thresholds; rank is the
// spatial hue's (MIMO layers), because layers are neither a direction nor a verdict.
// =============================================================================

export type LegId = "lte" | "nr";

export interface RadioCardProps {
  leg: LegId;
  data: RfLteLeg | RfNrLeg;
  points: RfPoint[];
  windowStart: number;
  windowEnd: number;
}

export function RadioCard({ leg, data, points, windowStart, windowEnd }: RadioCardProps) {
  const { t } = useTranslation("cellular");

  const rows = useMemo(
    () =>
      toRows(points, {
        rsrp: (p) => p[`${leg}_rsrp`],
        rsrq: (p) => p[`${leg}_rsrq`],
        sinr: (p) => p[`${leg}_sinr`],
        cqi: (p) => p[`${leg}_cqi`],
        ri: (p) => p[`${leg}_ri`],
        mcs: (p) => p[`${leg}_mcs`],
        ul_mcs: (p) => p[`${leg}_ul_mcs`],
        tx: (p) => p[`${leg}_tx`],
      }),
    [points, leg],
  );

  const frame = { windowStart, windowEnd };
  const isNr = leg === "nr";
  const identity = isNr ? SERIES_TONE.nr : SERIES_TONE.lte;
  const tx = data.tx;

  return (
    <section className={cn(CARD, FULL)}>
      <header className={HEAD.ROOT}>
        <h2 className={cn(HEAD.TITLE, "flex items-center gap-2")}>
          <Tag variant={isNr ? "nr" : "lte"}>{t(isNr ? "live_metrics.rat.nr" : "live_metrics.rat.lte")}</Tag>
          {t(isNr ? "live_metrics.radio.nr_title" : "live_metrics.radio.lte_title")}
        </h2>
        <p className={HEAD.DESC}>{t(isNr ? "live_metrics.radio.nr_description" : "live_metrics.radio.lte_description")}</p>
      </header>

      <div className={READOUT.GRID}>
        <QualityReadout label={t("live_metrics.charts.rsrp")} value={data.rsrp} unit="dBm" thresholds={RSRP_THRESHOLDS} />
        <QualityReadout label={t("live_metrics.charts.rsrq")} value={data.rsrq} unit="dB" thresholds={RSRQ_THRESHOLDS} />
        <QualityReadout label={t("live_metrics.charts.sinr")} value={data.sinr} unit="dB" thresholds={SINR_THRESHOLDS} />
        <PlainReadout label={t("live_metrics.charts.cqi")} value={fmt(data.cqi)} />
        <PlainReadout label={t("live_metrics.charts.rank")} value={fmt(data.ri)} />
        <PlainReadout label={t("live_metrics.charts.dl_mcs")} value={fmt(data.mcs)} />
      </div>

      <div className={CHART.GRID}>
        <ChartTile title={t("live_metrics.charts.rsrp")} rows={rows} field="rsrp" axis="rsrp" grade={GRADES.rsrp} {...frame} />
        <ChartTile title={t("live_metrics.charts.rsrq")} rows={rows} field="rsrq" axis="rsrq" grade={GRADES.rsrq} {...frame} />
        <ChartTile title={t("live_metrics.charts.sinr")} rows={rows} field="sinr" axis="sinr" grade={GRADES.sinr} {...frame} />
        <ChartTile
          title={t("live_metrics.charts.cqi")}
          rows={rows}
          field="cqi"
          axis={isNr ? "nr_cqi" : "lte_cqi"}
          grade={isNr ? GRADES.nr_cqi : GRADES.lte_cqi}
          tone={identity}
          {...frame}
        />
        <ChartTile
          title={t("live_metrics.charts.rank")}
          rows={rows}
          field="ri"
          axis={isNr ? "nr_ri" : "lte_ri"}
          tone={SERIES_TONE.spatial}
          {...frame}
        />
        <ChartTile
          title={t("live_metrics.charts.dl_mcs")}
          rows={rows}
          field="mcs"
          axis={isNr ? "nr_mcs" : "lte_mcs"}
          grade={isNr ? GRADES.nr_mcs : GRADES.lte_mcs}
          {...frame}
        />
        <ChartTile
          title={t("live_metrics.charts.ul_mcs")}
          rows={rows}
          field="ul_mcs"
          axis="ul_mcs"
          grade={GRADES.ul_mcs}
          {...frame}
        />
        <ChartTile
          title={t("live_metrics.charts.tx_pusch")}
          rows={rows}
          field="tx"
          axis={isNr ? "nr_tx_power" : "tx_power"}
          grade={isNr ? GRADES.nr_tx_power : GRADES.tx_power}
          {...frame}
        />
      </div>

      <div className="flex flex-col gap-2">
        <h3 className={CHART.TITLE}>{t("live_metrics.radio.tx_title")}</h3>
        <dl className={KV.LIST}>
          {(
            [
              ["pusch", tx.pusch],
              ["pucch", tx.pucch],
              ["srs", tx.srs],
              ["prach", tx.prach],
            ] as const
          ).map(([key, value]) => (
            <div key={key} className={KV.ROW}>
              <dt className={KV.KEY}>{t(`live_metrics.radio.tx_${key}`)}</dt>
              <dd className={KV.VALUE}>
                {value === null ? fmt(null) : `${value} dBm`}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
