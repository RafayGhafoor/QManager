"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { mimoParts } from "@/lib/mimo-summary";
import {
  recentPortCount,
  recordAntennaSignal,
  rxHoldVersion,
  subscribeRxHold,
} from "@/lib/rx-hold";
import type { ModemStatus } from "@/types/modem-status";

/**
 * Feeds every new per-antenna sample into the rx-hold store and re-renders
 * when the hold changes. Returns the hold version (use it as a memo key).
 */
export function useRxHold(
  signal: ModemStatus["signal_per_antenna"] | undefined,
): number {
  useEffect(() => {
    recordAntennaSignal(signal);
  }, [signal]);
  return useSyncExternalStore(subscribeRxHold, rxHoldVersion, () => 0);
}

/**
 * The MIMO tile's value for Radio Information and Antenna Statistics, as a
 * `|`-joined string both tiles already split. In 5G NSA the modem's own MIMO
 * string has no NR part (its NR query is only safe in SA), so the NR leg is
 * described from the CSI rank and the receive ports seen recently.
 */
export function useMimoSummary(
  data: ModemStatus | null | undefined,
): string | null {
  const { t } = useTranslation("cellular");
  useRxHold(data?.signal_per_antenna);
  const parts = mimoParts({
    mimo: data?.device?.mimo ?? null,
    networkType: data?.network?.type ?? null,
    nrRank: data?.l1?.enabled ? (data?.l1?.nr?.ri ?? null) : null,
    nrRxPorts: recentPortCount("nr"),
  });
  if (parts.length === 0) return data?.device?.mimo ?? null;
  return parts
    .map((p) =>
      p.kind === "raw"
        ? p.text
        : p.rx !== null
          ? t("mimo_derived.with_rx", { layers: p.layers, rx: p.rx })
          : t("mimo_derived.rank_only", { layers: p.layers }),
    )
    .join(" | ");
}
