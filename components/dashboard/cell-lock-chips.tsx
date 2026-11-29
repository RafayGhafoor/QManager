"use client";

import React from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { MaterialSymbol } from "@/components/ui/material-symbol";
import { useModemStatus } from "@/hooks/use-modem-status";
import { staggerRowItem } from "@/lib/motion";

// =============================================================================
// Cell lock — a fact, shown only while it applies
// =============================================================================
// "LTE cell lock on" / "5G cell lock on" in the page rail (Fact-Is-Info: a filled
// info chip with a glyph, neither a fault nor health). A lock is why the modem
// sits on one cell instead of the strongest, which changes how every other card
// on this page should be read; it is also what keeps some sites' 5G leg up, so it
// is stated, never offered as something to clear from here. Each chip links to
// cell locking.
//
// `true` shows the chip. `false` (no lock) and `null` (not read yet, or the modem
// did not answer) show nothing: an absent chip must never read as "no lock" when
// the truth is "unknown".
// =============================================================================

export function CellLockChips() {
  const { t } = useTranslation("dashboard");
  const { data } = useModemStatus();
  const lock = data?.cell_lock;
  const items = (
    [
      ["lte", lock?.lte === true],
      ["nr", lock?.nr === true],
    ] as const
  ).filter(([, on]) => on);

  return (
    <>
      {items.map(([tech]) => (
        <motion.span key={tech} variants={staggerRowItem} className="inline-flex">
          <Badge variant="info" className="px-3 py-1.5" asChild>
            <Link href="/cellular/cell-locking/">
              <MaterialSymbol name="lock" size={12} filled />
              {t(`cell_lock.${tech}`)}
            </Link>
          </Badge>
        </motion.span>
      ))}
    </>
  );
}

export default CellLockChips;
