// =============================================================================
// data-usage.ts — daily series, billing months and quota progress
// =============================================================================
// Pure date arithmetic over the Data Used `daily` series ([date, rx, tx] in the
// ROUTER's local dates, oldest first, days with no bytes absent). Dates are
// handled as `YYYY-MM-DD` strings and civil-day numbers, never `Date` objects in
// the browser's zone: the router's calendar is the one the buckets were cut on,
// and the browser may sit in a different zone (the timezone banner exists for
// that case).
//
// "Today" is the newest date in the series, not the browser's clock, for the same
// reason; with no data there is no current period to speak of.
//
// A billing month runs from `reset_day` to the day before the next one. Because
// counting starts at install, the first period can be partial; `partial` marks it
// so the UI does not present a half month as a full one.
//
// GB here is 1024^3 bytes, matching every other size on the dashboard (Data Used
// totals are formatted in binary steps under the "GB" label).
// =============================================================================

import type { DailyUsage } from "@/types/data-used";

export const BYTES_PER_GB = 1024 ** 3;
export const QUOTA_WARN_PCT = 80;
export const QUOTA_FULL_PCT = 100;

interface Civil {
  y: number;
  m: number;
  d: number;
}

function parse(date: string): Civil | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const c = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  if (c.m < 1 || c.m > 12 || c.d < 1 || c.d > 31) return null;
  return c;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const fmt = (c: Civil) => `${pad(c.y, 4)}-${pad(c.m)}-${pad(c.d)}`;

/** Days since 1970-01-01 of a civil date (Howard Hinnant's algorithm). */
function toDays({ y, m, d }: Civil): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function fromDays(z0: number): Civil {
  const z = z0 + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}

export function addDays(date: string, n: number): string | null {
  const c = parse(date);
  return c ? fmt(fromDays(toDays(c) + n)) : null;
}

/** Whole days from `a` to `b` (b - a), or null for a bad date. */
export function daysBetween(a: string, b: string): number | null {
  const ca = parse(a);
  const cb = parse(b);
  return ca && cb ? toDays(cb) - toDays(ca) : null;
}

function clampReset(resetDay: number): number {
  return Number.isInteger(resetDay) && resetDay >= 1 && resetDay <= 28 ? resetDay : 1;
}

/** First day of the billing period that contains `date`. */
export function billingPeriodStart(date: string, resetDay: number): string | null {
  const c = parse(date);
  if (!c) return null;
  const r = clampReset(resetDay);
  if (c.d >= r) return fmt({ y: c.y, m: c.m, d: r });
  const pm = c.m === 1 ? { y: c.y - 1, m: 12 } : { y: c.y, m: c.m - 1 };
  return fmt({ ...pm, d: r });
}

/** First day of the period after the one starting on `start`. */
export function nextPeriodStart(start: string, resetDay: number): string | null {
  const c = parse(start);
  if (!c) return null;
  const r = clampReset(resetDay);
  const nm = c.m === 12 ? { y: c.y + 1, m: 1 } : { y: c.y, m: c.m + 1 };
  return fmt({ ...nm, d: r });
}

export interface DayBar {
  date: string;
  rx: number;
  tx: number;
}

/**
 * The last `n` calendar days ending on the newest date in the series, with
 * absent days as zero rows (a day with no bytes is not stored).
 */
export function lastDays(daily: readonly DailyUsage[], n: number): DayBar[] {
  const rows = daily.filter((r) => parse(r[0]) !== null);
  if (rows.length === 0 || n < 1) return [];
  const byDate = new Map(rows.map((r) => [r[0], r] as const));
  const end = rows[rows.length - 1][0];
  const out: DayBar[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const date = addDays(end, -i);
    if (!date) continue;
    const r = byDate.get(date);
    out.push({ date, rx: r ? r[1] : 0, tx: r ? r[2] : 0 });
  }
  return out;
}

export interface PeriodTotal {
  /** First day of the billing period. */
  start: string;
  /** Last day of the billing period. */
  end: string;
  rx: number;
  tx: number;
  /** Days with data inside the period. */
  days: number;
  /** The series begins inside this period, so it does not cover all of it. */
  partial: boolean;
}

