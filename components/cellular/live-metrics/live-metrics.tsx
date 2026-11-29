"use client";

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PanelSkeleton } from "@/components/cellular/history/panel-skeleton";
import { CellularPageHeader } from "@/components/cellular/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import type { MaterialSymbolName } from "@/components/ui/material-symbol-names";
import { SegmentedField } from "@/components/ui/segmented-field";
import { Skeleton } from "@/components/ui/skeleton";
import { TonalBanner } from "@/components/ui/tonal-banner";
import { useRfLive } from "@/hooks/use-rf-live";
import type { RfLiveStatus } from "@/types/rf-live";
import { cn } from "@/lib/utils";

import { AntennasCard } from "./antennas-card";
import { BeamsCard } from "./beams-card";
import {
  WINDOWS_SECONDS,
  windowPoints,
  type WindowSeconds,
} from "./buffer";
import { CarriersCard } from "./carriers-card";
import { DistributionsCard } from "./distributions-card";
import { EfficiencyCard } from "./efficiency-card";
import { HeaderStrip } from "./header-strip";
import { PrbCard } from "./prb-card";
import { RadioCard } from "./radio-card";
import { FULL, GRID, HERO, LIVE_CONTROLS, PAGE_SHELL, STACK } from "./shapes";
import { ThroughputCard } from "./throughput-card";
import { TimingCard } from "./timing-card";

// =============================================================================
// Live RF - one-second radio readings for tuning
// =============================================================================
// One lease, one snapshot a second, ten minutes of it in memory. The window
// pill, Pause and Clear act on the page's own buffer; none of them touches the
// modem's configuration. Every chart on the page hovers as one (a shared
// crosshair) and every graded line uses Cell History's quality colours.
//
// THREE STATES. Loading is card-shaped skeletons of the loaded shells; empty is
// the radio having nothing to read (no service); error keeps whatever is on
// screen and says it is not updating, or, with nothing on screen, says the
// readings are unavailable.
// =============================================================================

const WINDOW_LABEL: Record<WindowSeconds, string> = {
  60: "live_metrics.controls.w1",
  300: "live_metrics.controls.w5",
  600: "live_metrics.controls.w10",
};

const STATUS: Record<
  RfLiveStatus,
  { variant: "success" | "warning" | "destructive" | "info" | "muted"; glyph: MaterialSymbolName }
> = {
  live: { variant: "success", glyph: "sensors" },
  stale: { variant: "warning", glyph: "sync_problem" },
  modem_busy: { variant: "warning", glyph: "hourglass_top" },
  paused: { variant: "muted", glyph: "pause" },
  hidden: { variant: "muted", glyph: "visibility_off" },
  connecting: { variant: "info", glyph: "sync" },
  unavailable: { variant: "destructive", glyph: "error" },
};

function PageSkeleton() {
  return (
    <div className="flex flex-col gap-5" aria-hidden>
      <Skeleton className={cn(HERO, FULL, "h-48 rounded-hero")} />
      <PanelSkeleton />
      <PanelSkeleton />
    </div>
  );
}

export function LiveMetrics() {
  const { t } = useTranslation("cellular");
  const [windowSec, setWindowSec] = useState<WindowSeconds>(300);
  const { status, latest, points, paused, autoPaused, pause, resume, clear } = useRfLive();

  const end = points.length > 0 ? points[points.length - 1].t : null;
  const view = useMemo(
    () => (end === null ? [] : windowPoints(points, windowSec, end)),
    [points, windowSec, end],
  );
  const windowEnd = end ?? 0;
  const windowStart = windowEnd - windowSec;
  const frame = { windowStart, windowEnd };
  const chip = STATUS[status];

  const hasRadio = Boolean(latest?.lte || latest?.nr);
  const loading = latest === null && (status === "connecting" || status === "live");
  const failed = latest === null && !loading;

  return (
    <div className={PAGE_SHELL}>
      <CellularPageHeader
        title={t("live_metrics.page.title")}
        description={t("live_metrics.page.description")}
      />

      <div className={LIVE_CONTROLS}>
        <SegmentedField
          value={String(windowSec)}
          onValueChange={(next) => setWindowSec(Number(next) as WindowSeconds)}
          options={WINDOWS_SECONDS.map((value) => ({
            value: String(value),
            label: t(WINDOW_LABEL[value]),
            numeric: true,
          }))}
          ariaLabel={t("live_metrics.controls.window_aria")}
          breakpoint="never"
          glyph={() => null}
        />
        <Button
          type="button"
          variant="tonal-neutral"
          size="sm"
          onClick={paused ? resume : pause}
        >
          <MaterialSymbol name={paused ? "play_arrow" : "pause"} size={16} />
          {paused ? t("live_metrics.controls.resume") : t("live_metrics.controls.pause")}
        </Button>
        <Button
          type="button"
          variant="tonal-neutral"
          size="sm"
          onClick={clear}
          disabled={points.length === 0}
        >
          <MaterialSymbol name="delete_sweep" size={16} />
          {t("live_metrics.controls.clear")}
        </Button>
        <Badge variant={chip.variant} role="status">
          <MaterialSymbol name={chip.glyph} size={12} />
          {t(`live_metrics.status.${status}`)}
        </Badge>
      </div>

      {latest !== null && (status === "stale" || status === "modem_busy") ? (
        <TonalBanner tone="warning" icon="warning" size="compact" title={t(`live_metrics.status.${status}`)}>
          {t(status === "stale" ? "live_metrics.banner.stale" : "live_metrics.banner.busy")}
        </TonalBanner>
      ) : null}

      {loading ? <PageSkeleton /> : null}

      {failed ? (
        <TonalBanner
          tone={status === "unavailable" ? "destructive" : "warning"}
          icon={status === "unavailable" ? "error" : "warning"}
          title={t(`live_metrics.status.${status}`)}
        >
          {t(
            status === "unavailable"
              ? "live_metrics.banner.unavailable"
              : status === "paused"
                ? "live_metrics.banner.paused_empty"
                : status === "hidden"
                  ? "live_metrics.banner.hidden_empty"
                  : "live_metrics.banner.stale",
          )}
        </TonalBanner>
      ) : null}

      {autoPaused ? (
        <TonalBanner tone="info" icon="info" title={t("live_metrics.status.paused")}>
          {t("live_metrics.banner.session_cap")}
        </TonalBanner>
      ) : null}

      {latest !== null && !hasRadio ? (
        <TonalBanner tone="info" icon="info">
          {t("live_metrics.banner.no_radio")}
        </TonalBanner>
      ) : null}

      {latest !== null && hasRadio ? (
        <div className="flex flex-col gap-5">
          <HeaderStrip latest={latest} points={view} />

          <div className={GRID}>
            <ThroughputCard points={view} {...frame} />
            <PrbCard latest={latest} points={view} {...frame} />
          </div>

          {latest.lte ? (
            <RadioCard leg="lte" data={latest.lte} points={view} {...frame} />
          ) : null}
          {latest.nr ? (
            <RadioCard leg="nr" data={latest.nr} points={view} {...frame} />
          ) : null}

          <TimingCard latest={latest} points={view} {...frame} />

          <div className={STACK}>
            {latest.nr ? <BeamsCard latest={latest} /> : null}
            <CarriersCard carriers={latest.carriers ?? []} />
            <AntennasCard latest={latest} />
            <DistributionsCard latest={latest} points={view} />
            <EfficiencyCard latest={latest} points={view} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default LiveMetrics;
