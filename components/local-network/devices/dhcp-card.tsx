"use client";

import * as React from "react";
import { useCallback, useMemo, useState } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { CheckIcon, RefreshCcwIcon, ServerCrashIcon } from "lucide-react";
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
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { CardFoot } from "@/components/ui/card-foot";
import { Input } from "@/components/ui/input";
import { SaveButton } from "@/components/ui/save-button";
import {
  SEGMENTED,
  SegmentedField,
  type SegmentedOption,
} from "@/components/ui/segmented-field";
import { Skeleton } from "@/components/ui/skeleton";
import type { UseDhcpSettingsReturn } from "@/hooks/use-dhcp-settings";
import { resolveErrorMessage } from "@/lib/i18n/resolve-error";
import { staggerRowItem, staggerRows } from "@/lib/motion";
import { cn } from "@/lib/utils";

import { poolRange } from "./address";
import {
  CARD_DESC,
  CARD_PAD,
  CARD_SHELL,
  CARD_TITLE,
  CONDITION,
  FIELD,
  FIELD_INVALID,
  FOOT,
  SETTING,
  SKELETON,
} from "./shapes";

// =============================================================================
// DhcpCard — the LAN's DHCP server: on/off, address pool, lease time
// =============================================================================
// One card, one draft, one foot (DESIGN.md > Cards). The pool is entered as the
// router does it — a first offset and a count — and the address range those two
// produce is printed under the size row as you type, so the operator never has
// to do subnet arithmetic to know which addresses they are handing out.
//
// Turning the server OFF asks first: nothing drops at once, but every device
// that is not statically addressed loses its address when its lease runs out.
//
// Saving is refused while DNS failover holds unsaved DHCP changes on the router
// (`busy`); the foot says so instead of letting Apply fail.
// =============================================================================

const K = "devices.dhcp";

type OnOff = "on" | "off";

const renderCheckGlyph = (className: string) => (
  <CheckIcon size={SEGMENTED.GLYPH} className={className} aria-hidden="true" />
);

const ROW_CASCADE = { variants: staggerRows, initial: "hidden", animate: "visible" } as const;

/** The lease times offered. A device-side value outside the list is kept as an extra choice. */
const LEASE_CHOICES = ["1h", "2h", "12h", "1d"] as const;

interface Draft {
  enabled: boolean;
  start: string;
  limit: string;
  leasetime: string;
}

function isWhole(value: string): boolean {
  return /^[0-9]+$/.test(value);
}

function SettingRow({
  label,
  sub,
  subClassName,
  held = false,
  children,
}: {
  label: React.ReactNode;
  sub: React.ReactNode;
  subClassName?: string;
  held?: boolean;
  children: React.ReactNode;
}) {
  return (
    <motion.div variants={staggerRowItem} className={SETTING.ROW}>
      <div className={cn(SETTING.KEY, held && SETTING.HELD)}>
        <span className={SETTING.KEY_LINE}>{label}</span>
        <span className={subClassName ?? SETTING.KEY_SUB}>{sub}</span>
      </div>
      <div className={SETTING.CONTROL}>{children}</div>
    </motion.div>
  );
}

export interface DhcpCardProps {
  /** Shared with the devices card, which makes reservations through it. */
  dhcp: UseDhcpSettingsReturn;
}

