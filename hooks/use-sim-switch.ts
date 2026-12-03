"use client";

// =============================================================================
// useSimSwitch — dashboard SIM-slot switch
// =============================================================================
// Reads both physical slots from GET cellular/settings.sh (`dual_slot`) and
// switches with the SAME write Cellular Settings uses: POST {"sim_slot": N},
// which runs CFUN=0 -> QUIMSLOT=N -> CFUN=1 with read-back verification on the
// device (settings.sh). The radio re-registers for ~30-60 s afterwards; the
// dashboard's status poll shows the new operator once the poller re-reads it
// (settings.sh re-arms that refresh while the SIM settles).
//
// Operator names are not stored per ICCID on the router, so this hook keeps a
// small per-browser map (`qm.sim-carriers.v1`) filled in whenever a SIM is the
// active one, so the button can read "Switch to SIM 1 · Zong".
// =============================================================================

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { authFetch } from "@/lib/auth-fetch";
import { resolveErrorMessage } from "@/lib/i18n/resolve-error";
import type {
  CellularSettingsApplyResponse,
  DualSlotEntry,
} from "@/types/cellular-settings";

const CGI_ENDPOINT = "/cgi-bin/quecmanager/cellular/settings.sh";
const CARRIER_KEY = "qm.sim-carriers.v1";
/** Same settle time Cellular Settings waits before reading back a slot change. */
const SETTLE_MS = 8000;

export interface SimSwitchResult {
  ok: boolean;
  /** Translated reason on failure. */
  message?: string;
}

export interface UseSimSwitchReturn {
  /** Both slots, or null when the modem cannot report them. */
  slots: DualSlotEntry[] | null;
  isSwitching: boolean;
  /** Last operator name seen for an ICCID in this browser, or "". */
  carrierFor: (iccid: string) => string;
  switchTo: (slot: 1 | 2) => Promise<SimSwitchResult>;
  refresh: () => Promise<void>;
}

function readCarriers(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(CARRIER_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

export function useSimSwitch(
  activeCarrier: string | null | undefined,
): UseSimSwitchReturn {
  const { t } = useTranslation("errors");
  const [slots, setSlots] = useState<DualSlotEntry[] | null>(null);
  const [isSwitching, setIsSwitching] = useState(false);
  const [carriers, setCarriers] = useState<Record<string, string>>({});
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    setCarriers(readCarriers());
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const resp = await authFetch(CGI_ENDPOINT);
      if (!resp.ok) return;
      const data = (await resp.json()) as { dual_slot?: DualSlotEntry[] };
      if (mounted.current)
        setSlots(Array.isArray(data.dual_slot) ? data.dual_slot : null);
    } catch {
      // Silent: the control simply does not render without slot data.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Remember the operator of whichever SIM is active.
  useEffect(() => {
    const active = slots?.find((s) => s.active && s.iccid);
    const name = (activeCarrier ?? "").trim();
    if (!active || !name || carriers[active.iccid] === name) return;
    const next = { ...carriers, [active.iccid]: name };
    setCarriers(next);
    try {
      window.localStorage.setItem(CARRIER_KEY, JSON.stringify(next));
    } catch {
      // Storage disabled: the label just omits the operator.
    }
  }, [slots, activeCarrier, carriers]);

  const carrierFor = useCallback(
    (iccid: string) => carriers[iccid] ?? "",
    [carriers],
  );

  const switchTo = useCallback(
    async (slot: 1 | 2): Promise<SimSwitchResult> => {
      setIsSwitching(true);
      try {
        const resp = await authFetch(CGI_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sim_slot: slot }),
        });
        const data = (await resp
          .json()
          .catch(() => ({}))) as CellularSettingsApplyResponse;
        const ok =
          resp.ok &&
          Boolean(data.success) &&
          !(data.failed_fields ?? []).includes("sim_slot");
        // Read back after the radio settles either way: a failed switch is the
        // case where the user most needs to see which slot it landed on.
        await new Promise((r) => setTimeout(r, SETTLE_MS));
        await refresh();
        if (ok) return { ok: true };
        return {
          ok: false,
          message: resolveErrorMessage(
            t,
            data.error,
            data.detail,
            t("sim_switch_failed", {
              defaultValue: "The SIM could not be switched.",
            }),
          ),
        };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        };
      } finally {
        if (mounted.current) setIsSwitching(false);
      }
    },
    [refresh, t],
  );

  return { slots, isSwitching, carrierFor, switchTo, refresh };
}
