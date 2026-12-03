"use client";

// =============================================================================
// SimSwitchButton — "Switch to SIM N" under the dashboard's SIM orb
// =============================================================================
// An operational action (exempt from CardFoot): one pill button, shown only
// when the OTHER slot holds a SIM, a confirm dialog because the switch drops
// the internet for ~30-60 s, then one toast at the terminal moment. The switch
// itself is the same device write Cellular Settings performs (use-sim-switch).
// =============================================================================

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import { useSimSwitch } from "@/hooks/use-sim-switch";

export function SimSwitchButton({
  activeCarrier,
  disabled,
}: {
  /** Operator shown for the active SIM (network.carrier). */
  activeCarrier: string;
  /** True while the modem is unreachable or in airplane mode. */
  disabled?: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const { slots, isSwitching, carrierFor, switchTo } =
    useSimSwitch(activeCarrier);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const target = slots?.find((s) => !s.active && s.iccid);
  if (!slots || !target) return null;

  const targetCarrier = carrierFor(target.iccid);
  const label = targetCarrier
    ? t("network.switch_sim_carrier", {
        slot: target.slot,
        carrier: targetCarrier,
      })
    : t("network.switch_sim", { slot: target.slot });

  const onConfirm = async () => {
    setConfirmOpen(false);
    const result = await switchTo(target.slot);
    if (result.ok) {
      toast.success(t("network.switch_sim_done", { slot: target.slot }));
    } else {
      toast.error(result.message ?? t("network.switch_sim_failed"));
    }
  };

  return (
    <>
      <Button
        variant="tonal-neutral"
        size="sm"
        className="mt-1 h-8 rounded-pill px-3 text-xs"
        disabled={disabled || isSwitching}
        onClick={() => setConfirmOpen(true)}
      >
        <MaterialSymbol
          name={isSwitching ? "sim_card" : "swap_horiz"}
          size={16}
          className={isSwitching ? "animate-pulse" : undefined}
        />
        {isSwitching ? t("network.switching_sim") : label}
      </Button>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("network.switch_sim_title", { slot: target.slot })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("network.switch_sim_body")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t("network.switch_sim_cancel")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void onConfirm()}>
              {t("network.switch_sim_confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