export function DhcpCard({ dhcp }: DhcpCardProps) {
  const { t } = useTranslation("local-network");
  const { status, isLoading, isSaving, readFailed } = dhcp;
  const formId = React.useId();
  const startId = React.useId();
  const limitId = React.useId();

  const [edits, setEdits] = useState<Partial<Draft>>({});
  const [saved, setSaved] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);

  const baseline = useMemo<Draft | null>(
    () =>
      status === null
        ? null
        : {
            enabled: status.enabled,
            start: String(status.start),
            limit: String(status.limit),
            leasetime: status.leasetime,
          },
    [status],
  );
  const draft: Draft = { ...(baseline ?? { enabled: true, start: "", limit: "", leasetime: "2h" }), ...edits };

  const onOffOptions: SegmentedOption<OnOff>[] = [
    { value: "off", label: t("common:state.off") },
    { value: "on", label: t("common:state.on") },
  ];

  const leaseLabel = (value: string) => {
    const m = /^([0-9]+)([mhd]?)$/.exec(value);
    if (!m) return value;
    const unit = m[2] === "" ? "s" : m[2];
    return t(`${K}.lease_unit.${unit}`, { count: Number(m[1]) });
  };
  const leaseValues: string[] = LEASE_CHOICES.includes(
    draft.leasetime as (typeof LEASE_CHOICES)[number],
  )
    ? [...LEASE_CHOICES]
    : [...LEASE_CHOICES, draft.leasetime];
  const leaseOptions: SegmentedOption<string>[] = leaseValues.map((value) => ({
    value,
    label: leaseLabel(value),
    numeric: true,
  }));

  const maxEnd = status?.max_end ?? 254;
  const startNum = isWhole(draft.start) ? Number(draft.start) : NaN;
  const limitNum = isWhole(draft.limit) ? Number(draft.limit) : NaN;
  const startBad = !(startNum >= 1 && startNum <= maxEnd);
  const limitBad = !(limitNum >= 1) || (!startBad && startNum + limitNum - 1 > maxEnd);
  const range =
    status && !startBad && !limitBad
      ? poolRange(status.lan_ip, status.prefix, startNum, limitNum)
      : null;

  const isDirty =
    baseline !== null &&
    (draft.enabled !== baseline.enabled ||
      draft.start !== baseline.start ||
      draft.limit !== baseline.limit ||
      draft.leasetime !== baseline.leasetime);

  const blockedKey: string | null =
    status?.busy === true
      ? `${K}.blocked_busy`
      : isDirty && (startBad || limitBad)
        ? `${K}.blocked_pool`
        : null;
  const canApply = isDirty && blockedKey === null && !isSaving;
  const turningOff = baseline?.enabled === true && !draft.enabled;

  const markSaved = useCallback(() => {
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1800);
  }, []);

  const commit = useCallback(async () => {
    const result = await dhcp.save({
      enabled: draft.enabled,
      start: startNum,
      limit: limitNum,
      leasetime: draft.leasetime,
    });
    if (result.ok) {
      setEdits({});
      markSaved();
      toast.success(t(draft.enabled ? `${K}.toast_saved` : `${K}.toast_disabled`));
    } else if (result.code !== null || result.error !== null) {
      toast.error(resolveErrorMessage(t, result.code, result.error, t(`${K}.toast_save_failed`)));
    }
  }, [dhcp, draft.enabled, draft.leasetime, limitNum, markSaved, startNum, t]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canApply) {
      if (blockedKey !== null) toast.error(t(blockedKey));
      return;
    }
    if (turningOff) {
      setConfirmOff(true);
      return;
    }
    void commit();
  };

  const pending = isLoading && status === null;
  const failed = status === null && readFailed;
  const held = !draft.enabled;

  return (
    <Card className={CARD_SHELL}>
      <CardHeader className={CARD_PAD}>
        <CardTitle className={CARD_TITLE}>{t(`${K}.title`)}</CardTitle>
        <CardDescription className={CARD_DESC}>{t(`${K}.description`)}</CardDescription>
      </CardHeader>

      <CardContent className={CARD_PAD}>
        {pending ? (
          <div className={SETTING.GROUP} aria-hidden="true">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className={SETTING.ROW}>
                <div className="flex flex-col gap-1">
                  <Skeleton className={SKELETON.ROW_KEY} />
                  <Skeleton className={SKELETON.ROW_SUB} />
                </div>
                <Skeleton className={cn(SKELETON.PILL, "ml-auto w-40")} />
              </div>
            ))}
          </div>
        ) : failed ? (
          <div className={CONDITION.ROOT} role="alert">
            <span className={CONDITION.DISC} aria-hidden="true">
              <ServerCrashIcon className={CONDITION.GLYPH} />
            </span>
            <div className={CONDITION.TEXT}>
              <span className={CONDITION.TITLE}>{t(`${K}.error_title`)}</span>
              <span className={CONDITION.BODY}>{t(`${K}.error_body`)}</span>
            </div>
            <Button type="button" variant="ghost" className={CONDITION.ACTION} onClick={dhcp.refresh}>
              <RefreshCcwIcon className="size-4" aria-hidden="true" />
              {t("common:actions.retry")}
            </Button>
          </div>
        ) : (
          <form id={formId} onSubmit={handleSubmit}>
            <motion.div className={SETTING.GROUP} {...ROW_CASCADE}>
              <SettingRow
                label={t(`${K}.rows.enabled.label`)}
                sub={t(draft.enabled ? `${K}.rows.enabled.on` : `${K}.rows.enabled.off`)}
              >
                <SegmentedField
                  value={draft.enabled ? "on" : "off"}
                  onValueChange={(next) => setEdits((prev) => ({ ...prev, enabled: next === "on" }))}
                  options={onOffOptions}
                  ariaLabel={t(`${K}.rows.enabled.label`)}
                  disabled={isSaving}
                  breakpoint="never"
                  glyph={renderCheckGlyph}
                />
              </SettingRow>

              <SettingRow
                label={<label htmlFor={startId}>{t(`${K}.rows.start.label`)}</label>}
                sub={t(`${K}.rows.start.hint`, { max: maxEnd })}
                held={held}
              >
                <Input
                  host="container"
                  id={startId}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={maxEnd}
                  value={draft.start}
                  onChange={(event) => setEdits((prev) => ({ ...prev, start: event.target.value }))}
                  disabled={isSaving || held}
                  aria-invalid={startBad || undefined}
                  className={cn(FIELD, startBad && FIELD_INVALID)}
                />
              </SettingRow>

              <SettingRow
                label={<label htmlFor={limitId}>{t(`${K}.rows.limit.label`)}</label>}
                sub={
                  range === null
                    ? t(`${K}.rows.limit.out_of_range`, { max: maxEnd })
                    : `${range.first} – ${range.last}`
                }
                subClassName={range === null ? FOOT.BLOCKED : SETTING.KEY_RANGE}
                held={held}
              >
                <Input
                  host="container"
                  id={limitId}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={maxEnd}
                  value={draft.limit}
                  onChange={(event) => setEdits((prev) => ({ ...prev, limit: event.target.value }))}
                  disabled={isSaving || held}
                  aria-invalid={limitBad || undefined}
                  className={cn(FIELD, limitBad && FIELD_INVALID)}
                />
              </SettingRow>

              <SettingRow
                label={t(`${K}.rows.leasetime.label`)}
                sub={t(`${K}.rows.leasetime.hint`)}
                held={held}
              >
                <SegmentedField
                  value={draft.leasetime}
                  onValueChange={(next) => setEdits((prev) => ({ ...prev, leasetime: next }))}
                  options={leaseOptions}
                  ariaLabel={t(`${K}.rows.leasetime.label`)}
                  disabled={isSaving || held}
                  breakpoint="never"
                  glyph={renderCheckGlyph}
                />
              </SettingRow>
            </motion.div>
          </form>
        )}
      </CardContent>

      <CardFoot
        className={CARD_PAD}
        liveStatus={!pending}
        status={
          pending || failed ? null : blockedKey !== null && (isDirty || status?.busy) ? (
            <span className={FOOT.BLOCKED}>{t(blockedKey)}</span>
          ) : turningOff ? (
            <span className={FOOT.WARN}>{t(`${K}.foot.turning_off`)}</span>
          ) : isDirty ? (
            <span className={FOOT.NOTE}>{t(`${K}.foot.pending`)}</span>
          ) : null
        }
        actions={
          pending ? (
            <Skeleton className={SKELETON.ACTION} aria-hidden="true" />
          ) : failed ? null : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="action"
                onClick={() => setEdits({})}
                disabled={!isDirty || isSaving}
              >
                {t("common:actions.discard")}
              </Button>
              <SaveButton
                type="submit"
                form={formId}
                isSaving={isSaving}
                saved={saved}
                label={t("common:actions.apply")}
                disabled={!isDirty || isSaving}
                blockedReason={blockedKey === null ? null : t(blockedKey)}
                size="action"
              />
            </>
          )
        }
      />

      <AlertDialog open={confirmOff} onOpenChange={setConfirmOff}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(`${K}.confirm_off.title`)}</AlertDialogTitle>
            <AlertDialogDescription>{t(`${K}.confirm_off.body`)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common:actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                void commit();
              }}
            >
              {t(`${K}.confirm_off.action`)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

export default DhcpCard;
