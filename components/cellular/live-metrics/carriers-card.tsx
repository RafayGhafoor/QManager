"use client";

import { useTranslation } from "react-i18next";

import { PanelEmpty } from "@/components/cellular/history/empty-state";
import { Tag } from "@/components/ui/tag";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { RSRP_THRESHOLDS } from "@/types/modem-status";
import type { RfCarrier } from "@/types/rf-live";
import { cn } from "@/lib/utils";

import { GradedCell } from "./rsrp-cell";
import { CARD, FULL, HEAD, TABLE, fmt } from "./shapes";

// =============================================================================
// CarriersCard - every component carrier the radio is aggregating
// =============================================================================
// Identity (primary or secondary, which radio, band, width) is Tags; the signal
// figures are plain tabular numbers, RSRP graded like everywhere else.
// =============================================================================

export function CarriersCard({ carriers }: { carriers: RfCarrier[] }) {
  const { t } = useTranslation("cellular");
  return (
    <section className={cn(CARD, FULL)}>
      <header className={HEAD.ROOT}>
        <h2 className={HEAD.TITLE}>{t("live_metrics.carriers.title")}</h2>
        <p className={HEAD.DESC}>{t("live_metrics.carriers.description")}</p>
      </header>
      {carriers.length === 0 ? (
        <PanelEmpty icon="stacks" body={t("live_metrics.carriers.empty")} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={TABLE.HEAD}>{t("live_metrics.carriers.carrier")}</TableHead>
              <TableHead className={TABLE.HEAD}>{t("live_metrics.carriers.band")}</TableHead>
              <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.header.bandwidth")}</TableHead>
              <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.carriers.channel")}</TableHead>
              <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.header.pci")}</TableHead>
              <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.charts.rsrp")}</TableHead>
              <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.charts.rsrq")}</TableHead>
              <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.carriers.rssi")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {carriers.map((carrier, index) => (
              <TableRow key={`${carrier.type}-${carrier.band}-${carrier.pci}-${index}`}>
                <TableCell className={TABLE.CELL}>
                  <Tag>{t(`live_metrics.carriers.${carrier.type === "PCC" ? "primary" : "secondary"}`)}</Tag>
                </TableCell>
                <TableCell className={TABLE.CELL}>
                  <Tag variant={carrier.tech === "NR" ? "nr" : "lte"}>{carrier.band}</Tag>
                </TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>
                  {carrier.bw_mhz === null ? fmt(null) : `${carrier.bw_mhz} MHz`}
                </TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>{fmt(carrier.earfcn)}</TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>{fmt(carrier.pci)}</TableCell>
                <TableCell className={cn(TABLE.CELL, "text-end")}>
                  <GradedCell value={carrier.rsrp} thresholds={RSRP_THRESHOLDS} />
                </TableCell>
                <TableCell className={cn(TABLE.CELL_MUTED, "text-end")}>
                  {carrier.rsrq === null ? fmt(null) : `${carrier.rsrq} dB`}
                </TableCell>
                <TableCell className={cn(TABLE.CELL_MUTED, "text-end")}>
                  {carrier.rssi === null ? fmt(null) : `${carrier.rssi} dBm`}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
