"use client";

import * as React from "react";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  BanIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  EllipsisIcon,
  LaptopIcon,
  PinIcon,
  RefreshCcwIcon,
  ServerCrashIcon,
  TriangleAlertIcon,
  UsersIcon,
} from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { UseDhcpSettingsReturn } from "@/hooks/use-dhcp-settings";
import type { UseLanClientsReturn } from "@/hooks/use-lan-clients";
import { resolveErrorMessage } from "@/lib/i18n/resolve-error";
import type { LanClient } from "@/types/lan-clients";

import { ipSortKey } from "./address";
import { ReserveDialog } from "./reserve-dialog";
import {
  CARD_DESC,
  CARD_PAD,
  CARD_SHELL,
  CARD_TITLE,
  CONDITION,
  DEVICE,
  FOOT,
  SKELETON,
} from "./shapes";
import { shortVendor } from "./vendor";

// =============================================================================
// DevicesCard — who is on the LAN, and an internet block per device
// =============================================================================
// Grouped Online / Offline (DESIGN.md: fix a hard-to-scan list by grouping),
// each group sorted by address so a device keeps its place between polls.
//
// A block is INTERNET ONLY: the device keeps its address and can still reach
// the router and other LAN devices. Block asks first (it cuts someone off);
// Unblock does not (it only restores). The device this page is open on has no
// Block button — the router refuses that too — and says why with a chip.
//
// A blocked device stays listed while offline, so it can always be unblocked.
//
// Under the name: the manufacturer (from the MAC's vendor prefix, looked up by
// the router and cached) or "Private address" for a randomised MAC, which has
// no manufacturer. A device with no hostname is titled by its manufacturer.
//
// The row menu (⋯) holds the address reservation: reserve, change, remove. A
// reservation is a fact about the device, so it shows as an info chip; when the
// device still holds a different address, the lease note says the reserved one
// applies when it reconnects.
// =============================================================================

const K = "devices.list";

function remainingLease(expires: number | null, now: number, t: TFunction<"local-network">) {
  if (expires === null) return null;
  const s = Math.max(0, expires - now);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h >= 24) return t(`${K}.lease_days`, { count: Math.floor(h / 24) });
  if (h > 0) return t(`${K}.lease_hours`, { h, m });
  return t(`${K}.lease_minutes`, { count: Math.max(1, m) });
}

function byAddress(a: LanClient, b: LanClient) {
  return ipSortKey(a.ip) - ipSortKey(b.ip) || a.mac.localeCompare(b.mac);
}

export interface DevicesCardProps {
  clients: UseLanClientsReturn;
  dhcp: UseDhcpSettingsReturn;
}

