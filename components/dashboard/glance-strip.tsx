"use client";

import React from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";

import { Card } from "@/components/ui/card";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import { MetricBar } from "@/components/ui/metric-bar";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { qualityInkClass, qualityMeterTone } from "@/components/cellular/signal-quality-display";
import type { DashboardTrends } from "@/hooks/use-dashboard-trends";
import { formatBitRate } from "@/lib/bit-rate";
import { staggerItem } from "@/lib/motion";
import { GRADES, gradeQuality } from "@/lib/quality-grade";
import { cn } from "@/lib/utils";
import {
  signalToProgress,
  networkTypeLabel,
  type ModemStatus,
  type NetworkType,
  type SignalThresholds,
  RSRP_THRESHOLDS,
  SINR_THRESHOLDS,
} from "@/types/modem-status";

import { ABSENT, DIRECTION } from "./shapes";
import { GLANCE } from "./shapes-v4";
import { TrendArrow } from "./trend-arrow";

// =============================================================================
// Glance — the four numbers a phone leads with
// =============================================================================
// Network and carrier, live download and upload, RSRP and SINR, latency. It is
// the top of the page on a narrow container and does not exist on a wide one
// (`@4xl/main:hidden` on the card), where the hero, the carrier cards and the
// traffic tile already carry the same figures at their own size. Everything is
// read from the status poll the page already makes: no fetch of its own.
//
// Quality figures follow the ramp rule: ink AND a bar beside it, plus a quality
// word for screen readers. A reading the poll could not take is a dash and an
// empty track, never a zero.
// =============================================================================

function techLabel(type: NetworkType, caActive: boolean): string | null {
  if (type === "") return null;
  if (type === "LTE" && caActive) return "LTE+";
  return networkTypeLabel(type);
}

interface QualityFigureProps {
  label: string;
  value: number | null;
  unit: string;
  quality: ReturnType<typeof gradeQuality>;
  percent: number | null;
  trend: DashboardTrends["latency"];
  trendUnit: string;
}

/** One graded figure: ink, a bar under it, the trend beside it. */
function QualityFigure({
  label,
  value,
  unit,
  quality,
  percent,
  trend,
  trendUnit,
}: QualityFigureProps) {
  const { t } = useTranslation("dashboard");
  const tone = qualityMeterTone(quality);
  return (
    <div className={GLANCE.CELL}>
      <span className={GLANCE.LABEL}>
        <span className="truncate">{label}</span>
        <TrendArrow trend={trend} unit={trendUnit} />
      </span>
      <span className={cn(GLANCE.VALUE, qualityInkClass(quality))}>
        {value === null ? (
          ABSENT
        ) : (
          <>
            <span>{Math.round(value)}</span>
            <span className="text-xs font-semibold tracking-normal text-on-surface-variant">
              {unit}
            </span>
            <span className="sr-only"> {t(`signal_card.quality_${quality}`)}</span>
          </>
        )}
      </span>
      <MetricBar
        value={tone === null ? null : percent}
        max={100}
        warnAt={101}
        dangerAt={101}
        colorOverride={tone}
        track="surface-container-high"
      />
    </div>
  );
}

function barPercent(value: number | null, thresholds: SignalThresholds): number | null {
  return value === null ? null : signalToProgress(value, thresholds);
}

/** Fuller is better, like the signal bars beside it: the bar empties as latency nears 1.25x the "fair" line. */
function latencyPercent(ms: number | null): number | null {
  if (ms === null) return null;
  return Math.max(2, Math.min(100, 100 - (ms / (GRADES.lat.fair * 1.25)) * 100));
}

export function GlanceSkeleton() {
  return (
    <Card className={GLANCE.CARD} aria-hidden>
      <div className={GLANCE.GRID}>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={GLANCE.CELL}>
            <Skeleton className="h-3 w-14" />
            <Skeleton className={cn(GLANCE.VALUE_H, "w-20")} />
            <Skeleton className="h-2 w-full rounded-pill" />
          </div>
        ))}
      </div>
    </Card>
  );
}

export interface GlanceStripProps {
  data: ModemStatus | null;
  isLoading: boolean;
  /** The last poll did not reach the modem: figures it carries are photographs. */
  isStale: boolean;
  modemReachable: boolean;
  trends: DashboardTrends;
}

