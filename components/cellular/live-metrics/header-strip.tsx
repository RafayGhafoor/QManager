"use client";

import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import type { MaterialSymbolName } from "@/components/ui/material-symbol-names";
import { Tag } from "@/components/ui/tag";
import type { RfLiveSnapshot } from "@/types/rf-live";
import { cn } from "@/lib/utils";

import { peak, lastValue, type RfPoint } from "./buffer";
import { PlainReadout } from "./readout";
import { HERO, HEAD, IDENTITY, fmt, mbps } from "./shapes";

// =============================================================================
// HeaderStrip - what the radio is camped on, and the rate right now
// =============================================================================
// Identity (band, PCI, channel number, width) is metadata, so it is Tags and
// plain label/value pairs; the connection state is a filled status chip with a
// glyph; EN-DC is a fact, not a verdict, so it is an `info` chip shown only while
// it applies. The rate is the one place direction hues appear, each with its arrow.
// =============================================================================

const STATE: Record<string, { variant: "success" | "warning" | "muted"; glyph: MaterialSymbolName }> = {
  CONNECT: { variant: "success", glyph: "link" },
  NOCONN: { variant: "muted", glyph: "hourglass_empty" },
  SEARCH: { variant: "warning", glyph: "search" },
  LIMSRV: { variant: "warning", glyph: "signal_cellular_off" },
};

function Pair({ label, value }: { label: string; value: string }) {
  return (
    <div className={IDENTITY.ROW}>
      <span className={IDENTITY.LABEL}>{label}</span>
      <span className={value === fmt(null) ? IDENTITY.ABSENT : IDENTITY.VALUE}>{value}</span>
    </div>
  );
}

export function HeaderStrip({
  latest,
  points,
}: {
  latest: RfLiveSnapshot;
  points: RfPoint[];
}) {
  const { t } = useTranslation("cellular");
  const lte = latest.lte ?? null;
  const nr = latest.nr ?? null;
  const state = latest.state ? STATE[latest.state] : undefined;
  const bw = (mhz: number | null | undefined) => (mhz === null || mhz === undefined ? fmt(null) : `${mhz} MHz`);

  const dlNow = lastValue(points, "dl_bps");
  const ulNow = lastValue(points, "ul_bps");

  return (
    <section className={cn(HERO, "@container/card")}>
      <header className={HEAD.ROOT}>
        <h2 className={HEAD.TITLE}>{t("live_metrics.header.title")}</h2>
        <p className={HEAD.DESC}>{t("live_metrics.header.description")}</p>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        {latest.rat === "SA" || latest.rat === "NSA" ? <Tag variant="nr">{t("live_metrics.rat.nr")}</Tag> : null}
        {lte ? <Tag variant="lte">{t("live_metrics.rat.lte")}</Tag> : null}
        {state && latest.state ? (
          <Badge variant={state.variant}>
            <MaterialSymbol name={state.glyph} size={12} />
            {t(`live_metrics.state.${latest.state}`)}
          </Badge>
        ) : null}
        {latest.rat === "NSA" ? (
          <Badge variant="info">
            <MaterialSymbol name="hub" size={12} />
            {t("live_metrics.header.endc")}
          </Badge>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-6 @3xl/card:grid-cols-2">
        {lte ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-on-surface-variant">
              <Tag variant="lte">{lte.band === null ? fmt(null) : `B${lte.band}`}</Tag>
              {t("live_metrics.header.lte_anchor")}
            </div>
            <div className="grid grid-cols-3 gap-x-6 gap-y-3">
              <Pair label={t("live_metrics.header.pci")} value={fmt(lte.pci)} />
              <Pair label={t("live_metrics.header.earfcn")} value={fmt(lte.earfcn)} />
              <Pair label={t("live_metrics.header.bandwidth")} value={bw(lte.bw_mhz)} />
            </div>
          </div>
        ) : null}
        {nr ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-on-surface-variant">
              <Tag variant="nr">{nr.band === null ? fmt(null) : `N${nr.band}`}</Tag>
              {t("live_metrics.header.nr_cell")}
            </div>
            <div className="grid grid-cols-3 gap-x-6 gap-y-3">
              <Pair label={t("live_metrics.header.pci")} value={fmt(nr.pci)} />
              <Pair label={t("live_metrics.header.arfcn")} value={fmt(nr.arfcn)} />
              <Pair label={t("live_metrics.header.bandwidth")} value={bw(nr.bw_mhz)} />
            </div>
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-x-6 gap-y-3 @3xl/card:grid-cols-4">
        <PlainReadout
          label={t("live_metrics.header.dl_now")}
          value={mbps(dlNow)}
          unit="Mbit/s"
          tone="text-downlink-on-surface"
          glyph="arrow_downward"
        />
        <PlainReadout
          label={t("live_metrics.header.dl_peak")}
          value={mbps(peak(points, "dl_bps"))}
          unit="Mbit/s"
          tone="text-downlink-on-surface"
          glyph="arrow_downward"
        />
        <PlainReadout
          label={t("live_metrics.header.ul_now")}
          value={mbps(ulNow)}
          unit="Mbit/s"
          tone="text-uplink-on-surface"
          glyph="arrow_upward"
        />
        <PlainReadout
          label={t("live_metrics.header.ul_peak")}
          value={mbps(peak(points, "ul_bps"))}
          unit="Mbit/s"
          tone="text-uplink-on-surface"
          glyph="arrow_upward"
        />
      </div>
    </section>
  );
}
