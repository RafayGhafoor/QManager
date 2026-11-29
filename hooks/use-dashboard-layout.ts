"use client";

import { useCallback, useSyncExternalStore } from "react";

import {
  DEFAULT_LAYOUT,
  DASHBOARD_LAYOUT_KEY,
  createLayoutStore,
  moveCard,
  setCardHidden,
  type DashboardCardId,
  type DashboardLayout,
} from "@/lib/dashboard-layout";

// =============================================================================
// useDashboardLayout — the per-browser card order and visibility
// =============================================================================
// One module store over `localStorage`, shared by the page (which renders the
// layout) and the Customize dialog (which edits it), and kept in step across
// tabs by the `storage` event. The server snapshot is the default layout, so the
// static export and the first client render agree; a saved layout lands on the
// first effect pass, before any data has arrived to paint.
// =============================================================================

const store = createLayoutStore(() =>
  typeof window === "undefined" ? null : window.localStorage,
);

function subscribe(listener: () => void): () => void {
  const off = store.subscribe(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === DASHBOARD_LAYOUT_KEY || e.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    off();
    window.removeEventListener("storage", onStorage);
  };
}

export interface UseDashboardLayoutReturn {
  layout: DashboardLayout;
  setHidden: (id: DashboardCardId, hide: boolean) => void;
  move: (id: DashboardCardId, step: -1 | 1) => void;
  reset: () => void;
}

export function useDashboardLayout(): UseDashboardLayoutReturn {
  const layout = useSyncExternalStore(
    subscribe,
    () => store.get(),
    () => DEFAULT_LAYOUT,
  );

  const setHidden = useCallback((id: DashboardCardId, hide: boolean) => {
    store.set(setCardHidden(store.get(), id, hide));
  }, []);
  const move = useCallback((id: DashboardCardId, step: -1 | 1) => {
    store.set(moveCard(store.get(), id, step));
  }, []);
  const reset = useCallback(() => store.reset(), []);

  return { layout, setHidden, move, reset };
}
