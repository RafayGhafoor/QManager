"use client";

import React from "react";
import { useTranslation } from "react-i18next";

import {
  MaterialSymbol,
  type MaterialSymbolName,
} from "@/components/ui/material-symbol";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  formatTrendDelta,
  type Trend,
  type TrendDirection,
  type TrendVerdict,
} from "@/lib/trend";

// =============================================================================
// TrendArrow — is this reading better or worse than it was an hour ago?
// =============================================================================
// The glyph carries direction (up / down / flat); the ink carries the verdict
// (green better, red worse, neutral steady). Direction is the glyph and never
// the hue alone, and the accessible name says both in words. Nothing renders
// without a trend: too little history is silence, not a flat arrow.
//
// The tip is a Radix tooltip, which does not open on tap, so a touch press
// toggles it by hand.
// =============================================================================

const GLYPH: Record<TrendDirection, MaterialSymbolName> = {
  up: "trending_up",
  down: "trending_down",
  flat: "trending_flat",
};

const INK: Record<TrendVerdict, string> = {
  better: "text-success-on-surface",
  worse: "text-destructive-on-surface",
  same: "text-on-surface-variant",
};

export interface TrendArrowProps {
  trend: Trend | null | undefined;
  /** The metric's unit as the surface prints it ("dB", "ms"). */
  unit: string;
  className?: string;
}

export function TrendArrow({ trend, unit, className }: TrendArrowProps) {
  const { t } = useTranslation("dashboard");
  const [open, setOpen] = React.useState(false);
  if (!trend) return null;

  const tip = t("trend.tip", { delta: formatTrendDelta(trend.delta), unit });
  const label = `${t(`trend.${trend.verdict}`)}. ${tip}`;

  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <span
          role="img"
          tabIndex={0}
          aria-label={label}
          data-trend={trend.verdict}
          onPointerDown={(e) => {
            if (e.pointerType === "touch") {
              e.preventDefault();
              setOpen((o) => !o);
            }
          }}
          className={cn(
            "inline-flex size-5 shrink-0 items-center justify-center rounded-inline outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
            INK[trend.verdict],
            className,
          )}
        >
          <MaterialSymbol name={GLYPH[trend.direction]} size={16} />
        </span>
      </TooltipTrigger>
      <TooltipContent variant="info" side="top">
        <span className="tabular-nums">{tip}</span>
      </TooltipContent>
    </Tooltip>
  );
}
