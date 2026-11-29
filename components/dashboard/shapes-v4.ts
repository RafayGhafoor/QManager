// =============================================================================
// Dashboard v4 shapes — geometry for the cards and rows added in dashboard v4
// =============================================================================
// Kept beside `shapes.ts` rather than in it so a parallel change to that file
// (the speed-test tile) cannot conflict with these additions. Same rules: a
// skeleton imports the constant its loaded body uses (The Skeleton-Mirror Rule).
// =============================================================================

/**
 * Live traffic tile on Device & Speed. PINNED at 124px: 14px padding either
 * side, a 40px figure row, an 8px gap and a 48px chart. Loading, empty, error
 * and live all draw at this height, so a first sample moves nothing.
 */
export const LIVE = {
  TILE: "relative flex h-[7.75rem] flex-col gap-2 rounded-tile bg-surface-container p-3.5",
  /** Mirrors TILE's pinned height, for the skeleton. */
  TILE_H: "h-[7.75rem]",
  FIGS: "flex h-10 items-center justify-between gap-2",
  /** The chart box; the SVG inside is `preserveAspectRatio="none"`. */
  CHART: "relative h-12 w-full",
  /** The y-axis never closes below this, so a quiet link reads quiet (bits/s). */
  FLOOR_BPS: 10_000_000,
  /** A gap longer than this between two samples breaks the line (ms). */
  GAP_MS: 15_000,
} as const;

/** The services strip and its skeleton. */
export const SERVICES = {
  CARD: "@container/card gap-3 rounded-card border-0 px-6 py-4 shadow-[var(--shadow-whisper)]",
  ROW: "flex flex-wrap items-center gap-x-4 gap-y-2",
  LABEL: "text-[13px]/5 font-semibold text-on-surface-variant",
  CHIPS: "flex min-w-0 flex-1 flex-wrap items-center gap-2",
} as const;

/** What's limiting speed. */
export const LIMITING = {
  /** Figures on the left, factors on the right once the card is wide enough. */
  BODY: "grid grid-cols-1 gap-5 @3xl/card:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] @3xl/card:gap-8",
  LIST: "flex flex-col gap-3",
  ITEM: "flex items-start gap-3",
  DISC: "grid size-8 flex-none place-items-center rounded-pill",
  DISC_SIZE: 18,
  TRACK_H: "h-2",
} as const;

/** Data Used full view. */
export const USAGE_DIALOG = {
  CONTENT:
    "@container/card max-h-[90vh] gap-5 overflow-y-auto rounded-card p-5 sm:max-w-3xl sm:p-6",
  BOX_CHART: "h-[220px] w-full",
  FOOTER:
    "grid grid-cols-2 gap-x-4 gap-y-3 border-t border-surface-container-high pt-4 @2xl/card:grid-cols-3",
  QUOTA: "flex flex-col gap-3 rounded-tile bg-surface-container p-4",
  /** Days shown in the daily view. */
  DAYS: 30,
  /** Billing months shown in the monthly view. */
  MONTHS: 12,
} as const;
