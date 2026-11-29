"use client";

import React, { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { HintIcon } from "@/components/ui/hint-icon";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import { MetricBar } from "@/components/ui/metric-bar";
import { TickingValue } from "@/components/ui/ticking-value";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useDataUsed } from "@/hooks/use-data-used";
import {
  currentPeriod,
  formatBytesShort,
  formatGb,
  quotaProgress,
} from "@/lib/data-usage";
import { cn } from "@/lib/utils";

import { PillRow } from "./pill-row";
import { ABSENT, DIRECTION, LANE, VALUE_CLASS } from "./shapes";

// The full view carries the chart stack, so it is not part of the dashboard's
// first paint: recharts arrives the first time someone opens it.
const DataUsedDialog = dynamic(() => import("./data-used-dialog"), { ssr: false });

// =============================================================================
// Data Used — the dashboard row, its quota line and the way into the full view
// =============================================================================
// Extracted from device-metrics.tsx unchanged in behaviour: the running total
// since install, in three significant figures, direction ink on the glyphs only.
// New: an expand control at the row's end (the Connection Quality card's
// pattern) opening daily and monthly bars and the quota editor, and, while a
// monthly quota is set, a second row: "This month: X of Y GB" with a 56px meter
// that warns from 80 % and fails from 100 %.
//
// The counter is read on the router itself, so it is NOT gated on the modem
// answering. A counter the sampler stopped refreshing is a photograph: absent.
// =============================================================================

export function DataUsedRow() {
  const { t } = useTranslation("dashboard");
  const usage = useDataUsed();
  const { data, daily, quota } = usage;
  const live = data && !data.stale ? data : null;

  const [open, setOpen] = useState(false);
  // Mounts on first open and stays, so the dialog's view survives a close.
  const [mounted, setMounted] = useState(false);

  const period = useMemo(
    () => (quota?.monthly_gb ? currentPeriod(daily, quota.reset_day) : null),
    [daily, quota],
  );
  const progress = period ? quotaProgress(period.total, quota?.monthly_gb) : null;

  return (
    <>
      <PillRow
        label={
          <>
            <span className="truncate">{t("metrics.data_used_label")}</span>
            {/* Only while the figure comes from the netdev fallback, which
                misses traffic the modem forwards in hardware. */}
            {live?.source === "netdev" && (
              <HintIcon label={t("metrics.data_used_label")}>
                {t("metrics.data_used_partial_hint")}
              </HintIcon>
            )}
          </>
        }
      >
        <span className="flex items-center gap-1.5">
          <span className={cn(VALUE_CLASS, "flex items-center gap-0.5")}>
            <MaterialSymbol
              name={DIRECTION.DOWN.ICON}
              size={16}
              filled
              className={DIRECTION.DOWN.CLASS}
            />
            <TickingValue value={live?.rxBytes ?? null}>
              {live ? formatBytesShort(live.rxBytes) : ABSENT}
            </TickingValue>
          </span>
          <span className={cn(VALUE_CLASS, "flex items-center gap-0.5")}>
            <MaterialSymbol
              name={DIRECTION.UP.ICON}
              size={16}
              filled
              className={DIRECTION.UP.CLASS}
            />
            <TickingValue value={live?.txBytes ?? null}>
              {live ? formatBytesShort(live.txBytes) : ABSENT}
            </TickingValue>
          </span>
        </span>
        {/* The 24px control sits in a 20px line box: the negative margins hand
            the 4px back so the row stays the 40px its skeleton mirrors. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="-my-0.5 -mr-2 text-on-surface-variant pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:size-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2"
              aria-label={t("data_used.expand_aria")}
              aria-haspopup="dialog"
              onClick={() => {
                setMounted(true);
                setOpen(true);
              }}
            >
              <MaterialSymbol name="open_in_full" size={16} />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">{t("data_used.expand_aria")}</TooltipContent>
        </Tooltip>
      </PillRow>

      {period && progress && quota?.monthly_gb ? (
        <PillRow label={<span className="truncate">{t("data_used.this_month")}</span>}>
          <span className={cn(VALUE_CLASS, "tabular-nums")}>
            {t("data_used.of_quota", {
              used: formatGb(period.total),
              quota: quota.monthly_gb,
            })}
          </span>
          <span className={LANE}>
            <MetricBar
              value={progress.fillPct}
              max={100}
              warnAt={80}
              dangerAt={100}
              track="surface-container-high"
            />
          </span>
          <span className="sr-only">
            {t("data_used.pct_used", { pct: Math.round(progress.pct) })}
          </span>
        </PillRow>
      ) : null}

      {mounted ? (
        <DataUsedDialog open={open} onOpenChange={setOpen} usage={usage} />
      ) : null}
    </>
  );
}
