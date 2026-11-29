// =============================================================================
// calc.ts - Live RF's pure derivations (no React, no clock, no fetch)
// =============================================================================
// Everything here is an ESTIMATE built from numbers the modem reports, and the
// page labels it as one. Each formula names its source so a reviewer can check
// the table, not the code.
// =============================================================================

import {
  calculateLteDistance,
  calculateNrDistance,
} from "@/types/modem-status";
import type { RfBeam } from "@/types/rf-live";

// -----------------------------------------------------------------------------
// Timing advance -> distance
// -----------------------------------------------------------------------------
// LTE (TS 36.213 4.2.3): the reported TA index counts steps of 16 Ts, with
// Ts = 1/(15000 x 2048) s. One step is 16 x Ts = 0.5208 us of round trip, so
//   distance = TA x 16 x Ts x c / 2 = TA x 78.125 m.
// NR (TS 38.213 4.2 / 38.211 4.3.1): transmit timing is (N_TA + N_TA,offset) x Tc,
// Tc = 1/(480000 x 4096) s, and the TA command moves N_TA in steps of
// 16 x 64 x Tc / 2^mu. So the distance READING is |N_TA| x Tc x c / 2 (the same
// conversion the Cellular Information card uses, so the two pages agree), and its
// RESOLUTION is 16 x 64 x Tc x c / 2 / 2^mu: 78.125 m at 15 kHz SCS, 39.06 m at
// 30 kHz. Both are one-way, free-space and assume the modem reports N_TA in Tc
// units; the NR figure is an estimate and the page says so.

/** Metres per LTE timing-advance step. */
export const LTE_TA_STEP_M = 78.125;

export function lteTaDistanceM(ta: number | null): number | null {
  const km = calculateLteDistance(ta);
  return km === null ? null : km * 1000;
}

export function nrTaDistanceM(nta: number | null): number | null {
  const km = calculateNrDistance(nta);
  return km === null ? null : km * 1000;
}

/** NR numerology index from the SCS in kHz (15 -> 0, 30 -> 1 ...), or null. */
export function scsToMu(scsKhz: number | null | undefined): number | null {
  if (scsKhz === null || scsKhz === undefined) return null;
  const mu = Math.log2(scsKhz / 15);
  return Number.isInteger(mu) && mu >= 0 && mu <= 4 ? mu : null;
}

/** Distance resolution of the NR TA reading: 16 x 64 x Tc x c / 2 / 2^mu. */
export function nrTaStepM(scsKhz: number | null | undefined): number | null {
  const mu = scsToMu(scsKhz);
  if (mu === null) return null;
  const tc = 1 / (480_000 * 4096);
  return (16 * 64 * tc * 3e8) / 2 / 2 ** mu;
}

// -----------------------------------------------------------------------------
// Resource blocks
// -----------------------------------------------------------------------------

const LTE_NRB: Record<string, number> = {
  "1.4": 6,
  "3": 15,
  "5": 25,
  "10": 50,
  "15": 75,
  "20": 100,
};

/** NR FR1 transmission bandwidth configuration, TS 38.101-1 Table 5.3.2-1. */
const NR_NRB: Record<number, Record<number, number>> = {
  15: { 5: 25, 10: 52, 15: 79, 20: 106, 25: 133, 30: 160, 40: 216, 50: 270 },
  30: {
    5: 11, 10: 24, 15: 38, 20: 51, 25: 65, 30: 78, 40: 106, 50: 133,
    60: 162, 70: 189, 80: 217, 90: 245, 100: 273,
  },
  60: {
    10: 11, 15: 18, 20: 24, 25: 31, 30: 38, 40: 51, 50: 65, 60: 79,
    70: 93, 80: 107, 90: 121, 100: 135,
  },
};

export function lteMaxPrb(bwMhz: number | null | undefined): number | null {
  if (bwMhz === null || bwMhz === undefined) return null;
  return LTE_NRB[String(bwMhz)] ?? null;
}

export function nrMaxPrb(
  bwMhz: number | null | undefined,
  scsKhz: number | null | undefined,
): number | null {
  if (bwMhz === null || bwMhz === undefined) return null;
  if (scsKhz === null || scsKhz === undefined) return null;
  return NR_NRB[scsKhz]?.[bwMhz] ?? null;
}

/** DL PRBs in use over the carrier's total, as 0-100, or null. */
export function prbShare(
  prb: number | null | undefined,
  maxPrb: number | null | undefined,
): number | null {
  if (prb === null || prb === undefined) return null;
  if (maxPrb === null || maxPrb === undefined || maxPrb <= 0) return null;
  return Math.min(100, (prb / maxPrb) * 100);
}

// -----------------------------------------------------------------------------
// Spectral efficiency and the PHY ceiling
// -----------------------------------------------------------------------------

/**
 * NR PDSCH MCS index table 2 (256QAM), TS 38.214 Table 5.1.3.1-2 (the one
 * `mcs-Table qam256` selects):
 * [modulation order Qm, target code rate R x 1024]. Index 28-31 are reserved.
 */
