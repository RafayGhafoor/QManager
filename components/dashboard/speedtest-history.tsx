"use client";

import * as React from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  ChartContainer,
  ChartTooltip,
  type ChartConfig,
} from "@/components/ui/chart";
import { ChartTooltipTime } from "@/components/ui/chart-tooltip-time";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import { SegmentedField } from "@/components/ui/segmented-field";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { useSpeedtestHistory } from "@/hooks/use-speedtest-history";
import { axisTicks, formatAxisTick, formatMoment } from "@/lib/chart-time";
import { resolveErrorMessage } from "@/lib/i18n/resolve-error";
import {
  LIST_PAGE,
  SCHEDULE_CHOICES,
  buildChart,
  choiceFromSchedule,
  intervalForChoice,
  snapChips,
  type ScheduleChoice,
} from "@/lib/speedtest-history";
import { cn } from "@/lib/utils";
import { formatSpeed, type SpeedtestHistoryRow } from "@/types/speedtest";

import { DIRECTION, SPEEDTEST_HISTORY as SH } from "./shapes";

// =============================================================================
// SpeedtestHistoryView - past tests, a DL/UL trend and the schedule
// =============================================================================
// The dialog's second view. Three parts, top to bottom:
//   1. The schedule: Off / 2h / 4h / 6h / 12h / 24h. A change commits at once
//      (an operational action, not a draft) and is confirmed by one toast.
//   2. A trend of download and upload over time, in the direction hues.
//   3. The list, newest first, each row carrying the signal it was measured in.
// Three states on the data surface: loading (skeletons from `shapes.ts`), empty,
// and error with a retry. The schedule control stays usable in all three: it
// needs no archive, and a failed read must not hide the way to turn it off.
// =============================================================================

interface SpeedtestHistoryViewProps {
  /** The view is showing: read the archive. */
  active: boolean;
  /** Changes when a run completes, so the new row appears without a reload. */
  refreshKey: unknown;
}