export function GlanceStrip({
  data,
  isLoading,
  isStale,
  modemReachable,
  trends,
}: GlanceStripProps) {
  const { t } = useTranslation("dashboard");

  if (isLoading) {
    return (
      <motion.div variants={staggerItem} className="col-span-full @4xl/main:hidden">
        <GlanceSkeleton />
      </motion.div>
    );
  }

  const network = data?.network ?? null;
  const type: NetworkType = network?.type ?? "";
  const tech = modemReachable ? techLabel(type, network?.ca_active ?? false) : null;
  const carrier = modemReachable ? network?.carrier || null : null;

  // The leg a phone should read: NR where it is the one carrying the session.
  const nr = data?.nr ?? null;
  const lte = data?.lte ?? null;
  const useNr = type === "5G-SA" || (type === "5G-NSA" && nr?.rsrp != null);
  const leg = useNr ? nr : lte;
  const legTrends = useNr ? trends.nr : trends.lte;
  const rsrp = modemReachable ? (leg?.rsrp ?? null) : null;
  const sinr = modemReachable ? (leg?.sinr ?? null) : null;

  // The rate is measured on the router, so only a late or failed poll hides it.
  const traffic = data?.traffic ?? null;
  const rx = !isStale ? formatBitRate(traffic?.rx_bps) : null;
  const tx = !isStale ? formatBitRate(traffic?.tx_bps) : null;
  const unitOf = (u: "mbit" | "kbit") => t(u === "mbit" ? "traffic.unit_mbit" : "traffic.unit_kbit");

  const latency = data?.connectivity?.latency_ms ?? null;
  const latencyQuality = gradeQuality(latency, GRADES.lat);
  const msUnit = t("connection_quality.unit_ms");

  return (
    <motion.div variants={staggerItem} className="col-span-full @4xl/main:hidden">
      <Card
        className={GLANCE.CARD}
        role="group"
        aria-label={t("glance.aria")}
        data-card-glance=""
      >
        <div className={GLANCE.GRID}>
          {/* Network and carrier */}
          <div className={GLANCE.CELL}>
            <span className={GLANCE.LABEL}>{t("glance.network")}</span>
            <span className={cn(GLANCE.VALUE, "text-on-surface")}>{tech ?? ABSENT}</span>
            <span className={GLANCE.SUB}>{carrier ?? ABSENT}</span>
          </div>

          {/* Live download and upload */}
          <div className={GLANCE.CELL}>
            <span className={GLANCE.LABEL}>{t("glance.speed")}</span>
            {[
              { d: DIRECTION.DOWN, rate: rx, key: "down" },
              { d: DIRECTION.UP, rate: tx, key: "up" },
            ].map(({ d, rate, key }) => (
              <span key={key} className="flex min-w-0 items-baseline gap-1 whitespace-nowrap tabular-nums">
                <MaterialSymbol
                  name={d.ICON}
                  size={16}
                  filled
                  className={cn(d.CLASS, "self-center")}
                />
                <span className="text-lg leading-6 font-semibold tracking-[-0.01em] text-on-surface">
                  {rate ? rate.value : ABSENT}
                </span>
                {rate ? (
                  <span className="text-xs font-semibold text-on-surface-variant">
                    {unitOf(rate.unit)}
                  </span>
                ) : null}
              </span>
            ))}
          </div>

          {/* RSRP and SINR of the leg that carries the session */}
          <div className={GLANCE.CELL}>
            <span className={GLANCE.LABEL}>
              <Tag variant={useNr ? "nr" : "lte"} className="px-1.5 py-0 text-[10px]">
                {useNr ? "5G" : "4G"}
              </Tag>
              <span className="truncate">{t("glance.signal")}</span>
            </span>
            <div className="flex flex-col gap-2">
              <QualityFigure
                label="RSRP"
                value={rsrp}
                unit="dBm"
                quality={gradeQuality(rsrp, GRADES.rsrp)}
                percent={barPercent(rsrp, RSRP_THRESHOLDS)}
                trend={legTrends.rsrp}
                trendUnit="dB"
              />
              <QualityFigure
                label="SINR"
                value={sinr}
                unit="dB"
                quality={gradeQuality(sinr, GRADES.sinr)}
                percent={barPercent(sinr, SINR_THRESHOLDS)}
                trend={legTrends.sinr}
                trendUnit="dB"
              />
            </div>
          </div>

          {/* Latency */}
          <QualityFigure
            label={t("glance.latency")}
            value={latency}
            unit={msUnit}
            quality={latencyQuality}
            percent={latencyPercent(latency)}
            trend={trends.latency}
            trendUnit={msUnit}
          />
        </div>
      </Card>
    </motion.div>
  );
}
