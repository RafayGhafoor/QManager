// =============================================================================
// bit-rate.ts — a rate in bits per second, written the way a link is quoted
// =============================================================================
// Decimal units (1 Mbit/s = 1 000 000 bit/s), bits not bytes: this is a LINK
// rate, compared against a ceiling quoted by the carrier in the same units. The
// speed test's own figures are Mbit/s too.
// =============================================================================

export type BitRateUnit = "mbit" | "kbit";

export interface FormattedBitRate {
  /** The figure, already rounded for reading ("142", "14.2", "0.3"). */
  value: string;
  unit: BitRateUnit;
}

/** Below this the figure is quoted in kbit/s. */
const KBIT_BELOW_BPS = 1_000_000;

/** Three significant figures at most; a link rate is read for its size. */
export function formatBitRate(bps: number | null | undefined): FormattedBitRate | null {
  if (bps === null || bps === undefined || !Number.isFinite(bps) || bps < 0) return null;
  if (bps < KBIT_BELOW_BPS) {
    return { value: String(Math.round(bps / 1000)), unit: "kbit" };
  }
  const m = bps / 1_000_000;
  const digits = m >= 100 ? 0 : m >= 10 ? 1 : 2;
  return { value: m.toFixed(digits), unit: "mbit" };
}
