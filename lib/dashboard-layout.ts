// =============================================================================
// dashboard-layout.ts — which dashboard cards show, and in what order
// =============================================================================
// A per-browser preference, never a device setting: it lives in `localStorage`
// under a versioned key, and another browser (or a cleared one) sees the
// default. Nothing here touches the router.
//
// The dashboard is not a free grid: it is bands (a hero band, full-width cards,
// a row of up to three), so the unit of order is the CARD and the page forms
// bands from RUNS of cards of the same kind. Hiding a card removes it from the
// run (and the card never mounts, so it never polls); moving a card past one of
// a different kind starts a new band.
//
// Rules the stored value obeys on every read:
//  * an id this build does not know is dropped (a card that was removed);
//  * an id this build knows but the saved layout lacks (a card added since) is
//    inserted after its nearest default predecessor, so it appears where the
//    default layout puts it, not at the end;
//  * a malformed or wrong-version value is the default layout.
// =============================================================================

/** How a card sits in the page: this drives band formation, not the card. */
export type CardKind = "hero" | "side" | "full" | "trio";

export const DASHBOARD_CARDS = [
  { id: "network", kind: "hero" },
  { id: "signal", kind: "hero" },
  { id: "device-info", kind: "side" },
  { id: "carrier-aggregation", kind: "full" },
  { id: "limiting-speed", kind: "full" },
  { id: "device-metrics", kind: "trio" },
  { id: "connection-quality", kind: "trio" },
  { id: "recent-activities", kind: "trio" },
  { id: "services", kind: "full" },
  { id: "signal-history", kind: "full" },
] as const;

export type DashboardCardId = (typeof DASHBOARD_CARDS)[number]["id"];

export const DEFAULT_ORDER: readonly DashboardCardId[] = DASHBOARD_CARDS.map((c) => c.id);

const KIND_OF: Record<string, CardKind> = Object.fromEntries(
  DASHBOARD_CARDS.map((c) => [c.id, c.kind]),
);

export function cardKind(id: DashboardCardId): CardKind {
  return KIND_OF[id];
}

export interface DashboardLayout {
  /** Every known card exactly once, in display order. */
  order: DashboardCardId[];
  /** Cards the user hid; always a subset of `order`. */
  hidden: DashboardCardId[];
}

export const DASHBOARD_LAYOUT_KEY = "qm.dashboard.layout.v1";
const LAYOUT_VERSION = 1;

export const DEFAULT_LAYOUT: DashboardLayout = Object.freeze({
  order: [...DEFAULT_ORDER],
  hidden: [],
}) as DashboardLayout;

const isKnown = (id: unknown): id is DashboardCardId =>
  typeof id === "string" && id in KIND_OF;

/**
 * Coerces whatever was stored into a valid layout. Never throws.
 */
