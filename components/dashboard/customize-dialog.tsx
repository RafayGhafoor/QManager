"use client";

import React from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import { useDashboardLayout } from "@/hooks/use-dashboard-layout";
import {
  isDefaultLayout,
  moveCard,
  visibleOrder,
  type DashboardCardId,
} from "@/lib/dashboard-layout";
import { cn } from "@/lib/utils";

import { CUSTOMIZE } from "./shapes-v4";

// =============================================================================
// Customize — which cards the dashboard shows, and in what order
// =============================================================================
// An icon-and-label button in the page header opens a dialog listing every card:
// an eye toggle and move up / move down. Everything is a plain button, so the
// whole dialog is keyboard-operable; after a move, focus returns to the same
// direction on the card's new row (or the opposite one when it reached an end),
// and a polite live region says where the card landed.
//
// Hide, show and reorder are instant, per-browser preferences with the page
// changing behind the dialog as the confirmation, so they do not toast. Reset
// to default is the one multi-card action, and it toasts.
// =============================================================================

const RESET_TOAST_ID = "dashboard-layout-reset";

export function CustomizeDialog() {
  const { t } = useTranslation("dashboard");
  const { layout, setHidden, move, reset } = useDashboardLayout();
  const listRef = React.useRef<HTMLUListElement>(null);
  const [announcement, setAnnouncement] = React.useState("");
  // Which control to focus once the list has re-rendered in its new order.
  const [refocus, setRefocus] = React.useState<{
    id: DashboardCardId;
    step: -1 | 1;
  } | null>(null);

  React.useEffect(() => {
    if (!refocus) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-card="${refocus.id}"]`,
    );
    const wanted = row?.querySelector<HTMLButtonElement>(
      `[data-move="${refocus.step}"]:not(:disabled)`,
    );
    const other = row?.querySelector<HTMLButtonElement>(
      `[data-move="${-refocus.step}"]:not(:disabled)`,
    );
    (wanted ?? other)?.focus();
    setRefocus(null);
  }, [refocus, layout]);

  const handleMove = (id: DashboardCardId, step: -1 | 1) => {
    move(id, step);
    const next = moveCard(layout, id, step);
    const shown = visibleOrder(next);
    const at = shown.indexOf(id);
    if (at !== -1) {
      setAnnouncement(
        t("customize.moved", {
          name: t(`customize.cards.${id}`),
          position: at + 1,
          total: shown.length,
        }),
      );
    }
    setRefocus({ id, step });
  };

  const handleReset = () => {
    reset();
    setAnnouncement("");
    toast.success(t("customize.toast_reset"), { id: RESET_TOAST_ID });
  };

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="tonal-neutral" size="action">
          <MaterialSymbol name="tune" size={18} />
          {t("customize.button")}
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={false} className={CUSTOMIZE.CONTENT}>
        <DialogHeader className="text-left">
          <DialogTitle className="text-base font-semibold">
            {t("customize.title")}
          </DialogTitle>
          <DialogDescription className="text-sm text-on-surface-variant text-pretty">
            {t("customize.description")}
          </DialogDescription>
        </DialogHeader>

        <ul ref={listRef} className={CUSTOMIZE.LIST}>
          {layout.order.map((id) => {
            const hidden = layout.hidden.includes(id);
            const name = t(`customize.cards.${id}`);
            const atTop = moveCard(layout, id, -1) === layout;
            const atBottom = moveCard(layout, id, 1) === layout;
            return (
              <li
                key={id}
                data-card={id}
                className={cn(CUSTOMIZE.ROW, hidden && "text-on-surface-variant")}
              >
                <span className={CUSTOMIZE.NAME}>{name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-move="-1"
                  disabled={hidden || atTop}
                  aria-label={t("customize.move_up", { name })}
                  onClick={() => handleMove(id, -1)}
                >
                  <MaterialSymbol name="arrow_upward" size={18} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-move="1"
                  disabled={hidden || atBottom}
                  aria-label={t("customize.move_down", { name })}
                  onClick={() => handleMove(id, 1)}
                >
                  <MaterialSymbol name="arrow_downward" size={18} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t(hidden ? "customize.show" : "customize.hide", { name })}
                  onClick={() => setHidden(id, !hidden)}
                >
                  <MaterialSymbol
                    name={hidden ? "visibility_off" : "visibility"}
                    size={18}
                    filled={!hidden}
                  />
                </Button>
              </li>
            );
          })}
        </ul>

        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>

        <DialogFooter className="flex-row items-center justify-between gap-2 sm:justify-between">
          <Button
            type="button"
            variant="tonal-neutral"
            disabled={isDefaultLayout(layout)}
            onClick={handleReset}
          >
            <MaterialSymbol name="restart_alt" size={18} />
            {t("customize.reset")}
          </Button>
          <DialogClose asChild>
            <Button type="button">{t("customize.done")}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