export function DevicesCard({ clients, dhcp }: DevicesCardProps) {
  const { t } = useTranslation("local-network");
  const { status, isLoading, readFailed, pendingMac, setBlocked, refresh } = clients;
  const [confirm, setConfirm] = useState<LanClient | null>(null);
  const [reserving, setReserving] = useState<LanClient | null>(null);

  /** The row title: hostname, else "<Brand> device", else null (unnamed). */
  const titleOf = useCallback(
    (device: LanClient) =>
      device.hostname ||
      (device.vendor ? t(`${K}.vendor_device`, { vendor: shortVendor(device.vendor) }) : null),
    [t],
  );
  const nameOf = useCallback(
    (device: LanClient) => titleOf(device) || device.ip || device.mac,
    [titleOf],
  );

  const groups = useMemo(() => {
    const devices = status?.devices ?? [];
    return [
      { key: "online", items: devices.filter((d) => d.online).sort(byAddress) },
      { key: "offline", items: devices.filter((d) => !d.online).sort(byAddress) },
    ].filter((group) => group.items.length > 0);
  }, [status]);

  const apply = useCallback(
    async (device: LanClient, blocked: boolean) => {
      const result = await setBlocked(device.mac, blocked);
      const name = nameOf(device);
      if (result.ok) {
        toast.success(t(blocked ? `${K}.toast_blocked` : `${K}.toast_unblocked`, { name }));
      } else if (result.code !== null || result.error !== null) {
        toast.error(
          resolveErrorMessage(
            t,
            result.code,
            result.error,
            t(blocked ? `${K}.toast_block_failed` : `${K}.toast_unblock_failed`, { name }),
          ),
        );
      }
    },
    [nameOf, setBlocked, t],
  );

  const pending = isLoading && status === null;
  const failed = status === null && readFailed;
  const blockedCount = status?.devices.filter((d) => d.blocked).length ?? 0;
  const notEnforced = status !== null && blockedCount > 0 && !status.block_active;

  return (
    <Card className={CARD_SHELL}>
      <CardHeader className={CARD_PAD}>
        <CardTitle className={CARD_TITLE}>{t(`${K}.title`)}</CardTitle>
        <CardDescription className={CARD_DESC}>{t(`${K}.description`)}</CardDescription>
      </CardHeader>

      <CardContent className={CARD_PAD}>
        {pending ? (
          <div className={DEVICE.LIST} aria-hidden="true">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className={DEVICE.ROW}>
                <div className={DEVICE.ID}>
                  <Skeleton className={SKELETON.DEVICE_NAME} />
                  <Skeleton className={SKELETON.DEVICE_MAC} />
                </div>
                <div className={DEVICE.ACTION}>
                  <Skeleton className={SKELETON.DEVICE_BUTTON} />
                </div>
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
            <Button type="button" variant="ghost" className={CONDITION.ACTION} onClick={refresh}>
              <RefreshCcwIcon className="size-4" aria-hidden="true" />
              {t("common:actions.retry")}
            </Button>
          </div>
        ) : groups.length === 0 ? (
          <div className={CONDITION.ROOT}>
            <span className={CONDITION.DISC} aria-hidden="true">
              <UsersIcon className={CONDITION.GLYPH} />
            </span>
            <div className={CONDITION.TEXT}>
              <span className={CONDITION.TITLE}>{t(`${K}.empty_title`)}</span>
              <span className={CONDITION.BODY}>{t(`${K}.empty_body`)}</span>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            {notEnforced ? (
              <p className={`${FOOT.WARN} inline-flex items-center gap-1.5`} role="status">
                <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
                {t(`${K}.not_enforced`)}
              </p>
            ) : null}
            {groups.map((group) => (
              <section key={group.key} className={DEVICE.GROUP} aria-label={t(`${K}.group.${group.key}`)}>
                <h3 className={DEVICE.GROUP_LABEL}>
                  {t(`${K}.group.${group.key}`)} · {group.items.length}
                </h3>
                <ul className={DEVICE.LIST}>
                  {group.items.map((device) => {
                    const busy = pendingMac === device.mac;
                    const lease = remainingLease(device.lease_expires, status?.now ?? 0, t);
                    const title = titleOf(device);
                    const pendingAddress =
                      device.reserved_ip !== null && device.ip !== "" && device.reserved_ip !== device.ip;
                    return (
                      <li key={device.mac} className={DEVICE.ROW}>
                        <div className={DEVICE.ID}>
                          <span className={title ? DEVICE.NAME : DEVICE.NAME_UNKNOWN}>
                            {title || t(`${K}.unnamed`)}
                          </span>
                          <span className={DEVICE.SUB}>
                            {device.vendor ? (
                              <span className={DEVICE.VENDOR} title={device.vendor}>
                                {shortVendor(device.vendor)} ·
                              </span>
                            ) : device.private_mac ? (
                              <span className={DEVICE.VENDOR}>{t(`${K}.private_mac`)} ·</span>
                            ) : null}
                            <span className={DEVICE.MAC}>{device.mac}</span>
                          </span>
                        </div>

                        <span className={DEVICE.IP}>{device.ip || "—"}</span>

                        <div className={DEVICE.CHIPS}>
                          {device.online ? (
                            <Badge variant="success">
                              <CircleCheckIcon className="size-3" aria-hidden="true" />
                              {t(`${K}.chip.online`)}
                            </Badge>
                          ) : (
                            <Badge variant="muted">
                              <CircleDashedIcon className="size-3" aria-hidden="true" />
                              {t(`${K}.chip.offline`)}
                            </Badge>
                          )}
                          {device.blocked ? (
                            <Badge variant="warning">
                              <BanIcon className="size-3" aria-hidden="true" />
                              {t(`${K}.chip.blocked`)}
                            </Badge>
                          ) : null}
                          {device.reserved_ip !== null ? (
                            <Badge variant="info">
                              <PinIcon className="size-3" aria-hidden="true" />
                              {t(`${K}.chip.reserved`)}
                            </Badge>
                          ) : null}
                          {device.self ? (
                            <Badge variant="info">
                              <LaptopIcon className="size-3" aria-hidden="true" />
                              {t(`${K}.chip.self`)}
                            </Badge>
                          ) : null}
                          {pendingAddress ? (
                            <span className={DEVICE.LEASE}>
                              {t(`${K}.reserved_pending`, { ip: device.reserved_ip })}
                            </span>
                          ) : lease !== null ? (
                            <span className={DEVICE.LEASE}>{lease}</span>
                          ) : null}
                        </div>

                        <div className={DEVICE.ACTION}>
                          {device.blocked ? (
                            <Button
                              type="button"
                              variant="tonal-neutral"
                              size="sm"
                              disabled={busy || pendingMac !== null}
                              onClick={() => {
                                void apply(device, false);
                              }}
                            >
                              {busy ? <Spinner className="size-3.5" /> : null}
                              {t(`${K}.unblock`)}
                            </Button>
                          ) : device.self ? null : (
                            <Button
                              type="button"
                              variant="tonal-destructive"
                              size="sm"
                              disabled={busy || pendingMac !== null}
                              onClick={() => setConfirm(device)}
                              aria-label={t(`${K}.block_aria`, { name: nameOf(device) })}
                            >
                              {busy ? <Spinner className="size-3.5" /> : null}
                              {t(`${K}.block`)}
                            </Button>
                          )}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t(`${K}.menu_aria`, { name: nameOf(device) })}
                              >
                                <EllipsisIcon className="size-4" aria-hidden="true" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onClick={() => setReserving(device)}>
                                <PinIcon className="size-4" aria-hidden="true" />
                                {t(device.reserved_ip !== null ? `${K}.menu_change_reservation` : `${K}.menu_reserve`)}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </CardContent>

      <ReserveDialog
        device={reserving}
        displayName={reserving ? nameOf(reserving) : ""}
        dhcp={dhcp}
        onOpenChange={(open) => !open && setReserving(null)}
        onChanged={refresh}
      />

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(`${K}.confirm.title`, { name: confirm ? nameOf(confirm) : "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t(`${K}.confirm.body`)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common:actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirm) void apply(confirm, true);
                setConfirm(null);
              }}
            >
              {t(`${K}.confirm.action`)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

export default DevicesCard;
