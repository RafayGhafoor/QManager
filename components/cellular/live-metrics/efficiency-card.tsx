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
  prbShare,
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
  band: number | null;
  mcs: number | null;
  ri: number | null;
  maxPrb: number | null;
  /** Mean PRBs this device got over the last few samples. */
  prbNow: number | null;
  /** prbNow as a percentage of maxPrb. */
  sharePct: number | null;
  bwMhz: number | null;
  ceiling: number | null;
  /** ceiling scaled by this device's share of the carrier, while downloading. */
  atShare: number | null;
}

/** Above this the download is busy enough for a PRB share to mean something. */
const SATURATED_BPS = 20_000_000;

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
    const prbNow = recentMean(points, "lte_prb");
    rows.push({
      leg: "lte",
      band: latest.lte.band,
      mcs,
      ri,
      maxPrb,
      prbNow,
      sharePct: prbShare(prbNow, maxPrb),
      atShare: null,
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
    const prbNow = recentMean(points, "nr_prb");
    rows.push({
      leg: "nr",
      band: latest.nr.band,
      mcs,
      ri,
      maxPrb,
      prbNow,
      sharePct: prbShare(prbNow, maxPrb),
      atShare: null,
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
  // Combined at this device's share: only meaningful while the link is busy
  // (an idle device asks for few blocks, which says nothing about the cell).
  const busy = measuredNow !== null && measuredNow >= SATURATED_BPS;
  for (const r of rows) {
    if (r.ceiling !== null) {
      r.atShare = busy && r.sharePct !== null ? (r.ceiling * r.sharePct) / 100 : r.ceiling;
    }
  }
  const combinedAtShare = rows.reduce<number | null>(
    (sum, r) => (r.atShare === null ? sum : (sum ?? 0) + r.atShare),
    null,
  );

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
          label={t("live_metrics.efficiency.combined_share")}
          value={busy ? mbps(combinedAtShare, 0) : fmt(null)}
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
            <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.efficiency.at_share")}</TableHead>
            <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.efficiency.per_hz")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const eff = spectralEfficiency(row.ceiling, row.bwMhz);
            return (
              <TableRow key={row.leg}>
                <TableCell className={TABLE.CELL}>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Tag variant={row.leg}>
                      {row.band === null
                        ? t(`live_metrics.rat.${row.leg}`)
                        : `${row.leg === "nr" ? "n" : "B"}${row.band}`}
                    </Tag>
                    {row.bwMhz === null ? null : (
                      <span className="tabular-nums text-on-surface-variant">{row.bwMhz} MHz</span>
                    )}
                  </span>
                </TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>{fmt(row.mcs, 1)}</TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>{fmt(row.ri, 1)}</TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>
                  {row.maxPrb === null
                    ? fmt(row.prbNow, 0)
                    : `${fmt(row.prbNow, 0)} / ${row.maxPrb}${row.sharePct === null ? "" : ` (${fmt(row.sharePct, 0)}%)`}`}
                </TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>
                  {row.ceiling === null ? fmt(null) : `${mbps(row.ceiling, 0)} Mbit/s`}
                </TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>
                  {row.atShare === null || !busy ? fmt(null) : `${mbps(row.atShare, 0)} Mbit/s`}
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
