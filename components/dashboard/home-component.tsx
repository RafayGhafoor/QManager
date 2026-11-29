"use client";

import React from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { staggerContainer, staggerItem } from "@/lib/motion";
import { Banner } from "@/components/ui/banner";
import { useModemStatus } from "@/hooks/use-modem-status";
import { useRadioDetails } from "@/hooks/use-radio-details";
import { useConnectionStatus } from "@/lib/reboot/connection";
import { useDashboardLayout } from "@/hooks/use-dashboard-layout";
import { useDashboardTrends } from "@/hooks/use-dashboard-trends";
import {
  groupBands,
  visibleOrder,
  type DashboardCardId,
} from "@/lib/dashboard-layout";
import { BAND, PAGE_GRID } from "./shapes";
import { TRIO_BAND } from "./shapes-v4";
import { CustomizeDialog } from "./customize-dialog";
import { GlanceStrip } from "./glance-strip";
import { DashboardPageHeader } from "./page-header";
import { DashboardStatusRail } from "./status-rail";
import NetworkStatusComponent from "./network-status";
import DeviceStatus from "./device-status";
import { SignalStatusCard } from "./signal-status-card";
import { buildSignalRows, useLiveLteOverlay, withTrends } from "./signal-rows";
import CarrierAggregationComponent from "./carrier-aggregation";
import { SignalHistoryComponent } from "./signal-history";
import RecentActivitiesComponent from "./recent-activities";
import DeviceMetricsComponent from "./device-metrics";
import ConnectionQualityComponent from "./connection-quality";
import { LimitingSpeedCard } from "./limiting-speed-card";
import { ServicesStrip } from "./services-strip";
import { StorageNotice } from "./storage-notice";
import { TimezoneBanner } from "./timezone-banner";

const DEFAULT_POLL_MS = 2000;
const POLL_BUFFER_MS = 250; // Small lag past each daemon write to avoid catching a half-written cache

