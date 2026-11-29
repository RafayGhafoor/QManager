"use client";

import * as React from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { TFunction } from "i18next";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import { MetricBar } from "@/components/ui/metric-bar";
import { SaveButton, useSaveFlash } from "@/components/ui/save-button";
import { SegmentedField } from "@/components/ui/segmented-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { UseDataUsedReturn } from "@/hooks/use-data-used";
import {
  axisUnit,
  currentPeriod,
  formatBytesShort,
  formatGb,
  lastDays,
  monthlyTotals,
  nextPeriodStart,
  quotaProgress,
} from "@/lib/data-usage";
import { cn } from "@/lib/utils";

import { ABSENT, DIRECTION, FIGURE } from "./shapes";
import { USAGE_DIALOG as DLG } from "./shapes-v4";

// =============================================================================
// Data usage — full view
// =============================================================================
// Opened from the Data Used row's expand control (the Connection Quality pattern).
// Daily bars for the last 30 days, monthly bars by billing month (the quota's
// reset day), download and upload stacked in the direction inks, and the monthly
// quota: its progress and its editor.
//
// Dates are the ROUTER's local dates, rendered as civil days (UTC noon through
// Intl) so the browser's own zone cannot shift a bar to the neighbouring day.
//
// The bar for a billing month that the series only partly covers (counting
// starts at install) is named in the tooltip rather than drawn differently.
//
// THREE STATES: loading is a skeleton of the chart box; empty is "no totals yet"
// (the sampler buckets days only once the clock can be trusted); a quota save
// failure is a toast that quotes the device's reason.
// =============================================================================

type View = "daily" | "monthly";

const INK_DOWN = "var(--downlink-on-surface)";
const INK_UP = "var(--uplink-on-surface)";

const chartConfig = {
  rx: { label: "Download", color: INK_DOWN },
  tx: { label: "Upload", color: INK_UP },
} satisfies ChartConfig;

const RESET_DAYS = Array.from({ length: 28 }, (_, i) => i + 1);

/** A router-local `YYYY-MM-DD` as text in the user's language, zone-proof. */
function civil(date: string, opts: Intl.DateTimeFormatOptions, lang: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return ABSENT;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
  try {
    return new Intl.DateTimeFormat(lang, { ...opts, timeZone: "UTC" }).format(d);
  } catch {
    return date;
  }
}

interface BarRow {
  key: string;
  /** Axis label. */
  short: string;
  /** Tooltip heading. */
  long: string;
  rx: number;
  tx: number;
  partial: boolean;
}

interface TipProps {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: BarRow }>;
  t: TFunction;
}

function UsageTip({ active, payload, t }: TipProps) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;
  return (
    <div className="min-w-[10rem] rounded-tile border border-border bg-popover px-3 py-2 text-popover-foreground shadow-md">
      <div className="mb-1 text-xs font-semibold tabular-nums">{row.long}</div>
      <ul className="flex flex-col gap-0.5">
        {(
          [
            ["rx", t("data_used.download"), INK_DOWN, row.rx],
            ["tx", t("data_used.upload"), INK_UP, row.tx],
          ] as const
        ).map(([k, label, ink, v]) => (
          <li key={k} className="flex items-center gap-2 text-xs">
            <span
              aria-hidden
              className="inline-block size-2 shrink-0 rounded-[2px]"
              style={{ background: ink }}
            />
            <span className="min-w-0 truncate text-on-surface-variant">{label}</span>
            <span className="ms-auto font-semibold tabular-nums">{formatBytesShort(v)}</span>
          </li>
        ))}
        <li className="mt-0.5 flex items-center gap-2 border-t border-border pt-1 text-xs">
          <span className="text-on-surface-variant">{t("data_used.total")}</span>
          <span className="ms-auto font-semibold tabular-nums">
            {formatBytesShort(row.rx + row.tx)}
          </span>
        </li>
      </ul>
      {row.partial ? (
        <div className="mt-1 text-[11px] text-on-surface-variant">
          {t("data_used.partial_note")}
        </div>
      ) : null}
    </div>
  );
}

