"use client";

import React, { useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Banner, bannerActionVariants } from "@/components/ui/banner";
import { useSystemSettings } from "@/hooks/use-system-settings";
import {
  browserZone,
  tableEntryFor,
  zonesDiffer,
} from "@/lib/timezone-compare";

// =============================================================================
// Time-zone banner — the router's clock and this browser disagree
// =============================================================================
// Shown when the router's UTC offset right now differs from the browser's. The
// test is the OFFSET, not the name (two zone ids can share an offset, and one
// zone's offset moves with daylight saving); see lib/timezone-compare.ts.
//
// "Use my time zone" saves the browser's zone through the same settings save the
// System Settings card uses, with the same zone table (zone id -> POSIX string).
// A browser zone that table does not carry has no safe POSIX string to write, so
// the button is simply absent and the banner stays informational.
//
// A notice, not a condition: it can be dismissed, and the dismissal is remembered
// per ROUTER zone in localStorage, so changing the router's zone later raises it
// again. Storage can be blocked; then the dismissal lasts until reload.
//
// Nothing shows while the settings are loading or unreadable.
// =============================================================================

const STORAGE_KEY = "qm.tz-banner-dismissed";

const listeners = new Set<() => void>();
let memoryDismissed: string | null = null;

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? memoryDismissed;
  } catch {
    return memoryDismissed;
  }
}

function writeDismissed(zone: string) {
  memoryDismissed = zone;
  try {
    window.localStorage.setItem(STORAGE_KEY, zone);
  } catch {
    // Memory only.
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function TimezoneBanner({ className }: { className?: string }) {
  const { t } = useTranslation("dashboard");
  const { settings, deviceClock, isSaving, saveSettings } = useSystemSettings();

  // Server and first client render both read "dismissed", so a prerendered page
  // never flashes the banner; the real value arrives with hydration.
  const dismissedZone = useSyncExternalStore(
    subscribe,
    readDismissed,
    () => "\u0000",
  );

  const zone = settings?.zonename ?? null;
  const browser = useMemo(() => browserZone(), []);
  const differs = useMemo(() => {
    if (!settings) return false;
    return zonesDiffer(
      { zonename: settings.zonename, timezone: settings.timezone, clock: deviceClock },
      new Date(),
    );
  }, [settings, deviceClock]);

  if (!settings || !zone || !browser || !differs || dismissedZone === zone) return null;
  if (dismissedZone === "\u0000") return null;

  const entry = tableEntryFor(browser);

  const applyMyZone = async () => {
    if (!entry) return;
    const result = await saveSettings({
      action: "save_settings",
      timezone: entry.timezone,
      zonename: entry.zonename,
    });
    if (result.success) {
      toast.success(t("timezone_banner.toast_saved", { zone: entry.zonename }));
    } else {
      toast.error(result.message ?? t("timezone_banner.toast_failed"));
    }
  };

  return (
    <Banner
      role="info"
      className={className}
      title={t("timezone_banner.title", { router: zone, browser })}
      onDismiss={() => writeDismissed(zone)}
      dismissLabel={t("timezone_banner.dismiss")}
      action={
        entry ? (
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void applyMyZone()}
            className={bannerActionVariants({ tone: "primary" })}
          >
            {t("timezone_banner.action")}
          </button>
        ) : undefined
      }
    />
  );
}

export default TimezoneBanner;