export function SpeedtestHistoryView({
  active,
  refreshKey,
}: SpeedtestHistoryViewProps) {
  const { t } = useTranslation("dashboard");
  const history = useSpeedtestHistory({ enabled: active, refreshKey });
  const { rows, schedule, isLoading, hasError } = history;

  const [pendingChoice, setPendingChoice] =
    React.useState<ScheduleChoice | null>(null);
  const [visible, setVisible] = React.useState(LIST_PAGE);
  const [confirmClear, setConfirmClear] = React.useState(false);

  const choice = pendingChoice ?? choiceFromSchedule(schedule);

  const onChoice = async (next: ScheduleChoice) => {
    if (pendingChoice !== null || next === choice) return;
    setPendingChoice(next);
    const hours = intervalForChoice(next, schedule);
    const result = await history.setSchedule(next !== "off", hours);
    setPendingChoice(null);
    if (result.ok) {
      toast.success(
        next === "off"
          ? t("speedtest.schedule_saved_off")
          : t("speedtest.schedule_saved_on", { hours }),
      );
    } else {
      toast.error(
        resolveErrorMessage(
          t,
          result.error,
          result.detail,
          t("speedtest.schedule_failed"),
        ),
      );
    }
  };

  const onClear = async () => {
    setConfirmClear(false);
    const result = await history.clearHistory();
    if (result.ok) {
      setVisible(LIST_PAGE);
      toast.success(t("speedtest.history_cleared"));
    } else {
      toast.error(
        resolveErrorMessage(
          t,
          result.error,
          result.detail,
          t("speedtest.history_clear_failed"),
        ),
      );
    }
  };

  const options = SCHEDULE_CHOICES.map((value) => ({
    value,
    label:
      value === "off"
        ? t("speedtest.schedule_off")
        : t("speedtest.schedule_hours_short", { hours: value }),
    numeric: value !== "off",
  }));

  const nextTs = schedule?.enabled ? schedule.next_ts : null;

  const newestFirst = React.useMemo(
    () => (rows ? [...rows].reverse() : []),
    [rows],
  );
  const chart = React.useMemo(() => (rows ? buildChart(rows) : null), [rows]);

  let body: React.ReactNode;
  if (rows === null && hasError) {
    body = (
      <Empty className="py-8">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MaterialSymbol name="cloud_off" size={24} />
          </EmptyMedia>
          <EmptyTitle>{t("speedtest.history_error_title")}</EmptyTitle>
          <EmptyDescription className="text-pretty">
            {t("speedtest.history_error_body")}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="tonal-neutral" onClick={() => void history.refresh()}>
            <MaterialSymbol name="refresh" size={18} />
            {t("speedtest.servers_retry_button")}
          </Button>
        </EmptyContent>
      </Empty>
    );
  } else if (rows === null) {
    body = <HistorySkeleton />;
  } else if (rows.length === 0) {
    body = (
      <Empty className="py-8">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MaterialSymbol name="history" size={24} />
          </EmptyMedia>
          <EmptyTitle>{t("speedtest.history_empty_title")}</EmptyTitle>
          <EmptyDescription className="text-pretty">
            {t("speedtest.history_empty_body")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  } else {
    body = (
      <div
        className={cn(
          "flex flex-col gap-4 transition-opacity duration-[var(--duration-quick)] ease-out",
          isLoading && "opacity-60",
        )}
        aria-busy={isLoading}
      >
        {chart ? <HistoryChart chart={chart} /> : null}

        <div className="flex flex-col gap-2">
          <ul className="bg-surface-container rounded-tile divide-border/60 flex flex-col divide-y overflow-hidden">
            {newestFirst.slice(0, visible).map((row, i) => (
              <HistoryRow key={`${row.ts}-${i}`} row={row} />
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {visible < newestFirst.length ? (
              <Button
                variant="tonal-neutral"
                size="sm"
                onClick={() => setVisible((v) => v + LIST_PAGE)}
              >
                {t("speedtest.history_show_more")}
              </Button>
            ) : (
              <span />
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirmClear(true)}
            >
              <MaterialSymbol name="delete_sweep" size={16} />
              {t("speedtest.history_clear")}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="@container/card flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="text-[13px] font-semibold">
            {t("speedtest.schedule_label")}
          </span>
          {schedule?.enabled ? (
            <span className="text-on-surface-variant text-xs tabular-nums">
              {nextTs
                ? t("speedtest.schedule_next", { time: formatMoment(nextTs) })
                : t("speedtest.schedule_next_soon")}
            </span>
          ) : null}
        </div>
        <SegmentedField
          value={choice}
          onValueChange={(v) => void onChoice(v)}
          options={options}
          ariaLabel={t("speedtest.schedule_aria")}
          disabled={pendingChoice !== null || schedule === null}
          breakpoint="sm"
          glyph={() => null}
        />
        <p className="text-on-surface-variant text-xs">
          {t("speedtest.schedule_hint")}
        </p>
      </div>

      {body}

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("speedtest.history_clear_title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("speedtest.history_clear_body")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("speedtest.history_clear_cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void onClear()}>
              {t("speedtest.history_clear_confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Chart
// -----------------------------------------------------------------------------

function HistoryChart({
  chart,
}: {
  chart: NonNullable<ReturnType<typeof buildChart>>;
}) {
  const { t } = useTranslation("dashboard");
  const ticks = axisTicks(chart.startMs, chart.endMs, 4);
  const unit = ` ${t("speedtest.unit_mbps")}`;

  // The tooltip reads one string per series; the chart's series names are the
  // translated direction labels.
  const named = {
    dl: { label: t("speedtest.result_download"), color: "var(--downlink)" },
    ul: { label: t("speedtest.result_upload"), color: "var(--uplink)" },
  } satisfies ChartConfig;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="text-[13px] font-semibold">
          {t("speedtest.chart_title")}
        </span>
        <span className="text-on-surface-variant flex items-center gap-3 text-[11px] font-semibold">
          <LegendDot ink="var(--downlink)" label={t("speedtest.result_download")} />
          <LegendDot ink="var(--uplink)" label={t("speedtest.result_upload")} />
        </span>
      </div>
      <ChartContainer
        config={named}
        className={cn("aspect-auto", SH.CHART_BOX)}
        role="img"
        aria-label={t("speedtest.chart_aria")}
      >
        <LineChart data={chart.points} margin={SH.MARGIN}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis
            dataKey="ms"
            type="number"
            scale="time"
            domain={[chart.startMs, chart.endMs]}
            ticks={ticks}
            tickFormatter={(v) => formatAxisTick(v, chart.longSpan)}
            tickLine={false}
            axisLine={false}
            minTickGap={28}
            height={24}
          />
          <YAxis
            width={SH.Y_AXIS_W}
            domain={[0, chart.yMax]}
            tickCount={4}
            tickLine={false}
            axisLine={false}
            allowDecimals={false}
          />
          <ChartTooltip
            cursor={{ stroke: "var(--on-surface-variant)", strokeWidth: 1, strokeOpacity: 0.6 }}
            isAnimationActive={false}
            content={<ChartTooltipTime unit={unit} />}
          />
          <Line
            dataKey="dl"
            name={t("speedtest.result_download")}
            type="monotone"
            stroke="var(--downlink)"
            strokeWidth={2}
            dot={{ r: 2.5, fill: "var(--downlink)", strokeWidth: 0 }}
            activeDot={{ r: 3.5, fill: "var(--downlink)", stroke: "var(--surface)", strokeWidth: 1.5 }}
            isAnimationActive={false}
          />
          <Line
            dataKey="ul"
            name={t("speedtest.result_upload")}
            type="monotone"
            stroke="var(--uplink)"
            strokeWidth={2}
            dot={{ r: 2.5, fill: "var(--uplink)", strokeWidth: 0 }}
            activeDot={{ r: 3.5, fill: "var(--uplink)", stroke: "var(--surface)", strokeWidth: 1.5 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ChartContainer>
    </div>
  );
}

function LegendDot({ ink, label }: { ink: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-pill"
        style={{ background: ink }}
      />
      {label}
    </span>
  );
}

// -----------------------------------------------------------------------------
// Row
// -----------------------------------------------------------------------------

function HistoryRow({ row }: { row: SpeedtestHistoryRow }) {
  const { t } = useTranslation("dashboard");
  const chips = snapChips(row);
  const scheduled = row.trigger === "scheduled";
  const mbps = (bps: number) => formatSpeed(bps / 8);

  return (
    <li className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex items-center gap-2">
        <span className="text-[13px] font-semibold tabular-nums">
          {row.ts > 0 ? formatMoment(row.ts) : t("speedtest.time_unknown")}
        </span>
        <Tag className="gap-1">
          <MaterialSymbol name={scheduled ? "schedule" : "play_arrow"} size={12} />
          {scheduled ? t("speedtest.trigger_scheduled") : t("speedtest.trigger_manual")}
        </Tag>
        {row.server ? (
          <span className="text-on-surface-variant ml-auto min-w-0 truncate text-xs">
            {row.server}
          </span>
        ) : null}
      </div>
      <dl className="grid grid-cols-3 gap-2">
        <Figure
          glyph={DIRECTION.DOWN.ICON}
          glyphClass={DIRECTION.DOWN.CLASS}
          label={t("speedtest.result_download")}
          value={mbps(row.dl_bps)}
          unit={t("speedtest.unit_mbps")}
        />
        <Figure
          glyph={DIRECTION.UP.ICON}
          glyphClass={DIRECTION.UP.CLASS}
          label={t("speedtest.result_upload")}
          value={mbps(row.ul_bps)}
          unit={t("speedtest.unit_mbps")}
        />
        <Figure
          glyph="network_ping"
          glyphClass="shrink-0 text-on-surface-variant"
          label={t("speedtest.result_ping")}
          value={String(Math.round(row.ping_ms))}
          unit={t("speedtest.unit_ms")}
        />
      </dl>
      {chips.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {chips.map((c) => (
            <Tag key={c.key} variant={c.tone} className="tabular-nums">
              {c.text}
            </Tag>
          ))}
        </div>
      ) : null}
    </li>
  );
}

function Figure({
  glyph,
  glyphClass,
  label,
  value,
  unit,
}: {
  glyph: "arrow_circle_down" | "arrow_circle_up" | "network_ping";
  glyphClass: string;
  label: string;
  value: string;
  unit: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <MaterialSymbol name={glyph} size={18} filled className={glyphClass} />
      <dt className="sr-only">{label}</dt>
      <dd className="flex items-baseline gap-1 truncate">
        <span className="text-sm font-semibold tabular-nums">{value}</span>
        <span className="text-on-surface-variant text-xs">{unit}</span>
      </dd>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Loading
// -----------------------------------------------------------------------------

function HistorySkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden>
      <Skeleton className={cn("rounded-tile", SH.CHART_BOX)} />
      <div className="flex flex-col gap-2">
        {Array.from({ length: SH.ROW_SKELETONS }, (_, i) => (
          <Skeleton key={i} className={cn("rounded-tile w-full", SH.ROW_H)} />
        ))}
      </div>
    </div>
  );
}
