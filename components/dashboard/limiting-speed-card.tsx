"use client";

import React, { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { HintIcon } from "@/components/ui/hint-icon";
import {
  MaterialSymbol,
  type MaterialSymbolName,
} from "@/components/ui/material-symbol";
import { MetricBar } from "@/components/ui/metric-bar";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { formatBitRate } from "@/lib/bit-rate";
import {
  ceilingInputFromStatus,
  computeCeiling,
  limitingFactors,
  type Factor,
  type FactorKey,
} from "@/lib/throughput-ceiling";
import { ANTENNA_PORTS, type ModemStatus } from "@/types/modem-status";
import { cn } from "@/lib/utils";

import {
  ABSENT,
  CARD_DESC,
  CARD_SHELL,
  CARD_TITLE,
  DIRECTION,
  FIGURE,
  ROW,
} from "./shapes";
import { LIMITING } from "./shapes-v4";

// =============================================================================
// What's limiting speed
// =============================================================================
// An ESTIMATE of the physical-layer ceiling of the carriers in use, set beside
// the live download, and an ordered list of what holds the link below it. The
// maths and the tables are in lib/throughput-ceiling.ts; this file only lays it
// out.
//
// Every reason appears only when the data supports it (no busy-cell line unless
// a download is saturating the link, no layer line without a rank). When the
// detailed radio readings are off on this unit, the card says so and labels the
// figure a rough estimate instead of presenting a guess as a reading.
//
// THREE STATES: loading (skeleton), empty (no carrier list yet), and "waiting for
// the modem" when the last poll could not reach it.
// =============================================================================

interface Props {
  status: ModemStatus | null;
  isLoading: boolean;
  modemReachable: boolean;
}

const FACTOR_GLYPH: Record<FactorKey, MaterialSymbolName> = {
  layers: "layers",
  layers_antenna: "layers",
  antenna: "settings_input_antenna",
  busy: "cell_tower",
  modulation: "signal_cellular_alt",
  single_carrier: "alt_route",
  lte_only: "alt_route",
};

/** MIMO and antenna findings carry the spatial role; the rest stay neutral. */
const SPATIAL: ReadonlySet<FactorKey> = new Set(["layers", "layers_antenna", "antenna"]);

function rate(t: TFunction, bps: number | null): string {
  const f = formatBitRate(bps);
  if (!f) return ABSENT;
  return `${f.value} ${t(f.unit === "mbit" ? "traffic.unit_mbit" : "traffic.unit_kbit")}`;
}

/** Band label as the rest of the app writes it: "B1" for LTE, "n41" for NR. */
function bandLabel(rat: "lte" | "nr", band: string): string {
  const num = band.replace(/^[A-Za-z]+/, "");
  return rat === "nr" ? `n${num}` : `B${num}`;
}

/**
 * Per-carrier breakdown: band and width, this device's resource blocks on that
 * carrier where the modem reports them (both legs in NSA), the carrier's own
 * estimate, then the combined figure the ceiling above is made of.
 */
function CarrierBreakdown({
  ceiling,
  t,
}: {
  ceiling: NonNullable<ReturnType<typeof computeCeiling>>;
  t: TFunction;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="inline-flex items-center gap-1 text-[13px] font-semibold text-on-surface-variant">
        {t("limiting.carriers_title")}
        <HintIcon label={t("limiting.carriers_title")}>{t("limiting.carriers_hint")}</HintIcon>
      </h3>
      <ul className="flex flex-col gap-1">
        {ceiling.carriers.map((c, i) => (
          <li
            key={`${c.rat}-${c.band}-${i}`}
            className="flex min-h-7 items-center justify-between gap-3 text-[13px]/5"
          >
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Tag variant={c.rat}>{bandLabel(c.rat, c.band)}</Tag>
              <span className="tabular-nums text-on-surface-variant">
                {t("limiting.carrier_width", { mhz: c.bandwidthMhz })}
              </span>
              <span className="tabular-nums text-on-surface-variant">
                {c.prbUsed !== null && c.share !== null
                  ? t("limiting.carrier_rb_used", {
                      used: Math.round(c.prbUsed),
                      total: c.nRb,
                      pct: Math.round(c.share * 100),
                    })
                  : t("limiting.carrier_rb_total", { total: c.nRb })}
              </span>
            </span>
            <span className="shrink-0 tabular-nums font-semibold text-on-surface">
              ~{rate(t, c.expectedBps)}
            </span>
          </li>
        ))}
        {ceiling.carriers.length > 1 ? (
          <li className="flex min-h-7 items-center justify-between gap-3 border-t border-border pt-1 text-[13px]/5">
            <span className="font-semibold text-on-surface-variant">{t("limiting.combined")}</span>
            <span className="shrink-0 tabular-nums font-semibold text-on-surface">
              ~{rate(t, ceiling.expectedBps)}
            </span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}

function listPorts(indexes: number[], locale: string): string {
  const names = indexes.map((i) => ANTENNA_PORTS[i]?.name ?? `ANT${i}`);
  try {
    return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names);
  } catch {
    return names.join(", ");
  }
}

function factorText(
  f: Factor,
  t: TFunction,
  locale: string,
): { title: string; detail: string | null } {
  const p = f.params;
  switch (f.key) {
    case "layers":
      return { title: t("limiting.factor.layers", { used: p.used, max: p.max }), detail: null };
    case "layers_antenna":
      return {
        title: t("limiting.factor.layers", { used: p.used, max: p.max }),
        detail: t("limiting.factor.antenna_detail", {
          ports: listPorts(f.ports ?? [], locale),
          db: p.db,
        }),
      };
    case "antenna":
      return {
        title: t("limiting.factor.antenna"),
        detail: t("limiting.factor.antenna_detail", {
          ports: listPorts(f.ports ?? [], locale),
          db: p.db,
        }),
      };
    case "busy":
      return { title: t("limiting.factor.busy", { pct: p.pct }), detail: null };
    case "modulation":
      return {
        title: t("limiting.factor.modulation", { modulation: p.modulation }),
        detail: p.has_sinr
          ? t("limiting.factor.modulation_detail", { sinr: p.sinr })
          : null,
      };
    case "single_carrier":
      return {
        title: t("limiting.factor.single_carrier", { bw: p.bw }),
        detail: t("limiting.factor.single_carrier_detail"),
      };
    case "lte_only":
      return {
        title: t("limiting.factor.lte_only"),
        detail: t("limiting.factor.lte_only_detail"),
      };
  }
}

function LimitingSkeleton() {
  return (
    <div className={LIMITING.BODY}>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-9 w-44" />
        <Skeleton className={cn(ROW.HEIGHT, "w-full rounded-pill")} />
        <Skeleton className={cn(LIMITING.TRACK_H, "w-full rounded-pill")} />
      </div>
      <div className={LIMITING.LIST}>
        <Skeleton className="h-4 w-36" />
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className={LIMITING.ITEM}>
            <Skeleton className="size-8 flex-none rounded-pill" />
            <Skeleton className="h-10 flex-1 rounded-field" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function LimitingSpeedCard({ status, isLoading, modemReachable }: Props) {
  const { t, i18n } = useTranslation("dashboard");

  const model = useMemo(() => {
    const input = ceilingInputFromStatus(status);
    if (!input) return null;
    const ceiling = computeCeiling(input);
    if (!ceiling) return null;
    return { input, ceiling, factors: limitingFactors(input, ceiling) };
  }, [status]);

  const header = (
    <CardHeader className="px-0">
      <CardTitle className={CARD_TITLE}>{t("limiting.title")}</CardTitle>
      <CardDescription className={CARD_DESC}>{t("limiting.description")}</CardDescription>
    </CardHeader>
  );

  let body: React.ReactNode;
  if (isLoading) {
    body = <LimitingSkeleton />;
  } else if (!modemReachable && !model) {
    body = (
      <Empty className="py-6">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MaterialSymbol name="cloud_off" size={24} />
          </EmptyMedia>
          <EmptyTitle>{t("limiting.error_title")}</EmptyTitle>
          <EmptyDescription className="max-w-xs text-pretty">
            {t("limiting.error_description")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else if (!model) {
    body = (
      <Empty className="py-6">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MaterialSymbol name="speed" size={24} />
          </EmptyMedia>
          <EmptyTitle>{t("limiting.empty_title")}</EmptyTitle>
          <EmptyDescription className="max-w-xs text-pretty">
            {t("limiting.empty_description")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else {
    const { input, ceiling, factors } = model;
    const now = modemReachable ? input.downBps : null;
    const target = ceiling.expectedBps;
    const pct = now !== null && target > 0 ? Math.round((now / target) * 100) : null;
    const l1Off = !input.l1Enabled;

    body = (
      <div className={LIMITING.BODY}>
        <div className="flex min-w-0 flex-col gap-3">
          <div className={FIGURE.ROOT}>
            <span className={FIGURE.LABEL}>
              {t("limiting.ceiling")}
              <HintIcon label={t("limiting.ceiling")}>{t("limiting.ceiling_hint")}</HintIcon>
            </span>
            <span className="flex items-baseline gap-1 text-[2rem] leading-none font-semibold tracking-[-0.01em] tabular-nums text-on-surface">
              <span aria-hidden>~</span>
              {(() => {
                const f = formatBitRate(target);
                return f ? (
                  <>
                    {f.value}
                    <span className={FIGURE.UNIT}>
                      {t(f.unit === "mbit" ? "traffic.unit_mbit" : "traffic.unit_kbit")}
                    </span>
                  </>
                ) : (
                  ABSENT
                );
              })()}
            </span>
          </div>

          {l1Off || ceiling.basis !== "measured" ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="info">
                <MaterialSymbol name="info" size={12} filled />
                {t("limiting.readings_off")}
              </Badge>
              <HintIcon label={t("limiting.readings_off")}>{t("limiting.readings_off_hint")}</HintIcon>
            </div>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-3 text-[13px]/5 font-semibold">
              <span className="inline-flex items-center gap-1 text-on-surface-variant">
                <MaterialSymbol
                  name={DIRECTION.DOWN.ICON}
                  size={16}
                  filled
                  className={DIRECTION.DOWN.CLASS}
                />
                {t("limiting.now")}
              </span>
              <span className="tabular-nums text-on-surface">{rate(t, now)}</span>
            </div>
            <MetricBar
              value={pct === null ? null : Math.min(100, pct)}
              max={100}
              warnAt={Number.POSITIVE_INFINITY}
              dangerAt={Number.POSITIVE_INFINITY}
              track="surface-container-high"
            />
            <span className="text-xs text-on-surface-variant tabular-nums">
              {pct === null
                ? " "
                : t("limiting.of_ceiling", { pct })}
            </span>
          </div>

          {ceiling.shareApplied !== null ? (
            <span className="text-xs text-on-surface-variant tabular-nums">
              {t("limiting.whole_cell", { value: rate(t, ceiling.fullBps) })}
            </span>
          ) : !ceiling.saturated && !l1Off ? (
            <span className="text-xs text-on-surface-variant">{t("limiting.idle_note")}</span>
          ) : null}

          <CarrierBreakdown ceiling={ceiling} t={t} />
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <h3 className="inline-flex items-center gap-1 text-[13px] font-semibold text-on-surface-variant">
            {t("limiting.factors_title")}
            <HintIcon label={t("limiting.factors_title")}>{t("limiting.factors_hint")}</HintIcon>
          </h3>

          {factors.length === 0 ? (
            <div className={LIMITING.ITEM}>
              <span className={cn(LIMITING.DISC, "bg-success text-success-foreground")}>
                <MaterialSymbol name="check_circle" size={LIMITING.DISC_SIZE} filled />
              </span>
              <span className="pt-1 text-sm text-on-surface">{t("limiting.none")}</span>
            </div>
          ) : (
            <ol className={LIMITING.LIST}>
              {factors.map((f) => {
                const { title, detail } = factorText(f, t, i18n.language);
                return (
                  <li key={f.key} className={LIMITING.ITEM}>
                    <span
                      className={cn(
                        LIMITING.DISC,
                        SPATIAL.has(f.key)
                          ? "bg-spatial text-spatial-foreground"
                          : "bg-surface-container-high text-on-surface-variant",
                      )}
                    >
                      <MaterialSymbol
                        name={FACTOR_GLYPH[f.key]}
                        size={LIMITING.DISC_SIZE}
                        filled
                      />
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5 pt-0.5">
                      <span className="text-sm font-semibold text-on-surface text-pretty">
                        {title}
                      </span>
                      {detail ? (
                        <span className="text-[13px] text-on-surface-variant text-pretty tabular-nums">
                          {detail}
                        </span>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
    );
  }

  return (
    <Card className={cn(CARD_SHELL, "h-auto")}>
      {header}
      <CardContent className="px-0">{body}</CardContent>
    </Card>
  );
}

export default LimitingSpeedCard;