export const NR_MCS_256QAM: readonly (readonly [number, number])[] = [
  [2, 120], [2, 193], [2, 308], [2, 449], [2, 602],
  [4, 378], [4, 434], [4, 490], [4, 553], [4, 616], [4, 658],
  [6, 466], [6, 517], [6, 567], [6, 616], [6, 666], [6, 719], [6, 772], [6, 822], [6, 873],
  [8, 682.5], [8, 711], [8, 754], [8, 797], [8, 841], [8, 885], [8, 916.5], [8, 948],
];

/** Information bits per resource element at an NR MCS, or null when reserved. */
export function nrBitsPerRe(mcs: number | null | undefined): number | null {
  if (mcs === null || mcs === undefined || !Number.isInteger(mcs)) return null;
  const row = NR_MCS_256QAM[mcs];
  return row ? (row[0] * row[1]) / 1024 : null;
}

/**
 * LTE MCS -> TBS index, TS 36.213 Table 7.1.7.1-1 (64QAM table). The 256QAM
 * table (7.1.7.1-1A) is NOT used: an LTE cell configured for 256QAM therefore
 * reads LOW at high MCS here, which is the safe side for a "ceiling".
 */
const LTE_MCS_TO_ITBS = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 10, 11, 12, 13, 14, 15, 15, 16, 17, 18, 19,
  20, 21, 22, 23, 24, 25, 26,
] as const;

/**
 * Transport block size at 100 PRB, one layer, per TBS index 0..26,
 * TS 36.213 Table 7.1.7.2.1-1 (the N_PRB = 100 column). Bits per millisecond
 * subframe; per-PRB = /100.
 */
const LTE_TBS_100PRB = [
  2792, 3624, 4584, 5736, 7224, 8760, 10296, 12216, 14112, 15840, 17568, 19848,
  22920, 25456, 28336, 30576, 32856, 36696, 39232, 43816, 46888, 51024, 55056,
  57336, 61664, 63776, 75376,
] as const;

/** Information bits per PRB per millisecond at an LTE MCS (one layer), or null. */
export function lteBitsPerPrbMs(mcs: number | null | undefined): number | null {
  if (mcs === null || mcs === undefined || !Number.isInteger(mcs)) return null;
  const itbs = LTE_MCS_TO_ITBS[mcs];
  if (itbs === undefined) return null;
  return LTE_TBS_100PRB[itbs] / 100;
}

/** Share of slots that carry downlink on a TDD carrier (assumed DDDSU-like). */
export const TDD_DL_SHARE = 0.75;
/** PDSCH overhead (control, DMRS, PTRS), FR1 downlink, TS 38.306 4.1.2. */
export const NR_OVERHEAD = 0.14;

const NR_TDD_BANDS = new Set([
  34, 38, 39, 40, 41, 46, 47, 48, 50, 51, 53, 77, 78, 79, 90, 96, 102, 104,
]);

export function nrBandIsTdd(band: number | null | undefined): boolean {
  return band !== null && band !== undefined && NR_TDD_BANDS.has(band);
}

export function lteBandIsTdd(band: number | null | undefined): boolean {
  return band !== null && band !== undefined && band >= 33 && band <= 53;
}

export interface CeilingInput {
  mcs: number | null | undefined;
  /** MIMO layers (rank), clamped to 1..4. */
  ri: number | null | undefined;
  /** PRBs the estimate is for: the carrier's total for a ceiling. */
  prb: number | null | undefined;
  tdd: boolean;
}

/** Layers, clamped; a missing rank reads as one layer (the conservative side). */
function layers(ri: number | null | undefined): number {
  if (ri === null || ri === undefined || !Number.isFinite(ri)) return 1;
  return Math.min(4, Math.max(1, Math.round(ri)));
}

/**
 * Estimated NR PDSCH rate in bit/s:
 *   bits/RE x layers x (12 x N_PRB) x (14 x 2^mu x 1000) x (1 - overhead) x TDD share.
 * Same structure as TS 38.306 4.1.2 with the live MCS instead of Rmax and Qm.
 */
export function nrCeilingBps(
  input: CeilingInput & { scsKhz: number | null | undefined },
): number | null {
  const bits = nrBitsPerRe(input.mcs);
  const mu = scsToMu(input.scsKhz);
  if (bits === null || mu === null) return null;
  if (input.prb === null || input.prb === undefined || input.prb <= 0) return null;
  const share = input.tdd ? TDD_DL_SHARE : 1;
  return (
    bits * layers(input.ri) * 12 * input.prb * 14 * 2 ** mu * 1000 *
    (1 - NR_OVERHEAD) * share
  );
}

/**
 * Estimated LTE PDSCH rate in bit/s: TBS per PRB per subframe x PRBs x layers.
 * TBS already nets out control and reference overhead, so none is subtracted.
 * Multi-layer TBS is taken as layers x the one-layer value (the standard's
 * two-layer tables are within a few percent of that).
 */
