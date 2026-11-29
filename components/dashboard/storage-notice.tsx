"use client";

import React from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";

import { Banner, bannerActionVariants } from "@/components/ui/banner";
import { useStorage } from "@/hooks/use-storage";

// =============================================================================
// Storage notice — "not enough free space for updates"
// =============================================================================
// Shown only while the update headroom check says an install or download would
// be refused (`install.ok === false`); nothing at all otherwise, including while
// loading and when the unit's build predates the check. A standing condition, so
// no dismiss: it leaves when the space does. One action: the Software Update
// page, where the refusal itself is explained.
// =============================================================================

const mb = (kb: number) => (kb / 1024).toFixed(1);

export function StorageNotice({ className }: { className?: string }) {
  const { t } = useTranslation("dashboard");
  const { install } = useStorage();
  if (!install || install.ok) return null;

  return (
    <Banner
      role="degraded"
      className={className}
      title={t("storage_notice.title")}
      description={t("storage_notice.description", {
        free: install.freeKb === null ? "—" : mb(install.freeKb),
        required: mb(install.requiredKb),
      })}
      action={
        <Link
          href="/system-settings/software-update/"
          className={bannerActionVariants({ tone: "on-warning" })}
        >
          {t("storage_notice.action")}
        </Link>
      }
    />
  );
}

export default StorageNotice;
