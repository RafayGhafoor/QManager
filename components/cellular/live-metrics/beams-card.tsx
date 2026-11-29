"use client";

import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { HintIcon } from "@/components/ui/hint-icon";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { RSRP_THRESHOLDS } from "@/types/modem-status";
import type { RfLiveSnapshot } from "@/types/rf-live";
import { cn } from "@/lib/utils";

import { groupBeamsByPci, sortBeams } from "./calc";
import { PanelEmpty } from "@/components/cellular/history/empty-state";
import { GradedCell } from "./rsrp-cell";
import { CARD, FULL, HEAD, TABLE, fmt } from "./shapes";

// =============================================================================
// BeamsCard - the NR cells the radio can hear, and each cell's SSB beams
// =============================================================================
// Two tables from one list. "Cells detected" groups the beams by PCI (best beam,
// how many beams, serving or neighbour); "SSB beams" is the raw list, strongest
// first, with the serving cell's rows marked. The beam count the modem prints is
// a count, not the serving beam, so nothing here reads it as one.
// =============================================================================

export function BeamsCard({ latest }: { latest: RfLiveSnapshot }) {
  const { t } = useTranslation("cellular");
  const servingPci = latest.nr?.pci ?? null;
  const beams = latest.beams ?? [];
  const rows = sortBeams(beams);
  const cells = groupBeamsByPci(beams, servingPci);

  return (
    <section className={cn(CARD, FULL)}>
      <header className={HEAD.ROOT}>
        <h2 className={cn(HEAD.TITLE, "flex items-center gap-1.5")}>
          {t("live_metrics.beams.title")}
          <HintIcon label={t("live_metrics.beams.hint_label")}>{t("live_metrics.beams.hint")}</HintIcon>
        </h2>
        <p className={HEAD.DESC}>{t("live_metrics.beams.description")}</p>
      </header>

      {rows.length === 0 ? (
        <PanelEmpty icon="cell_tower" body={t("live_metrics.beams.empty")} />
      ) : (
        <div className="grid grid-cols-1 gap-x-8 gap-y-6 @4xl/card:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-medium text-on-surface-variant">
              {t("live_metrics.beams.cells_title", { count: cells.length })}
            </h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={TABLE.HEAD}>{t("live_metrics.header.pci")}</TableHead>
                  <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.beams.best")}</TableHead>
                  <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.beams.count")}</TableHead>
                  <TableHead className={TABLE.HEAD}>{t("live_metrics.beams.role")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cells.map((cell) => (
                  <TableRow key={cell.pci}>
                    <TableCell className={TABLE.CELL}>{cell.pci}</TableCell>
                    <TableCell className={cn(TABLE.CELL, "text-end")}>
                      <GradedCell value={cell.bestRsrp} thresholds={RSRP_THRESHOLDS} />
                    </TableCell>
                    <TableCell className={cn(TABLE.CELL, "text-end")}>{cell.beams}</TableCell>
                    <TableCell className={TABLE.CELL}>
                      {cell.role === "serving" ? (
                        <Badge variant="success">
                          <MaterialSymbol name="check_circle" size={12} />
                          {t("live_metrics.beams.serving")}
                        </Badge>
                      ) : (
                        <Badge variant="muted">
                          <MaterialSymbol name="radar" size={12} />
                          {t("live_metrics.beams.neighbour")}
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-medium text-on-surface-variant">
              {t("live_metrics.beams.beams_title", { count: rows.length })}
            </h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={TABLE.HEAD}>{t("live_metrics.header.pci")}</TableHead>
                  <TableHead className={TABLE.HEAD}>{t("live_metrics.beams.beam")}</TableHead>
                  <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.charts.rsrp")}</TableHead>
                  <TableHead className={cn(TABLE.HEAD, "text-end")}>{t("live_metrics.charts.rsrq")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow
                    key={`${row.pci}-${row.beam}`}
                    className={row.pci === servingPci ? "bg-surface-container" : undefined}
                  >
                    <TableCell className={cn(TABLE.CELL, row.pci === servingPci && "font-semibold")}>
                      {row.pci}
                    </TableCell>
                    <TableCell className={TABLE.CELL}>{row.beam}</TableCell>
                    <TableCell className={cn(TABLE.CELL, "text-end")}>
                      <GradedCell value={row.rsrp} thresholds={RSRP_THRESHOLDS} />
                    </TableCell>
                    <TableCell className={cn(TABLE.CELL_MUTED, "text-end")}>
                      {fmt(row.rsrq)} dB
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </section>
  );
}