/** Billing-period totals, oldest first. */
export function monthlyTotals(daily: readonly DailyUsage[], resetDay: number): PeriodTotal[] {
  const rows = daily.filter((r) => parse(r[0]) !== null);
  if (rows.length === 0) return [];
  const firstDate = rows[0][0];
  const map = new Map<string, PeriodTotal>();
  for (const [date, rx, tx] of rows) {
    const start = billingPeriodStart(date, resetDay);
    if (!start) continue;
    let p = map.get(start);
    if (!p) {
      const next = nextPeriodStart(start, resetDay);
      p = {
        start,
        end: (next && addDays(next, -1)) || start,
        rx: 0,
        tx: 0,
        days: 0,
        partial: billingPeriodStart(firstDate, resetDay) === start && firstDate !== start,
      };
      map.set(start, p);
    }
    p.rx += rx;
    p.tx += tx;
    p.days += 1;
  }
  return [...map.values()].sort((a, b) => (a.start < b.start ? -1 : 1));
}

export interface CurrentPeriod extends PeriodTotal {
  total: number;
  /** Days into the period, counting today (1-based). */
  dayOfPeriod: number;
  /** Days in the period. */
  periodDays: number;
}

/** The billing period holding the newest date in the series. Null with no data. */
export function currentPeriod(
  daily: readonly DailyUsage[],
  resetDay: number,
): CurrentPeriod | null {
  const rows = daily.filter((r) => parse(r[0]) !== null);
  if (rows.length === 0) return null;
  const today = rows[rows.length - 1][0];
  const start = billingPeriodStart(today, resetDay);
  if (!start) return null;
  const next = nextPeriodStart(start, resetDay);
  const end = (next && addDays(next, -1)) || start;
  const found = monthlyTotals(daily, resetDay).find((p) => p.start === start);
  const rx = found?.rx ?? 0;
  const tx = found?.tx ?? 0;
  return {
    start,
    end,
    rx,
    tx,
    days: found?.days ?? 0,
    partial: found?.partial ?? false,
    total: rx + tx,
    dayOfPeriod: (daysBetween(start, today) ?? 0) + 1,
    periodDays: (daysBetween(start, end) ?? 0) + 1,
  };
}

export type QuotaTone = "ok" | "warning" | "destructive";

export interface QuotaProgress {
  /** Used over quota, 0..100+ (not capped: 130 means 130 %). */
  pct: number;
  /** The bar's fill, capped at 100. */
  fillPct: number;
  tone: QuotaTone;
}

/** Warning from 80 %, destructive from 100 %. Null without a quota. */
export function quotaProgress(
  usedBytes: number,
  quotaGb: number | null | undefined,
): QuotaProgress | null {
  if (quotaGb === null || quotaGb === undefined || !(quotaGb > 0)) return null;
  const pct = (usedBytes / (quotaGb * BYTES_PER_GB)) * 100;
  return {
    pct,
    fillPct: Math.min(100, Math.max(0, pct)),
    tone: pct >= QUOTA_FULL_PCT ? "destructive" : pct >= QUOTA_WARN_PCT ? "warning" : "ok",
  };
}

/** Whole bytes -> GB for display, three significant figures. */
export function formatGb(bytes: number): string {
  const gb = bytes / BYTES_PER_GB;
  const digits = gb >= 100 ? 0 : gb >= 10 ? 1 : 2;
  return gb.toFixed(digits);
}

/**
 * A byte total in three significant figures ("976 GB", "86.8 GB", "4.21 TB"):
 * a running counter is read for its size. Binary steps under decimal-looking
 * labels, as every other size on the dashboard.
 */
export function formatBytesShort(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = i === 0 || v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${units[i]}`;
}

/** The unit a chart axis should use for a series whose largest value is `maxBytes`. */
export function axisUnit(maxBytes: number): { label: "KB" | "MB" | "GB" | "TB"; divisor: number } {
  if (maxBytes >= 1024 ** 4) return { label: "TB", divisor: 1024 ** 4 };
  if (maxBytes >= 1024 ** 3) return { label: "GB", divisor: 1024 ** 3 };
  if (maxBytes >= 1024 ** 2) return { label: "MB", divisor: 1024 ** 2 };
  return { label: "KB", divisor: 1024 };
}