export function normalizeLayout(raw: unknown): DashboardLayout {
  if (!raw || typeof raw !== "object") return DEFAULT_LAYOUT;
  const value = raw as { v?: unknown; order?: unknown; hidden?: unknown };
  if (value.v !== LAYOUT_VERSION || !Array.isArray(value.order)) return DEFAULT_LAYOUT;

  const order: DashboardCardId[] = [];
  for (const id of value.order) {
    if (isKnown(id) && !order.includes(id)) order.push(id);
  }

  // A card added since the layout was saved lands after the nearest earlier
  // card of the default order that the layout has, or first if none.
  DEFAULT_ORDER.forEach((id, i) => {
    if (order.includes(id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j -= 1) {
      const prev = order.indexOf(DEFAULT_ORDER[j]);
      if (prev !== -1) {
        at = prev + 1;
        break;
      }
    }
    order.splice(at, 0, id);
  });

  const hidden: DashboardCardId[] = [];
  if (Array.isArray(value.hidden)) {
    for (const id of value.hidden) {
      if (isKnown(id) && !hidden.includes(id)) hidden.push(id);
    }
  }
  return { order, hidden };
}

export function isDefaultLayout(layout: DashboardLayout): boolean {
  return (
    layout.hidden.length === 0 &&
    layout.order.length === DEFAULT_ORDER.length &&
    layout.order.every((id, i) => id === DEFAULT_ORDER[i])
  );
}

/** The cards that mount, in order. */
export function visibleOrder(layout: DashboardLayout): DashboardCardId[] {
  return layout.order.filter((id) => !layout.hidden.includes(id));
}

export function setCardHidden(
  layout: DashboardLayout,
  id: DashboardCardId,
  hide: boolean,
): DashboardLayout {
  const has = layout.hidden.includes(id);
  if (hide === has) return layout;
  return {
    order: layout.order,
    hidden: hide ? [...layout.hidden, id] : layout.hidden.filter((h) => h !== id),
  };
}

/**
 * Moves a card one place among the VISIBLE cards (a hidden card has no place to
 * move past, so pressing "up" always changes what the page shows). Returns the
 * same object when the card is already at that end.
 */
export function moveCard(
  layout: DashboardLayout,
  id: DashboardCardId,
  step: -1 | 1,
): DashboardLayout {
  const at = layout.order.indexOf(id);
  if (at === -1) return layout;
  let to = at + step;
  while (to >= 0 && to < layout.order.length && layout.hidden.includes(layout.order[to])) {
    to += step;
  }
  if (to < 0 || to >= layout.order.length) return layout;
  const order = [...layout.order];
  const [moved] = order.splice(at, 1);
  order.splice(to, 0, moved);
  return { order, hidden: layout.hidden };
}

// --- Bands -------------------------------------------------------------------

export type DashboardBand =
  | { kind: "hero"; ids: DashboardCardId[] }
  | { kind: "full"; ids: [DashboardCardId] }
  | { kind: "trio"; ids: DashboardCardId[] };

/**
 * Forms the page's bands from the visible order. `hero` and `side` cards share
 * a band (the band's own order decides which side the side card sits on);
 * consecutive `trio` cards share a row of up to three, and a longer run wraps
 * into further rows inside the same band. Every `full` card is its own band.
 */
export function groupBands(ids: readonly DashboardCardId[]): DashboardBand[] {
  const bands: DashboardBand[] = [];
  for (const id of ids) {
    const kind = cardKind(id);
    const last = bands[bands.length - 1];
    if (kind === "full") {
      bands.push({ kind: "full", ids: [id] });
    } else if (kind === "trio") {
      if (last?.kind === "trio") last.ids.push(id);
      else bands.push({ kind: "trio", ids: [id] });
    } else if (last?.kind === "hero") {
      last.ids.push(id);
    } else {
      bands.push({ kind: "hero", ids: [id] });
    }
  }
  return bands;
}

// --- Storage -----------------------------------------------------------------

export interface LayoutStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LayoutStore {
  get(): DashboardLayout;
  set(next: DashboardLayout): void;
  reset(): void;
  subscribe(listener: () => void): () => void;
}

/**
 * A store over one storage object. `get` returns a referentially stable value
 * until the stored string changes, which is what `useSyncExternalStore` needs.
 * Every storage access is guarded: private windows and blocked storage fall back
 * to an in-memory layout for the session.
 */
export function createLayoutStore(
  storage: () => LayoutStorage | null,
  key: string = DASHBOARD_LAYOUT_KEY,
): LayoutStore {
  const listeners = new Set<() => void>();
  let cachedRaw: string | null | undefined;
  let cached: DashboardLayout = DEFAULT_LAYOUT;
  // What storage could not hold, so a blocked browser still sees its own edits.
  let memory: DashboardLayout | null = null;

  const read = (): string | null => {
    try {
      return storage()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };

  const emit = () => listeners.forEach((l) => l());

  return {
    get() {
      if (memory) return memory;
      const raw = read();
      if (raw === cachedRaw) return cached;
      cachedRaw = raw;
      if (raw === null) {
        cached = DEFAULT_LAYOUT;
      } else {
        try {
          cached = normalizeLayout(JSON.parse(raw));
        } catch {
          cached = DEFAULT_LAYOUT;
        }
      }
      return cached;
    },
    set(next) {
      const normalized = normalizeLayout({ v: LAYOUT_VERSION, ...next });
      if (isDefaultLayout(normalized)) {
        // The default is the absence of a preference.
        try {
          storage()?.removeItem(key);
          memory = null;
        } catch {
          memory = DEFAULT_LAYOUT;
        }
        cachedRaw = undefined;
      } else {
        const raw = JSON.stringify({ v: LAYOUT_VERSION, ...normalized });
        try {
          const s = storage();
          if (!s) throw new Error("no storage");
          s.setItem(key, raw);
          memory = null;
          cachedRaw = undefined;
        } catch {
          memory = normalized;
        }
      }
      emit();
    },
    reset() {
      this.set(DEFAULT_LAYOUT);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
