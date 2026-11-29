// =============================================================================
// Live RF - geometry and formatting shared by the page's cards
// =============================================================================
// The card shells, headings, chart boxes and tones are Cell History's own
// (`../history/shapes`), imported rather than restated: the two pages are one
// family and a card on one must look like a card on the other. What is added
// here is only what a live page needs and the archive page does not.
// =============================================================================

import { toMs, NO_DATE } from "@/lib/chart-time";

export {
  CARD,
  CHART,
  CHART_BOX,
  CHART_BOX_TALL,
  CHART_NOTE,
  DASHES,
  FULL,
  GRID,
  HEAD,
  HERO,
  IDENTITY,
  PAGE_SHELL,
  SERIES_TONE,
  STACK,
  TABLE,
} from "../history/shapes";

/** Every chart on the page shares this crosshair group. */
export const LIVE_SYNC_ID = "rf-live";

/** Hover match tolerance: one sample either side of the cursor. */
export const LIVE_SYNC_TOLERANCE_MS = 1500;

/** The controls row: it is its own container so SegmentedField can pick its form. */
export const LIVE_CONTROLS = "@container/card flex flex-wrap items-center gap-2";

/** A label/value readout tile inside a card. */
export const READOUT = {
  GRID: "grid grid-cols-2 gap-x-6 gap-y-4 @xl/card:grid-cols-3 @4xl/card:grid-cols-6",
  ROOT: "flex min-w-0 flex-col gap-1",
  LABEL: "truncate text-xs font-medium text-on-surface-variant",
  VALUE: "flex items-baseline gap-1 text-xl font-semibold tabular-nums",
  UNIT: "text-xs font-medium text-on-surface-variant",
  ABSENT: "text-xl font-semibold text-on-surface-variant",
} as const;

/** A compact key/value list inside a card. */
export const KV = {
  LIST: "grid grid-cols-1 gap-x-8 gap-y-2 @xl/card:grid-cols-2",
  ROW: "flex items-baseline justify-between gap-3 text-sm",
  KEY: "min-w-0 truncate text-on-surface-variant",
  VALUE: "font-semibold tabular-nums",
} as const;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Local `HH:MM:SS`: a 60 s window needs the seconds, `HH:MM` repeats itself. */
export function formatClockSeconds(value: unknown): string {
  const ms = toMs(value);
  if (ms === null) return NO_DATE;
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** A reading to `decimals` places, or the dash. */
export function fmt(value: number | null | undefined, decimals = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NO_DATE;
  return value.toFixed(decimals);
}

/** bit/s -> "12.3" (Mbit/s). */
export function mbps(bps: number | null | undefined, decimals = 1): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return NO_DATE;
  return (bps / 1e6).toFixed(decimals);
}