function Figure({
  label,
  value,
  direction,
}: {
  label: string;
  value: string | null;
  direction?: "down" | "up";
}) {
  const d = direction === "down" ? DIRECTION.DOWN : direction === "up" ? DIRECTION.UP : null;
  return (
    <div className={FIGURE.ROOT}>
      <span className={FIGURE.LABEL}>
        {d ? <MaterialSymbol name={d.ICON} size={14} filled className={d.CLASS} /> : null}
        {label}
      </span>
      <span className={FIGURE.VALUE}>{value ?? ABSENT}</span>
    </div>
  );
}

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  usage: Pick<
    UseDataUsedReturn,
    "daily" | "quota" | "isLoading" | "error" | "isSaving" | "setQuota" | "refresh"
  >;
}

export default function DataUsedDialog({ open, onOpenChange, usage }: DialogProps) {
  const { t, i18n } = useTranslation("dashboard");
  const { daily, quota, isLoading, error, refresh } = usage;
  const [view, setView] = React.useState<View>("daily");
  const lang = i18n.language;
  const resetDay = quota?.reset_day ?? 1;

  const rows = React.useMemo<BarRow[]>(() => {
    if (view === "daily") {
      return lastDays(daily, DLG.DAYS).map((d) => ({
        key: d.date,
        short: civil(d.date, { day: "numeric" }, lang),
        long: civil(d.date, { weekday: "short", month: "short", day: "numeric" }, lang),
        rx: d.rx,
        tx: d.tx,
        partial: false,
      }));
    }
    return monthlyTotals(daily, resetDay)
      .slice(-DLG.MONTHS)
      .map((p) => ({
        key: p.start,
        short: civil(p.start, { month: "short" }, lang),
        long: `${civil(p.start, { month: "short", day: "numeric" }, lang)} – ${civil(p.end, { month: "short", day: "numeric" }, lang)}`,
        rx: p.rx,
        tx: p.tx,
        partial: p.partial,
      }));
  }, [daily, view, resetDay, lang]);

  const unit = axisUnit(rows.reduce((m, r) => Math.max(m, r.rx + r.tx), 0));
  const sums = rows.reduce(
    (a, r) => ({ rx: a.rx + r.rx, tx: a.tx + r.tx }),
    { rx: 0, tx: 0 },
  );
  const busiest = rows.reduce<BarRow | null>(
    (best, r) => (r.rx + r.tx > (best ? best.rx + best.tx : 0) ? r : best),
    null,
  );

  // A failed read with nothing already on screen is an error, not "no totals".
  const failed = !isLoading && error && daily.length === 0;
  const empty = !isLoading && !failed && daily.length === 0;

  const chartBody = isLoading ? (
    <Skeleton className={cn(DLG.BOX_CHART, "rounded-tile")} />
  ) : failed ? (
    <Empty className="h-[220px]">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MaterialSymbol name="cloud_off" size={24} />
        </EmptyMedia>
        <EmptyTitle>{t("data_used.error_title")}</EmptyTitle>
        <EmptyDescription className="max-w-xs text-pretty">
          {t("data_used.error_description")}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="secondary" onClick={() => void refresh()}>
          {t("data_used.retry")}
        </Button>
      </EmptyContent>
    </Empty>
  ) : empty ? (
    <Empty className="h-[220px]">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MaterialSymbol name="stacked_line_chart" size={24} />
        </EmptyMedia>
        <EmptyTitle>{t("data_used.empty_title")}</EmptyTitle>
        <EmptyDescription className="max-w-xs text-pretty">
          {t("data_used.empty_description")}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  ) : (
    <ChartContainer
      config={chartConfig}
      className={cn("aspect-auto", DLG.BOX_CHART)}
      role="img"
      aria-label={t(view === "daily" ? "data_used.chart_daily_aria" : "data_used.chart_monthly_aria")}
    >
      <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="18%">
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis
          dataKey="short"
          tickLine={false}
          axisLine={false}
          interval={view === "daily" ? 4 : 0}
          tick={{ fontSize: 11 }}
        />
        <YAxis
          width={44}
          tickLine={false}
          axisLine={false}
          tick={{ fontSize: 11 }}
          tickFormatter={(v: number) => `${+(v / unit.divisor).toFixed(1)}`}
          label={{
            value: unit.label,
            position: "insideTopLeft",
            offset: -4,
            fontSize: 10,
          }}
        />
        <ChartTooltip
          cursor={{ fill: "var(--surface-container)" }}
          content={<UsageTip t={t} />}
        />
        <Bar dataKey="rx" stackId="u" fill={INK_DOWN} isAnimationActive={false} />
        <Bar
          dataKey="tx"
          stackId="u"
          fill={INK_UP}
          radius={[3, 3, 0, 0]}
          isAnimationActive={false}
        />
      </BarChart>
    </ChartContainer>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className={cn(
          DLG.CONTENT,
          "data-[state=open]:duration-[var(--duration-emphasized)]",
          "data-[state=open]:ease-emphasized",
        )}
      >
        <DialogHeader className="flex-row items-start gap-3 space-y-0 text-left">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <DialogTitle className="text-base font-semibold">
              {t("data_used.title")}
            </DialogTitle>
            <DialogDescription className="text-sm text-on-surface-variant text-pretty">
              {t("data_used.description")}
            </DialogDescription>
          </div>
          <DialogClose asChild>
            <button
              type="button"
              aria-label={t("data_used.close_aria")}
              className="text-on-surface-variant hover:bg-surface-container grid size-8 flex-none place-items-center rounded-pill transition-colors duration-[var(--duration-quick)] ease-out outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              <MaterialSymbol name="close" size={20} />
            </button>
          </DialogClose>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <SegmentedField
            value={view}
            onValueChange={setView}
            options={[
              { value: "daily", label: t("data_used.view_daily") },
              { value: "monthly", label: t("data_used.view_monthly") },
            ]}
            ariaLabel={t("data_used.view_aria")}
            breakpoint="never"
            glyph={() => null}
          />
          <span className="inline-flex items-center gap-3 text-[11px] font-semibold text-on-surface-variant">
            <span className="inline-flex items-center gap-1.5">
              <MaterialSymbol name={DIRECTION.DOWN.ICON} size={14} filled className={DIRECTION.DOWN.CLASS} />
              {t("data_used.download")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <MaterialSymbol name={DIRECTION.UP.ICON} size={14} filled className={DIRECTION.UP.CLASS} />
              {t("data_used.upload")}
            </span>
          </span>
        </div>

        {chartBody}

        {!isLoading && !empty && !failed ? (
          <div className={DLG.FOOTER}>
            <Figure label={t("data_used.download")} direction="down" value={formatBytesShort(sums.rx)} />
            <Figure label={t("data_used.upload")} direction="up" value={formatBytesShort(sums.tx)} />
            <Figure
              label={t(view === "daily" ? "data_used.busiest_day" : "data_used.busiest_month")}
              value={busiest ? `${formatBytesShort(busiest.rx + busiest.tx)}` : null}
            />
          </div>
        ) : null}

        {failed ? null : <QuotaSection usage={usage} />}
      </DialogContent>
    </Dialog>
  );
}

// ─── Quota ──────────────────────────────────────────────────────────────────

function QuotaSection({ usage }: { usage: DialogProps["usage"] }) {
  const { t, i18n } = useTranslation("dashboard");
  const { daily, quota, isLoading, isSaving, setQuota } = usage;
  const { saved, markSaved } = useSaveFlash();

  const storedGb = quota?.monthly_gb ?? null;
  const storedReset = quota?.reset_day ?? 1;
  const [gbText, setGbText] = React.useState(storedGb === null ? "" : String(storedGb));
  const [reset, setReset] = React.useState(String(storedReset));

  // Follow the stored value when it changes under us (a save landing, or the
  // first read), but never while the user is typing: only on a real change.
  const storedKey = `${storedGb ?? ""}|${storedReset}`;
  const [seenKey, setSeenKey] = React.useState(storedKey);
  if (seenKey !== storedKey) {
    setSeenKey(storedKey);
    setGbText(storedGb === null ? "" : String(storedGb));
    setReset(String(storedReset));
  }

  const parsed = gbText.trim() === "" ? null : Number(gbText);
  const valid = parsed !== null && Number.isFinite(parsed) && parsed > 0 && parsed <= 100000;
  const dirty = valid && (parsed !== storedGb || Number(reset) !== storedReset);
  const blocked =
    gbText.trim() !== "" && !valid
      ? t("data_used.blocked_invalid")
      : !dirty
        ? t("data_used.blocked_unchanged")
        : null;

  const period = storedGb !== null ? currentPeriod(daily, storedReset) : null;
  const progress = period ? quotaProgress(period.total, storedGb) : null;
  const next = period ? nextPeriodStart(period.start, storedReset) : null;

  const handleSave = async () => {
    if (!valid) return;
    const result = await setQuota({ monthly_gb: parsed, reset_day: Number(reset) });
    if (result.ok) {
      markSaved();
      toast.success(t("data_used.toast_saved"));
    } else {
      toast.error(result.error ?? t("data_used.toast_failed"));
    }
  };

  const handleClear = async () => {
    const result = await setQuota({ monthly_gb: null });
    if (result.ok) {
      toast.success(t("data_used.toast_cleared"));
    } else {
      toast.error(result.error ?? t("data_used.toast_clear_failed"));
    }
  };

  if (isLoading) return <Skeleton className="h-40 w-full rounded-tile" />;

  const save = (
    <SaveButton
      isSaving={isSaving}
      saved={saved}
      label={t("data_used.save")}
      blockedReason={blocked}
      onClick={() => void handleSave()}
    />
  );

  return (
    <section className={DLG.QUOTA} aria-labelledby="usage-quota-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="usage-quota-title" className="text-[13px] font-semibold text-on-surface">
          {t("data_used.quota_title")}
        </h3>
        {progress && period ? (
          progress.tone === "destructive" ? (
            <Badge variant="destructive">
              <MaterialSymbol name="error" size={12} filled />
              {t("data_used.quota_full")}
            </Badge>
          ) : progress.tone === "warning" ? (
            <Badge variant="warning">
              <MaterialSymbol name="warning" size={12} filled />
              {t("data_used.quota_warn")}
            </Badge>
          ) : null
        ) : (
          <span className="text-xs text-on-surface-variant">{t("data_used.quota_none")}</span>
        )}
      </div>

      {progress && period && storedGb !== null ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2 text-[13px] font-semibold tabular-nums">
            <span className="text-on-surface">
              {t("data_used.of_quota", { used: formatGb(period.total), quota: storedGb })}
            </span>
            <span className="text-on-surface-variant">
              {t("data_used.pct_used", { pct: Math.round(progress.pct) })}
            </span>
          </div>
          <MetricBar
            value={progress.fillPct}
            max={100}
            warnAt={80}
            dangerAt={100}
            track="surface-container-high"
          />
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-on-surface-variant">
            {next ? (
              <span>
                {t("data_used.resets_on", {
                  date: new Intl.DateTimeFormat(i18n.language, {
                    month: "short",
                    day: "numeric",
                    timeZone: "UTC",
                  }).format(new Date(`${next}T12:00:00Z`)),
                })}
              </span>
            ) : null}
            {period.partial ? <span>{t("data_used.partial_note")}</span> : null}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-[8rem] flex-1 flex-col gap-1.5 text-xs font-semibold text-on-surface-variant">
          {t("data_used.quota_field")}
          <div className="flex items-center gap-2">
            <Input
              host="container"
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={gbText}
              onChange={(e) => setGbText(e.target.value)}
              aria-invalid={gbText.trim() !== "" && !valid ? true : undefined}
              className="tabular-nums"
            />
            <span className="text-sm font-semibold text-on-surface-variant">GB</span>
          </div>
        </label>
        <label className="flex w-32 flex-col gap-1.5 text-xs font-semibold text-on-surface-variant">
          {t("data_used.reset_field")}
          <Select value={reset} onValueChange={setReset}>
            <SelectTrigger host="container" className="w-full tabular-nums">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RESET_DAYS.map((d) => (
                <SelectItem key={d} value={String(d)} className="tabular-nums">
                  {d}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <div className="flex items-center gap-2">
          {storedGb !== null ? (
            <Button
              type="button"
              variant="ghost"
              disabled={isSaving}
              onClick={() => void handleClear()}
            >
              {t("data_used.remove")}
            </Button>
          ) : null}
          {blocked ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">{save}</span>
              </TooltipTrigger>
              <TooltipContent side="top">{blocked}</TooltipContent>
            </Tooltip>
          ) : (
            save
          )}
        </div>
      </div>
    </section>
  );
}
