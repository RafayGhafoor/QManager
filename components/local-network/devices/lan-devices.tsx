"use client";

import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { RefreshCcwIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useDhcpSettings } from "@/hooks/use-dhcp-settings";
import { useLanClients } from "@/hooks/use-lan-clients";
import { staggerContainer, staggerItem } from "@/lib/motion";

import { DevicesCard } from "./devices-card";
import { DhcpCard } from "./dhcp-card";
import { PAGE_HEAD, PAGE_ROOT } from "./shapes";

// =============================================================================
// Devices & DHCP — the /local-network/devices page shell
// =============================================================================
// Devices first (the question most people open this page with: "who is on my
// network?"), then the DHCP server that hands those devices their addresses.
// The page-head Refresh re-reads the device list; the list also re-reads itself
// every 15 s while the tab is visible.
// =============================================================================

const LanDevicesComponent = () => {
  const { t } = useTranslation("local-network");
  const clients = useLanClients();
  // One DHCP read for both cards: the devices card reserves addresses through it.
  const dhcp = useDhcpSettings();

  return (
    <motion.div className={PAGE_ROOT} variants={staggerContainer} initial="hidden" animate="visible">
      <motion.div variants={staggerItem}>
        <div className={PAGE_HEAD.ROOT}>
          <div className={PAGE_HEAD.TITLES}>
            <h1 className={PAGE_HEAD.TITLE}>{t("devices.page_title")}</h1>
            <p className={PAGE_HEAD.DESC}>{t("devices.page_description")}</p>
          </div>
          <div className={PAGE_HEAD.ACTIONS}>
            <Button
              type="button"
              variant="tonal-neutral"
              size="action"
              onClick={clients.refresh}
              disabled={clients.isLoading}
            >
              <RefreshCcwIcon className="size-4" aria-hidden="true" />
              {t("devices.refresh")}
            </Button>
          </div>
        </div>
      </motion.div>

      <motion.div variants={staggerItem}>
        <DevicesCard clients={clients} dhcp={dhcp} />
      </motion.div>

      <motion.div variants={staggerItem}>
        <DhcpCard dhcp={dhcp} />
      </motion.div>
    </motion.div>
  );
};

export default LanDevicesComponent;