const HomeComponent = () => {
  const { t } = useTranslation("dashboard");
  const [pollInterval, setPollInterval] = React.useState<number>(DEFAULT_POLL_MS);
  const { data, isLoading, isStale, receivedAtMs, error } = useModemStatus({
    pollInterval,
  });
  // Which cards show, and in what order: a per-browser preference. A hidden card
  // is not mounted, so it reads nothing; the hooks that serve one card's data
  // below are gated on that card being on the page too.
  const { layout } = useDashboardLayout();
  const shown = visibleOrder(layout);
  const has = (id: DashboardCardId) => shown.includes(id);
  // Timing advance is off the poller on this backend: fetch it on demand while
  // the page is mounted (the hook stops on unmount). Ledger U4.10 deviation.
  const { lteTa: liveLteTa, nrTa: liveNrTa } = useRadioDetails({
    enabled: has("device-metrics"),
  });
  // Once a sustained outage escalates to "reconnecting", the global banner in
  // app-layout owns the outage; suppress this page-level one so they don't stack.
  const { reconnecting } = useConnectionStatus();

  // Tie poll cadence to the ping daemon's write interval (Connection Sensitivity).
  // history_interval_sec comes straight from the active profile, so this adapts
  // automatically when the user changes Sensitivity in System Settings.
  const daemonIntervalSec = data?.connectivity?.history_interval_sec;
  React.useEffect(() => {
    if (!daemonIntervalSec || daemonIntervalSec <= 0) return;
    const next = daemonIntervalSec * 1000 + POLL_BUFFER_MS;
    setPollInterval((prev) => (prev === next ? prev : next));
  }, [daemonIntervalSec]);

  const networkType = data?.network?.type ?? "";
  // LTE RSRP / RSRQ / RSSI / SINR at 1 Hz while the LTE card is shown and the live
  // sample is on the same cell; otherwise the 2 s snapshot stands.
  const liveLte = useLiveLteOverlay(
    data?.lte ?? null,
    has("signal") && !isLoading && !!data?.lte && networkType !== "5G-SA",
  );
  const carrierComponents = data?.network?.carrier_components ?? [];

  // 15 min against the 45 before, for the arrows beside RSRP, SINR and latency.
  // The phone glance reads the same trends, so it asks for them on a narrow page
  // even when the cards that also carry them are hidden.
  const trends = useDashboardTrends({
    signal: true,
    latency: true,
    lteArfcn: data?.lte?.earfcn ?? null,
    nrArfcn: data?.nr?.arfcn ?? null,
  });

  const modemReachable = data?.modem_reachable ?? false;

  // One block per card id. Each is the cascade child (or children) the card was
  // before this layer existed; the band that carries it is chosen below from the
  // saved order. `data-card-id` is the card's stable address.
  const blocks: Record<DashboardCardId, React.ReactNode> = {
    network: (
      <motion.div variants={staggerItem} data-card-id="network">
        <NetworkStatusComponent
          data={data?.network ?? null}
          modemReachable={modemReachable}
          isLoading={isLoading}
        />
      </motion.div>
    ),

    signal: (
      <motion.div
        className={BAND.CARRIERS}
        variants={staggerContainer}
        data-card-id="signal"
      >
        {/* LTE PCC: shown in LTE and NSA modes; spans the row when it is the
            only carrier card (LTE-only, i.e. no NR leg beside it). */}
        {networkType !== "5G-SA" && (
          <motion.div
            variants={staggerItem}
            className={cn(
              BAND.STRETCH,
              networkType === "LTE" && "@3xl/main:col-span-2",
            )}
          >
            <SignalStatusCard
              family="lte"
              isLoading={isLoading}
              {...withTrends(
                buildSignalRows("lte", data?.lte ?? null, t, liveLte),
                trends.lte,
              )}
            />
          </motion.div>
        )}

        {/* NR PCC: shown in SA and NSA modes; spans the row when it is the only
            carrier card (5G-SA, i.e. no LTE leg beside it). */}
        {networkType !== "LTE" && (
          <motion.div
            variants={staggerItem}
            className={cn(
              BAND.STRETCH,
              networkType === "5G-SA" && "@3xl/main:col-span-2",
            )}
          >
            <SignalStatusCard
              family="nr"
              isLoading={isLoading}
              {...withTrends(buildSignalRows("nr", data?.nr ?? null, t), trends.nr)}
            />
          </motion.div>
        )}
      </motion.div>
    ),

    "device-info": (
      <DeviceStatus
        data={data?.device ?? null}
        isLoading={isLoading}
        modemReachable={modemReachable}
      />
    ),

    // Carrier Aggregation is full width because the proportional chain is the
    // point, and a chain squeezed into a 3/5 column stops being readable at the
    // narrow end.
    "carrier-aggregation": (
      <CarrierAggregationComponent
        carriers={carrierComponents}
        networkType={networkType}
        isLoading={isLoading}
        isStale={isStale}
        receivedAtMs={receivedAtMs}
      />
    ),

    "limiting-speed": (
      <LimitingSpeedCard
        status={data}
        isLoading={isLoading}
        modemReachable={modemReachable}
      />
    ),

    "device-metrics": (
      <DeviceMetricsComponent
        deviceData={data?.device ?? null}
        lteData={data?.lte ?? null}
        nrData={data?.nr ?? null}
        isLoading={isLoading}
        modemReachable={modemReachable}
        liveLteTa={liveLteTa}
        liveNrTa={liveNrTa}
      />
    ),

    "connection-quality": (
      <ConnectionQualityComponent
        connectivity={data?.connectivity ?? null}
        isLoading={isLoading}
        modemReachable={modemReachable}
        latencyTrend={trends.latency}
      />
    ),

    "recent-activities": <RecentActivitiesComponent />,

    // `empty:hidden` on the cell: the strip renders nothing when the endpoint is
    // unavailable, and an empty grid cell would still pay a 24px gap.
    services: <ServicesStrip />,

    "signal-history": <SignalHistoryComponent />,
  };

  const bands = groupBands(shown);

  return (
    // ONE cascade owns the page.
    //
    // This was five independent containers, each declaring its own
    // initial/animate and so each starting its own clock on mount. Five clocks
    // that begin together are not one choreography; they are five cards arriving
    // at once in three different rhythms.
    //
    // Now: one container, each band a direct child, 120ms apart. The tail lands
    // well inside the poller's measured ~3.7-4.0s cycle, so the entrance is
    // finished long before the first data swap can compete with it. Every nested
    // container below keeps its `variants` and declares NO initial/animate of its
    // own — that is what keeps it on this clock.
    <motion.div
      className={PAGE_GRID}
      variants={staggerContainer}
      initial="hidden"
      animate="visible"
      aria-live="polite"
      aria-atomic="false"
    >
      {error && !isLoading && !reconnecting && (
        <Banner
          role="stale"
          title={t("alert.modem_unreachable")}
          className={BAND.FULL}
        />
      )}

      {/* Beat 1 — the page heading, the Radio / Internet / Stale rail that rides
          in its slot, and the Customize control. The rail is built HERE rather
          than inside a card because the three chips answer "is the whole thing
          up?", which is a question about the route. */}
      <motion.div className={BAND.FULL} variants={staggerItem}>
        <DashboardPageHeader
          rail={
            <DashboardStatusRail
              data={data?.network ?? null}
              connectivity={data?.connectivity ?? null}
              modemReachable={modemReachable}
              isLoading={isLoading}
              isStale={isStale}
            />
          }
          actions={<CustomizeDialog />}
        />
      </motion.div>

      {/* Notices: each renders nothing unless its condition holds, and each is a
          direct grid child (like the stale banner above) rather than a cascade
          beat, because a banner owns its own entrance. */}
      <StorageNotice className={BAND.FULL} />
      <TimezoneBanner className={BAND.FULL} />

      {/* The phone glance: network, live speed, RSRP / SINR and latency, ahead of
          everything else on a narrow container; absent on a wide one. */}
      <GlanceStrip
        data={data}
        isLoading={isLoading}
        isStale={isStale}
        modemReachable={modemReachable}
        trends={trends}
      />

      {bands.map((band) => {
        switch (band.kind) {
          case "hero": {
            const side = band.ids.includes("device-info");
            const main = band.ids.filter((id) => id !== "device-info");
            const sideFirst =
              side && main.length > 0 && band.ids.indexOf("device-info") < band.ids.indexOf(main[0]);
            return (
              // A nested grid with the SAME five columns and gutter as the page
              // grid. Left column: network, then the carrier pair; right column:
              // Device Information. With a column absent the other takes the row.
              <motion.div
                key={band.ids.join("+")}
                className={BAND.TOP}
                variants={staggerContainer}
              >
                {main.length > 0 ? (
                  <motion.div
                    className={cn(
                      BAND.HERO_COL,
                      !side && "@4xl/main:col-span-5",
                      main.length === 1 && "@4xl/main:grid-rows-1",
                    )}
                    variants={staggerContainer}
                  >
                    {main.map((id) => (
                      <React.Fragment key={id}>{blocks[id]}</React.Fragment>
                    ))}
                  </motion.div>
                ) : null}
                {side ? (
                  <motion.div
                    className={cn(
                      BAND.SIDE_COL,
                      main.length === 0 && "@4xl/main:col-span-5",
                      sideFirst && "order-first",
                    )}
                    variants={staggerItem}
                    data-card-id="device-info"
                  >
                    {blocks["device-info"]}
                  </motion.div>
                ) : null}
              </motion.div>
            );
          }

          case "trio": {
            const n = Math.min(band.ids.length, 3) as 1 | 2 | 3;
            return (
              <motion.div
                key={band.ids.join("+")}
                className={TRIO_BAND[n]}
                variants={staggerContainer}
              >
                {band.ids.map((id) => (
                  <motion.div
                    key={id}
                    variants={staggerItem}
                    className={BAND.STRETCH}
                    data-card-id={id}
                  >
                    {blocks[id]}
                  </motion.div>
                ))}
              </motion.div>
            );
          }

          default: {
            const id = band.ids[0];
            return (
              <motion.div
                key={id}
                className={cn(BAND.FULL, id === "services" && "empty:hidden")}
                variants={id === "carrier-aggregation" ? staggerContainer : staggerItem}
                data-card-id={id}
              >
                {id === "carrier-aggregation" ? (
                  <motion.div variants={staggerItem}>{blocks[id]}</motion.div>
                ) : (
                  blocks[id]
                )}
              </motion.div>
            );
          }
        }
      })}
    </motion.div>
  );
};

export default HomeComponent;
