"use client";

import { useTranslation } from "react-i18next";

import { HintIcon } from "@/components/ui/hint-icon";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tag } from "@/components/ui/tag";
import type { RfLiveSnapshot } from "@/types/rf-live";
import { cn } from "@/lib/utils";

import { peak, recentMean, type RfPoint } from "./buffer";
import {
  lteBandIsTdd,
  lteCeilingBps,
  lteMaxPrb,
  nrBandIsTdd,
  nrCeilingBps,
  nrMaxPrb,
  spectralEfficiency,
} from "./calc";
import { PlainReadout } from "./readout";
import { CARD, FULL, HEAD, READOUT, TABLE, fmt, mbps } from "./shapes";

// =============================================================================
// EfficiencyCard - what the link's own settings could carry, against what it did
// =============================================================================
// An ESTIMATE, labelled as one on the card: the modulation and rank the modem is
// using now (averaged over the last ten seconds), applied to the whole carrier,
// through the standard's tables (see calc.ts). It does not know the operator's
// scheduler, the TDD pattern (a DDDSU-like share is assumed) or whether the
// network is giving this device every PRB, so the measured rate sitting well
// under it is normal and tells you about load, not about a fault.
// =============================================================================

interface Row {
  leg: "lte" | "nr";
  mcs: number | null;
  ri: number | null;
  maxPrb: number | null;
  bwMhz: number | null;
  ceiling: number | null;
}

export function EfficiencyCard({
  latest,
  points,
}: {
  latest: RfLiveSnapshot;
  points: RfPoint[];
}) {
  const { t } = useTranslation("cellular");
  const rows: Row[] = [];

  if (latest.lte) {
    const mcs = recentMean(points, "lte_mcs");
    const ri = recentMean(points, "lte_ri");
    const maxPrb = lteMaxPrb(latest.lte.bw_mhz);
    rows.push({
      leg: "lte",
      mcs,
      ri,
      maxPrb,
      bwMhz: latest.lte.bw_mhz,
      ceiling: lteCeilingBps({
        mcs: mcs === null ? null : Math.round(mcs),
        ri,
        prb: maxPrb,
        tdd: lteBandIsTdd(latest.lte.band),
      }),
    });
  }
  if (latest.nr) {
    const mcs = recentMean(points, "nr_mcs");
    const ri = recentMean(points, "nr_ri");
    const maxPrb = nrMaxPrb(latest.nr.bw_mhz, latest.nr.scs_khz);
    rows.push({
      leg: "nr",
      mcs,
      ri,
      maxPrb,
      bwMhz: latest.nr.bw_mhz,
      ceiling: nrCeilingBps({
        mcs: mcs === null ? null : Math.round(mcs),
        ri,
        prb: maxPrb,
        scsKhz: latest.nr.scs_khz,
        tdd: nrBandIsTdd(latest.nr.band),
      }),
    });
  }

  const total = rows.reduce<number | null>(
    (sum, r) => (r.ceiling === null ? sum : (sum ?? 0) + r.ceiling),
    null,
  );
  const measuredPeak = peak(points, "dl_bps");
  const measuredNow = points[points.length - 1]?.dl_bps ?? null;

  return (
    <section className={cn(CARD, FULL)}>
      <header className={HEAD.ROOT}>
        <h2 className={cn(HEAD.TITLE, "flex items-center gap-1.5")}>
          {t("live_metrics.efficiency.title")}
          <HintIcon label={t("live_metrics.efficiency.hint_label")}>{t("live_metrics.efficiency.hint")}</HintIcon>
        </h2>
        <p className={HEAD.DESC}>{t("live_metrics.efficiency.description")}</p>
      </header>

      <div className={READOUT.GRID}>
        <PlainReadout
          label={t("live_metrics.efficiency.ceiling")}
          value={mbps(total, 0)}
          unit="Mbit/s"
        />
        <PlainReadout
          label={t("live_metrics.efficiency.measured_now")}
          value={mbps(measuredNow)}
          unit="Mbit/s"
          tone="text-downlink-on-surface"
          glyph="arrow_downward"
        />
        <PlainReadout
          label={t("live_metrics.efficiency.measured_peak")}
          value={mbps(measuredPeak)}
          unit="Mbit/s"
          tone="text-downlink-on-surface"
          glyph="arrow_downward"
        />
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className={TABLE.HEAD}>{t("live_metrics.efficiency.radio")}</TableHead>
            <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.charts.dl_mcs")}</TableHead>
            <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.efficiency.layers")}</TableHead>
            <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.efficiency.carrier_prb")}</TableHead>
            <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.efficiency.estimate")}</TableHead>
            <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.efficiency.per_hz")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const eff = spectralEfficiency(row.ceiling, row.bwMhz);
            return (
              <TableRow key={row.leg}>
                <TableCell className={TABLE.CELL}>
                  <Tag variant={row.leg}>{t(`live_metrics.rat.${row.leg}`)}</Tag>
                </TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>{fmt(row.mcs, 1)}</TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>{fmt(row.ri, 1)}</TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>{fmt(row.maxPrb)}</TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>
                  {row.ceiling === null ? fmt(null) : `${mbps(row.ceiling, 0)} Mbit/s`}
                </TableCell>
                <TableCell className={cn(TABLE.CELL_MUTED, "text-end")}>
                  {eff === null ? fmt(null) : `${eff.toFixed(1)} bit/s/Hz`}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <p className="text-[0.6875rem] leading-relaxed text-on-surface-variant text-pretty">
        {t("live_metrics.efficiency.note")}
      </p>
    </section>
  );
}
