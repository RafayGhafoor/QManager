// Devices & DHCP: this family's geometry, imported by the loaded cards and their
// skeletons. Restated from the SmartDNS family, never imported across families.

// -----------------------------------------------------------------------------
// Page shell
// -----------------------------------------------------------------------------

/** The route wrapper. Container queries key off `@container/main`. */
export const PAGE_ROOT = "@container/main flex flex-col gap-5 px-4 pb-6 lg:px-6";

export const PAGE_HEAD = {
  ROOT: "flex flex-col gap-5 @3xl/main:flex-row @3xl/main:items-end",
  TITLES: "flex min-w-0 flex-col gap-1.5",
  TITLE: "text-3xl font-bold tracking-[-0.02em]",
  DESC: "text-on-surface-variant text-sm leading-relaxed text-pretty",
  ACTIONS: "ml-auto flex flex-wrap items-center gap-2",
} as const;

// -----------------------------------------------------------------------------
// Card shells
// -----------------------------------------------------------------------------

/** The important marker is required: twMerge reads an arbitrary shadow as a colour. */
export const CARD_SHELL =
  "@container/card gap-5 rounded-card border-0 bg-card py-6 shadow-[var(--shadow-whisper)]!";
export const CARD_PAD = "px-6";
export const CARD_TITLE = "min-w-0 text-lg leading-tight";
/** `CardDescription` hardcodes a retired ink token, so every call site re-inks it. */
export const CARD_DESC = "text-on-surface-variant text-sm";

// -----------------------------------------------------------------------------
// Setting rows (DHCP card)
// -----------------------------------------------------------------------------

const ROW_MIN_H = "min-h-[2.625rem]";
/** A 42px control, the field and the segmented track alike. */
const CONTROL_H = "h-[2.625rem]";

export const SETTING = {
  GROUP: "flex min-w-0 flex-col gap-5",
  ROW: `flex ${ROW_MIN_H} flex-wrap items-center justify-between gap-x-4 gap-y-2`,
  KEY: "flex min-w-0 flex-[1_1_12rem] flex-col gap-px transition-opacity duration-[var(--duration-standard)] ease-standard",
  KEY_LINE: "inline-flex items-center gap-1.5 text-sm leading-5 font-medium",
  KEY_SUB: "text-on-surface-variant text-xs text-pretty",
  /** The pool's address range: an opaque address pair, so the machine voice. */
  KEY_RANGE: "text-on-surface-variant font-mono text-xs",
  HELD: "opacity-55",
  CONTROL: "ml-auto flex max-w-full flex-col items-end gap-1.5",
} as const;

/** The number fields. Each call site passes `host="container"`. */
export const FIELD = `${CONTROL_H} w-[7.5rem] font-medium text-[0.875rem] tabular-nums`;
/** Invalid as an inset ring, so the field's box does not move. */
export const FIELD_INVALID =
  "shadow-[inset_0_0_0_2px_var(--destructive)] focus-visible:ring-destructive/30";

/** The foot status. */
export const FOOT = {
  BLOCKED: "text-destructive-on-surface text-xs",
  NOTE: "text-on-surface-variant text-xs",
  WARN: "text-warning-on-surface text-xs",
} as const;

// -----------------------------------------------------------------------------
// The device list
// -----------------------------------------------------------------------------

/**
 * One device per row: identity left (name over MAC), address, status chips,
 * then the row's own action. On a narrow card the address and chips drop under
 * the name; from 44rem the four sit on one line in fixed columns so the IPs and
 * MACs align down the list.
 */
export const DEVICE = {
  GROUP: "flex flex-col gap-1",
  GROUP_LABEL:
    "text-on-surface-variant px-1 pb-1 text-[0.6875rem] font-medium uppercase tracking-[0.06em] tabular-nums",
  LIST: "flex flex-col divide-y divide-outline-variant/40",
  ROW: "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-1 py-3 @[44rem]/card:grid-cols-[minmax(0,1fr)_9.5rem_minmax(0,15rem)_8.5rem]",
  ID: "flex min-w-0 flex-col gap-0.5",
  NAME: "truncate text-sm leading-5 font-medium",
  NAME_UNKNOWN: "truncate text-sm leading-5 font-medium text-on-surface-variant",
  /** The second identity line: manufacturer, then the MAC. */
  SUB: "flex min-w-0 items-baseline gap-1.5 text-xs text-on-surface-variant",
  VENDOR: "truncate",
  MAC: "shrink-0 font-mono text-xs text-on-surface-variant",
  /** Narrow: its own line under the name. Wide: the second column. */
  IP: "col-span-2 font-mono text-[0.8125rem] tabular-nums @[44rem]/card:col-span-1",
  CHIPS: "col-span-2 flex flex-wrap items-center gap-1.5 @[44rem]/card:col-span-1",
  LEASE: "text-on-surface-variant text-xs tabular-nums",
  ACTION: "col-start-2 row-start-1 flex items-center justify-end gap-1 @[44rem]/card:col-start-4",
} as const;

// -----------------------------------------------------------------------------
// Empty and failed reads
// -----------------------------------------------------------------------------

export const CONDITION = {
  ROOT: "flex flex-wrap items-center gap-x-3.5 gap-y-3 rounded-tile bg-surface-container px-4 py-3.5 text-on-surface",
  DISC: "grid size-11 flex-none place-items-center rounded-pill bg-surface-container-high text-on-surface-variant",
  GLYPH: "size-[1.375rem]",
  TEXT: "flex min-w-0 flex-[1_1_14rem] flex-col gap-0.5",
  TITLE: "text-[0.9375rem] font-semibold",
  BODY: "text-on-surface-variant text-[0.8125rem] text-pretty",
  ACTION: "ml-auto h-9 bg-on-surface/10 px-4 text-on-surface hover:bg-on-surface/15",
} as const;

// -----------------------------------------------------------------------------
// Skeletons
// -----------------------------------------------------------------------------

export const SKELETON = {
  ROW_KEY: "h-5 w-24 rounded-inline",
  ROW_SUB: "h-4 w-48 max-w-full rounded-inline",
  PILL: `${CONTROL_H} rounded-pill`,
  ACTION: `${CONTROL_H} w-40 rounded-pill`,
  DEVICE_NAME: "h-5 w-32 rounded-inline",
  DEVICE_MAC: "h-4 w-28 rounded-inline",
  DEVICE_BUTTON: "h-8 w-20 rounded-pill",
} as const;

// -----------------------------------------------------------------------------
// The reserve dialog
// -----------------------------------------------------------------------------

export const RESERVE = {
  FIELDS: "flex flex-col gap-4",
  FIELD: "flex flex-col gap-1.5",
  /** The address is an opaque string: the machine voice. */
  INPUT_MONO: "font-mono text-[0.875rem]",
  HINT: "text-on-surface-variant text-xs",
  FOOTER: "gap-2",
} as const;
