// =============================================================================
// mimo-summary.ts — the MIMO tile's parts, shared by Radio Information
// (/cellular) and Antenna Statistics
// =============================================================================
// `device.mimo` comes from `AT+QNWCFG="lte_mimo_layers"` / `"nr5g_mimo_layers"`
// (ondemand_radio.sh). The NR query is only issued in SA: in LTE/NSA it crashes
// the modem firmware, so in 5G NSA the string never has an NR part and the tile
// showed "LTE 1x2" alone. The NR leg is described instead from data that is
// read safely: the rank the modem reports in its 5G CSI (`l1.nr.ri`, the number
// of downlink layers it asks for) and how many 5G receive ports reported
// recently (rx-hold.ts; the modem idles ports 3-4 between transfers).
// =============================================================================

export type MimoPart =
  | { kind: "raw"; text: string }
  | { kind: "nr_derived"; layers: number; rx: number | null };

export interface MimoInputs {
  /** `device.mimo` verbatim, e.g. "LTE 1x2", "LTE 1x2 | NR 2x4", "-", "". */
  mimo: string | null | undefined;
  /** `network.type`: "LTE", "5G-NSA", "5G-SA", ... */
  networkType: string | null | undefined;
  /** `l1.nr.ri` (null when the L1 readings are off or stale). */
  nrRank: number | null | undefined;
  /** 5G receive ports seen recently (0-4), or null when unknown. */
  nrRxPorts: number | null | undefined;
}

export function mimoParts(input: MimoInputs): MimoPart[] {
  const raw = (input.mimo ?? "").trim();
  const parts: MimoPart[] =
    raw && raw !== "-"
      ? raw
          .split("|")
          .map((p) => p.trim())
          .filter(Boolean)
          .map((text) => ({ kind: "raw", text }) as MimoPart)
      : [];

  const hasNr = parts.some((p) => p.kind === "raw" && /^NR\b/i.test(p.text));
  const nrServing =
    input.networkType === "5G-NSA" || input.networkType === "5G-SA";
  const rank = input.nrRank;
  if (
    !hasNr &&
    nrServing &&
    typeof rank === "number" &&
    Number.isFinite(rank) &&
    rank >= 1 &&
    rank <= 8
  ) {
    const rx =
      typeof input.nrRxPorts === "number" && input.nrRxPorts >= 1
        ? input.nrRxPorts
        : null;
    parts.push({ kind: "nr_derived", layers: Math.round(rank), rx });
  }
  return parts;
}
