"use client";

import * as React from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import type { UseDhcpSettingsReturn } from "@/hooks/use-dhcp-settings";
import { resolveErrorMessage } from "@/lib/i18n/resolve-error";
import { cn } from "@/lib/utils";
import type { LanClient } from "@/types/lan-clients";

import { inSubnet } from "./address";
import { FIELD_INVALID, FOOT, RESERVE } from "./shapes";

// =============================================================================
// ReserveDialog — give one device a fixed address (a DHCP reservation)
// =============================================================================
// Opened from a device row's menu. The address is prefilled with the one the
// device holds now (reserving that is the usual intent: "keep this one"), and
// the name with its own hostname when that is a valid DHCP name.
//
// The router answers with the reason when it refuses (address outside the LAN,
// the router's own, held by another device, reserved for another device), so
// the dialog checks only what it can know locally and leaves the rest to it.
// =============================================================================

const K = "devices.reserve";

/** A name dnsmasq accepts: letters, digits, inner hyphens, at most 63. */
function validName(name: string): boolean {
  return name === "" || /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(name);
}

/** A device's hostname, made into a valid DHCP name, or "" when it cannot be. */
function suggestedName(hostname: string): string {
  const cleaned = hostname.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
  return validName(cleaned) ? cleaned : "";
}

export interface ReserveDialogProps {
  device: LanClient | null;
  /** The display name used in the title and toasts. */
  displayName: string;
  dhcp: UseDhcpSettingsReturn;
  onOpenChange: (open: boolean) => void;
  /** Called after a reservation changed, so the device list re-reads. */
  onChanged: () => void;
}

export function ReserveDialog(props: ReserveDialogProps) {
  // Keyed by MAC so each opening starts from that device's values.
  return props.device === null ? (
    <Dialog open={false} onOpenChange={props.onOpenChange} />
  ) : (
    <ReserveDialogBody key={props.device.mac} {...props} device={props.device} />
  );
}

function ReserveDialogBody({
  device,
  displayName,
  dhcp,
  onOpenChange,
  onChanged,
}: ReserveDialogProps & { device: LanClient }) {
  const { t } = useTranslation("local-network");
  const ipId = React.useId();
  const nameId = React.useId();
  const [ip, setIp] = useState(device.reserved_ip ?? device.ip);
  const [name, setName] = useState(
    dhcp.status?.reservations.find((r) => r.mac === device.mac)?.name ??
      suggestedName(device.hostname),
  );
  const [action, setAction] = useState<"save" | "remove" | null>(null);

  const status = dhcp.status;
  const ipBad = status !== null && !inSubnet(status.lan_ip, status.prefix, ip.trim());
  const nameBad = !validName(name.trim());
  const busy = status?.busy === true;
  const reserved = device.reserved_ip !== null;
  const unchanged = reserved && ip.trim() === device.reserved_ip &&
    name.trim() === (status?.reservations.find((r) => r.mac === device.mac)?.name ?? "");
  const blockedKey = busy ? `${K}.blocked_busy` : ipBad ? `${K}.ip_invalid` : nameBad ? `${K}.name_invalid` : null;

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (blockedKey !== null || unchanged || action !== null) return;
    setAction("save");
    const result = await dhcp.reserve(device.mac, ip.trim(), name.trim());
    setAction(null);
    if (result.ok) {
      toast.success(t(`${K}.toast_saved`, { name: displayName, ip: ip.trim() }));
      onChanged();
      onOpenChange(false);
    } else if (result.code !== null || result.error !== null) {
      toast.error(resolveErrorMessage(t, result.code, result.error, t(`${K}.toast_failed`, { name: displayName })));
    }
  };

  const handleRemove = async () => {
    if (action !== null) return;
    setAction("remove");
    const result = await dhcp.unreserve(device.mac);
    setAction(null);
    if (result.ok) {
      toast.success(t(`${K}.toast_removed`, { name: displayName }));
      onChanged();
      onOpenChange(false);
    } else if (result.code !== null || result.error !== null) {
      toast.error(resolveErrorMessage(t, result.code, result.error, t(`${K}.toast_remove_failed`, { name: displayName })));
    }
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={handleSave} className="flex flex-col gap-5">
          <DialogHeader>
            <DialogTitle>{t(reserved ? `${K}.title_edit` : `${K}.title`, { name: displayName })}</DialogTitle>
            <DialogDescription>{t(`${K}.description`)}</DialogDescription>
          </DialogHeader>

          <div className={RESERVE.FIELDS}>
            <div className={RESERVE.FIELD}>
              <Label htmlFor={ipId}>{t(`${K}.ip_label`)}</Label>
              <Input
                id={ipId}
                value={ip}
                onChange={(event) => setIp(event.target.value)}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={ipBad || undefined}
                className={cn(RESERVE.INPUT_MONO, ipBad && FIELD_INVALID)}
                disabled={action !== null}
              />
              <span className={ipBad ? FOOT.BLOCKED : RESERVE.HINT}>
                {ipBad ? t(`${K}.ip_invalid`) : t(`${K}.ip_hint`, { mac: device.mac })}
              </span>
            </div>
            <div className={RESERVE.FIELD}>
              <Label htmlFor={nameId}>{t(`${K}.name_label`)}</Label>
              <Input
                id={nameId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={nameBad || undefined}
                className={cn(nameBad && FIELD_INVALID)}
                disabled={action !== null}
              />
              <span className={nameBad ? FOOT.BLOCKED : RESERVE.HINT}>
                {nameBad ? t(`${K}.name_invalid`) : t(`${K}.name_hint`)}
              </span>
            </div>
          </div>

          {busy ? <p className={FOOT.BLOCKED}>{t(`${K}.blocked_busy`)}</p> : null}

          <DialogFooter className={RESERVE.FOOTER}>
            {reserved ? (
              <Button
                type="button"
                variant="tonal-destructive"
                className="sm:mr-auto"
                onClick={() => {
                  void handleRemove();
                }}
                disabled={action !== null || busy}
              >
                {action === "remove" ? <Spinner className="size-4" /> : null}
                {t(`${K}.remove`)}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={action !== null}>
              {t("common:actions.cancel")}
            </Button>
            <Button type="submit" disabled={blockedKey !== null || unchanged || action !== null}>
              {action === "save" ? <Spinner className="size-4" /> : null}
              {t(`${K}.save`)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default ReserveDialog;