export function lteCeilingBps(input: CeilingInput): number | null {
  const perPrb = lteBitsPerPrbMs(input.mcs);
  if (perPrb === null) return null;
  if (input.prb === null || input.prb === undefined || input.prb <= 0) return null;
  const share = input.tdd ? 0.6 : 1;
  return perPrb * input.prb * layers(input.ri) * 1000 * share;
}

/** bit/s per Hz of channel bandwidth, or null. */
export function spectralEfficiency(
  bps: number | null,
  bwMhz: number | null | undefined,
): number | null {
  if (bps === null || bwMhz === null || bwMhz === undefined || bwMhz <= 0) return null;
  return bps / (bwMhz * 1e6);
}

// -----------------------------------------------------------------------------
// Histogram
// -----------------------------------------------------------------------------

export interface HistogramBin {
  /** Lower edge (inclusive). */
  from: number;
  /** Upper edge (inclusive for integer bins, exclusive for ranges). */
  to: number;
  label: string;
  count: number;
  /** 0-100 of `n`. */
  pct: number;
}

export interface Histogram {
  bins: HistogramBin[];
  /** Readings that were counted (nulls are not readings). */
  n: number;
}

/**
 * Count readings into bins over [min, max] in steps of `step` (default 1:
 * one bin per integer). A reading outside the span is clamped into the edge bin
 * so the percentages always sum to 100; a null is skipped, never counted as 0.
 */
export function histogram(
  values: readonly (number | null | undefined)[],
  opts: { min: number; max: number; step?: number },
): Histogram {
  const step = opts.step ?? 1;
  const count = Math.floor((opts.max - opts.min) / step) + 1;
  const bins: HistogramBin[] = Array.from({ length: Math.max(0, count) }, (_, i) => {
    const from = opts.min + i * step;
    const to = step === 1 ? from : from + step - 1;
    return {
      from,
      to,
      label: step === 1 ? String(from) : `${from}–${to}`,
      count: 0,
      pct: 0,
    };
  });
  let n = 0;
  for (const v of values) {
    if (v === null || v === undefined || !Number.isFinite(v) || bins.length === 0) continue;
    const idx = Math.min(bins.length - 1, Math.max(0, Math.floor((v - opts.min) / step)));
    bins[idx].count += 1;
    n += 1;
  }
  if (n > 0) for (const bin of bins) bin.pct = (bin.count / n) * 100;
  return { bins, n };
}

// -----------------------------------------------------------------------------
// SSB beams
// -----------------------------------------------------------------------------

export interface BeamRow {
  pci: number;
  beam: number;
  rsrp: number | null;
  rsrq: number | null;
}

/** Valid beam rows, strongest RSRP first; a row with no PCI or beam is dropped. */
export function sortBeams(beams: readonly RfBeam[]): BeamRow[] {
  const rows: BeamRow[] = [];
  for (const [pci, beam, rsrp, rsrq] of beams) {
    if (pci === null || beam === null) continue;
    rows.push({ pci, beam, rsrp, rsrq });
  }
  return rows.sort((a, b) => (b.rsrp ?? -Infinity) - (a.rsrp ?? -Infinity));
}

export interface DetectedCell {
  pci: number;
  bestRsrp: number | null;
  bestRsrq: number | null;
  beams: number;
  role: "serving" | "neighbour";
}

/**
 * One row per PCI: strongest beam's RSRP/RSRQ, how many beams were reported,
 * and whether it is the serving NR cell. Serving first, then strongest first.
 */
export function groupBeamsByPci(
  beams: readonly RfBeam[],
  servingPci: number | null | undefined,
): DetectedCell[] {
  const byPci = new Map<number, DetectedCell>();
  for (const row of sortBeams(beams)) {
    const have = byPci.get(row.pci);
    if (!have) {
      byPci.set(row.pci, {
        pci: row.pci,
        bestRsrp: row.rsrp,
        bestRsrq: row.rsrq,
        beams: 1,
        role: row.pci === servingPci ? "serving" : "neighbour",
      });
    } else {
      have.beams += 1;
    }
  }
  return [...byPci.values()].sort((a, b) => {
    if (a.role !== b.role) return a.role === "serving" ? -1 : 1;
    return (b.bestRsrp ?? -Infinity) - (a.bestRsrp ?? -Infinity);
  });
}

// -----------------------------------------------------------------------------
// Scatter
// -----------------------------------------------------------------------------

export interface ScatterPoint {
  x: number;
  y: number;
}

/**
 * Pairs where both axes have a reading, thinned evenly to at most `limit` so a
 * ten-minute buffer does not put 600 SVG circles on a phone.
 */
export function scatterPoints<T>(
  rows: readonly T[],
  x: (row: T) => number | null | undefined,
  y: (row: T) => number | null | undefined,
  limit = 300,
): ScatterPoint[] {
  const out: ScatterPoint[] = [];
  for (const row of rows) {
    const px = x(row);
    const py = y(row);
    if (px === null || px === undefined || py === null || py === undefined) continue;
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    out.push({ x: px, y: py });
  }
  if (out.length <= limit) return out;
  const stride = out.length / limit;
  return Array.from({ length: limit }, (_, i) => out[Math.floor(i * stride)]);
}
