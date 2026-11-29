"use client";

import { useTranslation } from "react-i18next";

import { PanelEmpty } from "@/components/cellular/history/empty-state";
import { ANTENNA } from "@/components/cellular/history/shapes";
import {
  qualityInkClass,
  qualityMeterTone,
} from "@/components/cellular/signal-quality-display";
import { Badge } from "@/components/ui/badge";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import { MetricBar } from "@/components/ui/metric-bar";
import { Tag } from "@/components/ui/tag";
import { antennaHealth, techAntennaHealth, type AntennaVerdict } from "@/lib/antenna-health";
import {
  ANTENNA_PORTS,
  RSRP_THRESHOLDS,
  getSignalQuality,
  normalizeSignalValue,
  signalToProgress,
} from "@/types/modem-status";
import type { RfAntennas, RfLiveSnapshot } from "@/types/rf-live";
import { cn } from "@/lib/utils";

import { CARD, FULL, HEAD, KV, fmt } from "./shapes";

// =============================================================================
// AntennasCard - the four receive chains, per radio, side by side
// =============================================================================
// The ports see the SAME cell, so they should sit within a few dB of each other.
// A reading goes through `normalizeSignalValue` (the one read boundary), an
// unreported port is an empty track and a dash, and the verdict is the shared
// `antennaHealth` so this card, Cell History and the dashboard cannot disagree.
// =============================================================================

const VERDICT: Record<
  AntennaVerdict,
  { variant: "success" | "warning" | "destructive" | "muted"; glyph: "check_circle" | "warning" | "error" | "help" }
> = {
  ok: { variant: "success", glyph: "check_circle" },
  warning: { variant: "warning", glyph: "warning" },
  destructive: { variant: "destructive", glyph: "error" },
  unknown: { variant: "muted", glyph: "help" },
};

function PortRow({ port, raw, deficit }: { port: number; raw: number | null | undefined; deficit: number | null }) {
  const { t } = useTranslation("cellular");
  const value = normalizeSignalValue(raw, "rsrp");
  const quality = getSignalQuality(value, RSRP_THRESHOLDS);
  const meta = ANTENNA_PORTS[port];
  return (
    <div className="flex flex-col gap-1">
      <div className={KV.ROW}>
        <span className={KV.KEY}>
          {meta.name} <span className="text-xs">({meta.rx})</span>
        </span>
        <span className={cn(KV.VALUE, value === null ? "text-on-surface-variant" : qualityInkClass(quality))}>
          {value === null ? fmt(null) : `${value} dBm`}
          {value !== null ? <span className="sr-only">{t(`quality.${quality}`, { ns: "common" })}</span> : null}
        </span>
      </div>
      <MetricBar
        value={value === null ? null : signalToProgress(value, RSRP_THRESHOLDS)}
        warnAt={101}
        dangerAt={102}
        colorOverride={qualityMeterTone(quality)}
      />
      {deficit !== null && deficit > 0 ? (
        <span className="text-xs text-on-surface-variant">
          {t("live_metrics.antennas.below", { db: deficit })}
        </span>
      ) : null}
    </div>
  );
}

function TechBlock({ tech, ant }: { tech: "lte" | "nr"; ant: RfAntennas }) {
  const { t } = useTranslation("cellular");
  const health = techAntennaHealth(ant);
  return (
    <div className={ANTENNA.BLOCK}>
      <div className={ANTENNA.BLOCK_TITLE}>
        <Tag variant={tech}>{t(`live_metrics.rat.${tech}`)}</Tag>
        <span>{t("live_metrics.charts.rsrp")}</span>
      </div>
      {[0, 1, 2, 3].map((port) => (
        <PortRow key={port} port={port} raw={ant?.[port]} deficit={health.deficit_db[port] ?? null} />
      ))}
    </div>
  );
}

export function AntennasCard({ latest }: { latest: RfLiveSnapshot }) {
  const { t } = useTranslation("cellular");
  const lteAnt = latest.lte?.ant ?? null;
  const nrAnt = latest.nr?.ant ?? null;
  const reporting = lteAnt !== null || nrAnt !== null;
  const health = antennaHealth(lteAnt, nrAnt);
  const badge = VERDICT[health.verdict];

  return (
    <section className={cn(CARD, FULL)}>
      <header className={HEAD.ROOT}>
        <h2 className={HEAD.TITLE}>{t("live_metrics.antennas.title")}</h2>
        <p className={HEAD.DESC}>{t("live_metrics.antennas.description")}</p>
      </header>
      {!reporting ? (
        <PanelEmpty icon="settings_input_antenna" body={t("live_metrics.antennas.empty")} />
      ) : (
        <>
          <div className={ANTENNA.VERDICT_ROW}>
            <Badge variant={badge.variant} className="h-auto whitespace-normal py-1 text-start">
              <MaterialSymbol name={badge.glyph} size={12} />
              {t(`live_metrics.antennas.verdict_${health.verdict}`)}
            </Badge>
          </div>
          <div className={ANTENNA.BLOCKS}>
            {latest.lte ? <TechBlock tech="lte" ant={lteAnt} /> : null}
            {latest.nr ? <TechBlock tech="nr" ant={nrAnt} /> : null}
          </div>
        </>
      )}
    </section>
  );
}
