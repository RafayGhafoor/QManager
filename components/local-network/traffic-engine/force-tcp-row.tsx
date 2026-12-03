"use client";

import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { CheckIcon } from "lucide-react";
import { HintIcon } from "@/components/ui/hint-icon";
import { SEGMENTED, SegmentedField } from "@/components/ui/segmented-field";
import { resolveErrorMessage } from "@/lib/i18n/resolve-error";
import type { MutationResult } from "@/types/mutation-result";
import type { ForceTcpState } from "@/types/video-optimizer";
import { FIELD, HOTSPOT_CTL, HOTSPOT_GROUP, LABEL, MODE_REASON } from "./shapes";

const renderCheckGlyph = (className: string) => (
  <CheckIcon size={SEGMENTED.GLYPH} className={className} aria-hidden="true" />
);

interface ForceTcpRowProps {
  state: ForceTcpState | null;
  saving: boolean;
  onChange: (enabled: boolean) => Promise<MutationResult>;
}

/**
 * Force TCP for video: refuses QUIC from LAN devices so video apps fall back
 * to TCP. Independent of the mode control, so it works with the engine off.
 */
export function ForceTcpRow({ state, saving, onChange }: ForceTcpRowProps) {
  const { t } = useTranslation("local-network");

  const handleChange = useCallback(
    async (next: boolean) => {
      const result = await onChange(next);
      if (result.ok) {
        toast.success(
          t(next ? "traffic_engine.force_tcp_toast_enabled" : "traffic_engine.force_tcp_toast_disabled"),
        );
      } else {
        toast.error(
          resolveErrorMessage(t, result.code, result.error, t("traffic_engine.force_tcp_toast_error")),
        );
      }
    },
    [onChange, t],
  );

  if (!state?.available) return null;

  const drifted = state.enabled !== state.active;

  return (
    <div className={HOTSPOT_GROUP}>
      <div className={FIELD.LABEL_ROW}>
        <span className={LABEL}>{t("traffic_engine.force_tcp_label")}</span>
        <HintIcon label={t("traffic_engine.aria_force_tcp_hint")}>
          {t("traffic_engine.force_tcp_hint")}
        </HintIcon>
      </div>
      <SegmentedField
        value={state.enabled ? "on" : "off"}
        onValueChange={(next) => void handleChange(next === "on")}
        ariaLabel={t("traffic_engine.force_tcp_label")}
        disabled={saving}
        breakpoint="never"
        glyph={renderCheckGlyph}
        className={HOTSPOT_CTL}
        options={[
          { value: "off", label: t("state.off", { ns: "common" }) },
          { value: "on", label: t("state.on", { ns: "common" }) },
        ]}
      />
      {drifted ? (
        <p className={MODE_REASON}>{t("traffic_engine.force_tcp_helper_drift")}</p>
      ) : state.active ? (
        <p className={MODE_REASON}>
          {t("traffic_engine.force_tcp_helper_count", {
            count: state.rejected_packets,
            formatted: state.rejected_packets.toLocaleString(),
          })}
        </p>
      ) : null}
    </div>
  );
}
