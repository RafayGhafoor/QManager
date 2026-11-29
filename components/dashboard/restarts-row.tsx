"use client";

import React from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";

import { HintIcon } from "@/components/ui/hint-icon";
import { Skeleton } from "@/components/ui/skeleton";
import { useRestarts } from "@/hooks/use-restarts";
import { staggerRowItem } from "@/lib/motion";
import { cn } from "@/lib/utils";
import type { RestartCause } from "@/types/restarts";

import { ABSENT, ROW } from "./shapes";

// =============================================================================
// Last restart — a row in Device Information
// =============================================================================
// "Last restart   Power loss · 3 h ago · 4 in 7 days", a link to the Cell History
// page where the restarts are drawn on the charts. It sits beside the uptime
// tiles because it answers the same question from the other side: not how long
// has it been up, but why did it stop.
//
// "Ago" is the router's UPTIME, not its wall clock: the last restart is the boot
// that is still running, and a box with no battery-backed clock can read 1970
// until the network time arrives. When the clock is not trusted the 7-day count
// is the last few restarts instead, and the row says "recorded" rather than
// claiming a week.
//
// THREE STATES: loading is a pill skeleton; "none recorded" and an unreadable
// endpoint show an absent value (the latter keeps the row so the layout holds).
// =============================================================================

function ago(seconds: number, lang: string): string {
  const s = Math.max(0, seconds);
  let value: number;
  let unit: Intl.RelativeTimeFormatUnit;
  if (s < 90) {
    value = 0;
    unit = "second";
  } else if (s < 3600 * 1.5) {
    value = Math.round(s / 60);
    unit = "minute";
  } else if (s < 86400 * 1.5) {
    value = Math.round(s / 3600);
    unit = "hour";
  } else {
    value = Math.round(s / 86400);
    unit = "day";
  }
  try {
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto", style: "narrow" }).format(
      value === 0 ? 0 : -value,
      unit,
    );
  } catch {
    return `${value}`;
  }
}

export function RestartsRow() {
  const { t, i18n } = useTranslation("dashboard");
  const { data, isLoading, isError } = useRestarts();

  if (isLoading) return <Skeleton className={cn(ROW.HEIGHT, "w-full rounded-pill")} />;

  const last = data?.last ?? null;
  const total = data
    ? Object.values(data.counts7d).reduce((a, b) => a + b, 0)
    : 0;
  const cause = last ? t(`restarts.cause.${last.cause as RestartCause}`) : null;
  const when = last && data ? ago(data.uptimeS, i18n.language) : null;
  const count = data
    ? t(data.clockOk ? "restarts.count_7d" : "restarts.count_recent", { n: total })
    : null;

  const value =
    last && cause && when
      ? `${cause} · ${when}`
      : data && !isError
        ? t("restarts.none")
        : ABSENT;

  return (
    <motion.div variants={staggerRowItem}>
      <Link
        href="/cellular/history/"
        className={cn(
          ROW.ROOT,
          "transition-colors duration-(--duration-quick) ease-standard hover:bg-surface-container-high focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none",
        )}
        aria-label={`${t("restarts.label")}: ${value}${last && count ? `, ${count}` : ""}`}
      >
        <span className={cn(ROW.KEY, "flex min-w-0 items-center gap-1.5 text-on-surface-variant")}>
          <span className="truncate">{t("restarts.label")}</span>
          <HintIcon label={t("restarts.label")}>{t("restarts.hint")}</HintIcon>
        </span>
        <span className={cn(ROW.VALUE, "flex shrink-0 items-center gap-1.5 tabular-nums")}>
          <span className="text-on-surface">{value}</span>
          {last && count ? (
            <span className="text-on-surface-variant @max-sm/card:hidden">· {count}</span>
          ) : null}
        </span>
      </Link>
    </motion.div>
  );
}

export default RestartsRow;
