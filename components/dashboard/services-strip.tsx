"use client";

import React from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";

import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  MaterialSymbol,
  type MaterialSymbolName,
} from "@/components/ui/material-symbol";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useServices } from "@/hooks/use-services";
import type { ServiceHealth, ServiceId, ServiceState } from "@/types/services";
import { cn } from "@/lib/utils";

import { TAG_HEIGHT } from "./shapes";
import { SERVICES } from "./shapes-v4";

// =============================================================================
// Services — one chip per optional service this unit runs
// =============================================================================
// A compact strip, not a card of rows: the question is "is everything that
// should be up, up?", answered by glyph and tone. `data_call` (the mobile data
// connection) is always listed; the others appear only where the unit has them,
// so most boxes show two or three chips.
//
//   ok       running AND observed         success + check
//   down     should be up and is not      destructive + cancel
//   off      switched off on purpose      muted + do-not-disturb
//   unknown  evidence unreadable          warning + help   (NOT "down")
//
// The state word and any detail sit in the tooltip and in text for screen
// readers; the chip itself carries the glyph, so colour is never the only
// channel. A chip is a link when the service has a settings page.
//
// Hidden ENTIRELY when the endpoint is unavailable or lists nothing: an absent
// strip is honest, a strip of unknowns would be noise. Loading shows chip-shaped
// placeholders at the strip's own height.
// =============================================================================

const STATE_VARIANT: Record<ServiceState, BadgeVariant> = {
  ok: "success",
  down: "destructive",
  off: "muted",
  unknown: "warning",
};

const STATE_GLYPH: Record<ServiceState, MaterialSymbolName> = {
  ok: "check_circle",
  down: "cancel",
  off: "do_not_disturb_on",
  unknown: "help",
};

/** Where the service is configured, when it has a page. */
const SERVICE_HREF: Partial<Record<ServiceId, string>> = {
  smartdns: "/local-network/smartdns/",
  video_optimizer: "/local-network/traffic-engine/",
  data_call: "/cellular/settings/apn-management/",
};

/** Machine words the backend uses for detail, in plain language. */
const DETAIL_KEYS: Record<string, string> = {
  no_cm: "services.detail_no_cm",
  no_route: "services.detail_no_route",
};

function Chip({ service }: { service: ServiceHealth }) {
  const { t } = useTranslation("dashboard");
  const { id, state, detail } = service;
  const href = SERVICE_HREF[id];
  const label = t(`services.name.${id}`);
  const stateWord = t(`services.state.${state}`);
  const detailKey = DETAIL_KEYS[detail];
  const detailText = detail ? (detailKey ? t(detailKey) : detail) : null;

  const content = (
    <>
      <MaterialSymbol name={STATE_GLYPH[state]} size={12} filled />
      {label}
      <span className="sr-only">{`: ${stateWord}`}</span>
    </>
  );
  const cls = "px-3 py-1.5";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {href ? (
          <Badge variant={STATE_VARIANT[state]} className={cls} asChild>
            <Link href={href}>{content}</Link>
          </Badge>
        ) : (
          <Badge variant={STATE_VARIANT[state]} className={cls} tabIndex={0}>
            {content}
          </Badge>
        )}
      </TooltipTrigger>
      <TooltipContent side="top">
        <span className="font-semibold">{stateWord}</span>
        {detailText ? (
          <span className={cn("ms-1.5 opacity-80", !detailKey && "font-mono")}>
            {detailText}
          </span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}

export function ServicesStrip() {
  const { t } = useTranslation("dashboard");
  const { data, isLoading } = useServices();

  if (!isLoading && (!data || data.length === 0)) return null;

  return (
    <Card className={SERVICES.CARD} data-slot="card" aria-label={t("services.title")}>
      <div className={SERVICES.ROW}>
        <span className={SERVICES.LABEL}>{t("services.title")}</span>
        <div className={SERVICES.CHIPS}>
          {isLoading || !data
            ? Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className={cn(TAG_HEIGHT, "w-24 rounded-pill")} />
              ))
            : data.map((s) => <Chip key={s.id} service={s} />)}
        </div>
      </div>
    </Card>
  );
}

export default ServicesStrip;
