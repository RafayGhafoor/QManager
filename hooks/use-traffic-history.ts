"use client";

import { useEffect, useSyncExternalStore } from "react";
import {
  trafficHistory,
  type TrafficSample,
} from "@/lib/traffic-history-store";
import type { TrafficStatus } from "@/types/modem-status";

// =============================================================================
// useTrafficHistory: feed the live-rate ring from the shared status poll
// =============================================================================
// `traffic` is the latest `status.traffic`; `receivedAtMs` is when that poll
// landed in this browser (the ring's time axis). Returns the ring's samples,
// oldest first. The ring is a module store, so it survives this component
// unmounting (a visit to another page) and, through sessionStorage, a reload.
// =============================================================================

const EMPTY: readonly TrafficSample[] = [];

export function useTrafficHistory(
  traffic: TrafficStatus | null | undefined,
  receivedAtMs: number | null,
): readonly TrafficSample[] {
  const samples = useSyncExternalStore(
    trafficHistory.subscribe,
    trafficHistory.getSnapshot,
    () => EMPTY,
  );

  const ts = traffic?.ts ?? null;
  const rx = traffic?.rx_bps ?? null;
  const tx = traffic?.tx_bps ?? null;
  useEffect(() => {
    if (receivedAtMs === null || rx === null || tx === null) return;
    trafficHistory.push({ at: receivedAtMs, dts: ts, rx, tx });
  }, [receivedAtMs, ts, rx, tx]);

  return samples;
}
