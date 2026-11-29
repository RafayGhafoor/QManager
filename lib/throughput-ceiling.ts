// =============================================================================
// throughput-ceiling.ts — what the radio link could carry, and what holds it back
// =============================================================================
// A DERIVED estimate, never a measurement. It turns the carrier list, the L1
// reading (MCS, rank) and the PRB share into a physical-layer downlink ceiling
// and an ordered list of reasons the live rate sits below it. The dashboard's
// "What's limiting speed" card is its only consumer.
//
// THE MATH (per carrier)
//
//   rate = layers x Qm x R x N_RB x 12 x 14 x slots/s x (1 - overhead) x dlShare
//
//   layers      MIMO layers (the rank indicator), clamped 1..4
//   Qm, R       modulation order and code rate of the reported MCS
//   N_RB        resource blocks of the carrier (bandwidth x subcarrier spacing)
//   12 x 14     subcarriers per RB x OFDM symbols per slot
//   slots/s     NR: 1000 x 2^mu (mu = 0,1,2,3 for 15/30/60/120 kHz); LTE: 1000
//   overhead    NR 0.14 DL, LTE 0.25 (reference signals, control, sync, broadcast)
//   dlShare     1 for FDD; TDD_DL_SHARE for a TDD band (an assumption, below)
//
// TABLES USED
//
//   * MCS -> (Qm, R): 3GPP TS 38.214 Table 5.1.3.1-2 (the 256QAM table), indexes
//     0..27, R in units of 1/1024. LTE reuses it as an approximation: LTE's own
//     256QAM table ends at a lower effective code rate, so the LTE figure runs
//     roughly 20 % high at the top MCS. Indexes 28..31 are retransmission
//     markers and carry no rate; they are treated as "no reading".
//   * NR resource blocks: 3GPP TS 38.101-1 Table 5.3.2-1 (FR1) for 15, 30 and
//     60 kHz. n41 at 30 kHz: 50 MHz = 133 RB, 100 MHz = 273 RB.
//   * LTE resource blocks: 3GPP TS 36.101 Table 5.6-1 (10 MHz = 50, 20 MHz = 100).
//
// ASSUMPTIONS THAT ARE NOT IN A STANDARD
//
//   * TDD_DL_SHARE = 0.74 of the airtime is downlink on a TDD band (a DDDSU
//     pattern with a ~10-symbol downlink special slot; LTE TDD configuration 2
//     lands on the same figure). Operators differ; the real share is 0.6-0.8.
//   * Every carrier of one RAT uses that RAT's single MCS and rank reading.
//   * The PRB reading is the share of resource blocks THIS device was given. It
//     only says anything about the cell while a download saturates the link, so
//     the ceiling is scaled by it only then (SATURATED_BPS).
//
// WITHOUT L1 READINGS the MCS is estimated from each carrier's SINR (attenuated
// Shannon, TR 36.942: alpha 0.75, capped at the table's best efficiency) and the
// layers from the antenna ports that report a usable level. The result is
// flagged `basis: "estimated"` so the card can say so.
// =============================================================================

import {
  ANTENNA_PORTS,
  normalizeSignalValue,
  type CarrierComponent,
  type ModemStatus,
} from "@/types/modem-status";
import { antennaHealth, type TechAntennaHealth } from "@/lib/antenna-health";

export type Rat = "lte" | "nr";

// --- Tables ------------------------------------------------------------------

/** TS 38.214 Table 5.1.3.1-2, indexes 0..27: [Qm, R x 1024]. */
export const MCS_TABLE_256QAM: ReadonlyArray<readonly [number, number]> = [
  [2, 120], [2, 193], [2, 308], [2, 449], [2, 602],
  [4, 378], [4, 434], [4, 490], [4, 553], [4, 616], [4, 658],
  [6, 466], [6, 517], [6, 567], [6, 616], [6, 666], [6, 719], [6, 772], [6, 822], [6, 873],
  [8, 682.5], [8, 711], [8, 754], [8, 797], [8, 841], [8, 885], [8, 916.5], [8, 948],
];

export const MCS_MAX = MCS_TABLE_256QAM.length - 1;

/** TS 38.101-1 Table 5.3.2-1 (FR1): SCS kHz -> bandwidth MHz -> N_RB. */
export const NR_RB_TABLE: Record<number, Record<number, number>> = {
  15: { 5: 25, 10: 52, 15: 79, 20: 106, 25: 133, 30: 160, 40: 216, 50: 270 },
  30: {
    5: 11, 10: 24, 15: 38, 20: 51, 25: 65, 30: 78, 40: 106, 50: 133,
    60: 162, 70: 189, 80: 217, 90: 245, 100: 273,
  },
  60: {
    10: 11, 15: 18, 20: 24, 25: 31, 30: 38, 40: 51, 50: 65,
    60: 79, 70: 93, 80: 107, 90: 121, 100: 135,
  },
};

/** TS 36.101 Table 5.6-1: channel bandwidth MHz -> N_RB. */
export const LTE_RB_TABLE: Record<number, number> = {
  1.4: 6, 3: 15, 5: 25, 10: 50, 15: 75, 20: 100,
};

export const NR_OVERHEAD_DL = 0.14;
export const LTE_OVERHEAD_DL = 0.25;
export const SYMBOLS_PER_SLOT = 14;
export const SUBCARRIERS_PER_RB = 12;
/** Downlink airtime share on a TDD band. An assumption, see the header. */
export const TDD_DL_SHARE = 0.74;
/** The live rate above which a PRB share says something about the cell. */
export const SATURATED_BPS = 20_000_000;
/** A share at or below this, while saturated, is reported as a busy cell. */
export const BUSY_SHARE_MAX = 0.8;
/** The RM551E has four receive chains. */
export const MAX_LAYERS = 4;

const NR_TDD = new Set([34, 38, 39, 40, 41, 46, 47, 48, 77, 78, 79, 90]);
const LTE_TDD = new Set([33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 46, 48, 49, 50, 51, 52]);

// --- Small helpers -----------------------------------------------------------

function bandNumber(band: string): number | null {
  const m = /(\d+)/.exec(band);
  return m ? Number(m[1]) : null;
}

export function isTddBand(rat: Rat, band: string): boolean {
  const n = bandNumber(band);
  if (n === null) return false;
  return (rat === "nr" ? NR_TDD : LTE_TDD).has(n);
}

/** Subcarrier spacing when the modem has not said: 30 kHz on TDD mid-band, else 15. */
export function defaultNrScs(band: string): number {
  return isTddBand("nr", band) ? 30 : 15;
}

export function nrResourceBlocks(bandwidthMhz: number, scsKhz: number): number | null {
  const row = NR_RB_TABLE[scsKhz];
  if (!row) return null;
  return row[bandwidthMhz] ?? null;
}

export function lteResourceBlocks(bandwidthMhz: number): number | null {
  return LTE_RB_TABLE[bandwidthMhz] ?? null;
}

/** Qm and R for a reported MCS index; null for none or a reserved index. */
export function mcsEntry(mcs: number | null | undefined): { qm: number; rate: number } | null {
  if (mcs === null || mcs === undefined || !Number.isFinite(mcs)) return null;
  const i = Math.round(mcs);
  if (i < 0 || i > MCS_MAX) return null;
  const [qm, r] = MCS_TABLE_256QAM[i];
  return { qm, rate: r / 1024 };
}

/** Bits per resource element the MCS carries (Qm x R). */
export function mcsEfficiency(mcs: number | null | undefined): number | null {
  const e = mcsEntry(mcs);
  return e ? e.qm * e.rate : null;
}

export function modulationName(qm: number): string {
  return qm >= 8 ? "256QAM" : qm >= 6 ? "64QAM" : qm >= 4 ? "16QAM" : "QPSK";
}

/**
 * The highest MCS whose efficiency the SINR can support: attenuated Shannon
 * (alpha 0.75) against the table's own efficiencies. Null for no SINR.
 */
export function mcsFromSinr(sinrDb: number | null | undefined): number | null {
  if (sinrDb === null || sinrDb === undefined || !Number.isFinite(sinrDb)) return null;
  const eff = 0.75 * Math.log2(1 + Math.pow(10, sinrDb / 10));
  let best = 0;
  for (let i = 0; i <= MCS_MAX; i++) {
    const e = mcsEfficiency(i);
    if (e !== null && e <= eff) best = i;
  }
  return best;
}

const clampLayers = (n: number) => Math.min(MAX_LAYERS, Math.max(1, Math.round(n)));

// --- Per-carrier rate --------------------------------------------------------

export interface RateInput {
  rat: Rat;
  bandwidthMhz: number;
  nRb: number;
  scsKhz: number;
  layers: number;
  mcs: number;
  tdd: boolean;
}

/** Downlink bit/s of one carrier with every resource block, or null for a bad MCS. */
export function carrierRateBps(i: RateInput): number | null {
  const e = mcsEntry(i.mcs);
  if (!e) return null;
  const slots = i.rat === "nr" ? 1000 * Math.pow(2, Math.log2(i.scsKhz / 15)) : 1000;
  const overhead = i.rat === "nr" ? NR_OVERHEAD_DL : LTE_OVERHEAD_DL;
  const dl = i.tdd ? TDD_DL_SHARE : 1;
  return (
    i.layers * e.qm * e.rate * i.nRb * SUBCARRIERS_PER_RB * SYMBOLS_PER_SLOT *
    slots * (1 - overhead) * dl
  );
}

// --- Inputs ------------------------------------------------------------------

export interface RatReading {
  mcs: number | null;
  /** Rank indicator = MIMO layers in use. */
  layers: number | null;
}

export interface CeilingCarrierInput {
  rat: Rat;
  band: string;
  bandwidthMhz: number;
  sinr: number | null;
}

export interface CeilingInput {
  carriers: CeilingCarrierInput[];
  lte: RatReading;
  nr: RatReading;
  /** NR subcarrier spacing the modem reports for the primary NR cell. */
  nrScs: number | null;
  /** Share of resource blocks this device got, 0..1, and which RAT it describes. */
  prbShare: number | null;
  prbSrc: Rat | null;
  /**
   * DL PRBs in use per RAT (the serving cell of each). When present they take
   * precedence over prbShare/prbSrc, so in NSA the LTE anchor's share is applied
   * to the LTE carrier and NR's to the NR carrier.
   */
  prbUsed?: { lte: number | null; nr: number | null };
  /** Live download, bits per second. */
  downBps: number | null;
  /** Receive chains with a usable level, per RAT (the fallback for layers). */
  usablePorts: { lte: number; nr: number };
  /** Per-RAT antenna imbalance. */
  antenna: { lte: TechAntennaHealth; nr: TechAntennaHealth } | null;
  /** The sampler that supplies MCS / rank / PRB is switched on. */
  l1Enabled: boolean;
  networkType: string;
}

export interface CarrierEstimate {
  rat: Rat;
  band: string;
  bandwidthMhz: number;
  nRb: number;
  layers: number;
  mcs: number;
  qm: number;
  tdd: boolean;
  fullBps: number;
  basis: "measured" | "estimated";
  /** DL PRBs this device got on this carrier, when the modem reports them. */
  prbUsed: number | null;
  /** prbUsed / nRb, 0..1, or null when unknown (secondary carriers of a RAT). */
  share: number | null;
  /** fullBps scaled by `share` while saturated, else fullBps. */
  expectedBps: number;
}

export interface CeilingResult {
  carriers: CarrierEstimate[];
  /** Every resource block of every carrier, at the current modulation and rank. */
  fullBps: number;
  /** `fullBps` scaled by the PRB share where a saturating download makes it valid. */
  expectedBps: number;
  /** The share applied to `expectedBps`, or null when none was. With per-RAT
   *  readings this is the share of the fastest carrier that had one. */
  shareApplied: number | null;
  saturated: boolean;
  basis: "measured" | "estimated" | "mixed";
}

/** Pure: no clock, no I/O. Null when no carrier could be sized. */
export function computeCeiling(input: CeilingInput): CeilingResult | null {
  const saturated = input.downBps !== null && input.downBps >= SATURATED_BPS;
  const carriers: CarrierEstimate[] = [];

  for (const c of input.carriers) {
    const reading = c.rat === "nr" ? input.nr : input.lte;
    const nRb =
      c.rat === "nr"
        ? nrResourceBlocks(c.bandwidthMhz, input.nrScs ?? defaultNrScs(c.band))
        : lteResourceBlocks(c.bandwidthMhz);
    if (nRb === null) continue;

    const measuredMcs = mcsEntry(reading.mcs) ? Math.round(reading.mcs as number) : null;
    const mcs = measuredMcs ?? mcsFromSinr(c.sinr);
    if (mcs === null) continue;

    const usable = c.rat === "nr" ? input.usablePorts.nr : input.usablePorts.lte;
    const layers =
      reading.layers !== null && reading.layers > 0
        ? clampLayers(reading.layers)
        : clampLayers(usable > 0 ? usable : 1);

    const tdd = isTddBand(c.rat, c.band);
    const scs = c.rat === "nr" ? (input.nrScs ?? defaultNrScs(c.band)) : 15;
    const fullBps = carrierRateBps({
      rat: c.rat, bandwidthMhz: c.bandwidthMhz, nRb, scsKhz: scs, layers, mcs, tdd,
    });
    if (fullBps === null) continue;
    const e = mcsEntry(mcs)!;
    carriers.push({
      rat: c.rat, band: c.band, bandwidthMhz: c.bandwidthMhz, nRb, layers, mcs,
      qm: e.qm, tdd, fullBps,
      basis: measuredMcs !== null && reading.layers !== null ? "measured" : "estimated",
      prbUsed: null, share: null, expectedBps: fullBps,
    });
  }
  if (carriers.length === 0) return null;

  // The modem reports one PRB count per RAT: its serving cell, i.e. the first
  // carrier of that RAT in the list (PCC for LTE, the primary NR cell).
  const seen = new Set<Rat>();
  for (const c of carriers) {
    if (seen.has(c.rat)) continue;
    seen.add(c.rat);
    const used = input.prbUsed ? input.prbUsed[c.rat] : null;
    if (used !== null && used !== undefined && Number.isFinite(used) && c.nRb > 0) {
      c.prbUsed = used;
      c.share = Math.min(1, Math.max(0, used / c.nRb));
    } else if (!input.prbUsed && input.prbShare !== null && input.prbSrc === c.rat) {
      c.share = Math.min(1, Math.max(0, input.prbShare));
    }
  }

  let full = 0;
  let expected = 0;
  let applied: number | null = null;
  let appliedBps = -1;
  for (const c of carriers) {
    c.expectedBps = saturated && c.share !== null ? c.fullBps * c.share : c.fullBps;
    full += c.fullBps;
    expected += c.expectedBps;
    if (saturated && c.share !== null && c.fullBps > appliedBps) {
      applied = c.share;
      appliedBps = c.fullBps;
    }
  }
  const measured = carriers.filter((c) => c.basis === "measured").length;
  return {
    carriers,
    fullBps: full,
    expectedBps: expected,
    shareApplied: applied,
    saturated,
    basis:
      measured === carriers.length ? "measured" : measured === 0 ? "estimated" : "mixed",
  };
}

// --- Limiting factors --------------------------------------------------------

export type FactorKey =
  | "layers"
  | "layers_antenna"
  | "busy"
  | "modulation"
  | "antenna"
  | "single_carrier"
  | "lte_only";

export interface Factor {
  key: FactorKey;
  /** Rough share of the ceiling this costs, 0..1, for ordering only. */
  loss: number;
  params: Record<string, string | number>;
  /** Antenna port indexes behind the factor (for naming them in the UI). */
  ports?: number[];
}

/** The RAT that carries most of the ceiling. */
function dominantRat(r: CeilingResult): Rat {
  let nr = 0;
  let lte = 0;
  for (const c of r.carriers) {
    if (c.rat === "nr") nr += c.fullBps;
    else lte += c.fullBps;
  }
  return nr >= lte ? "nr" : "lte";
}

/**
 * Ordered limiting factors, biggest first. A factor appears only when the data
 * supports it: no layer factor without a rank (measured or port-derived), no
 * busy-cell factor unless a download saturates the link.
 */
export function limitingFactors(input: CeilingInput, r: CeilingResult): Factor[] {
  const out: Factor[] = [];
  const rat = dominantRat(r);
  const lead = r.carriers
    .filter((c) => c.rat === rat)
    .sort((a, b) => b.fullBps - a.fullBps)[0];
  if (!lead) return out;
  const health = input.antenna ? input.antenna[rat] : null;
  const weak = health?.weak_ports ?? [];
  // The streams the antennas could carry: every receive chain that reports.
  const reporting = input.usablePorts[rat] + weak.length;
  const wantLayers = Math.min(MAX_LAYERS, reporting);
  const layersMeasured = (rat === "nr" ? input.nr.layers : input.lte.layers) !== null;

  // Layers: fewer streams than the antennas could carry.
  if (layersMeasured && wantLayers > 1 && lead.layers < wantLayers) {
    out.push({
      key: weak.length > 0 ? "layers_antenna" : "layers",
      loss: 1 - lead.layers / wantLayers,
      params: {
        used: lead.layers,
        max: wantLayers,
        db: health?.worst_db ?? 0,
        count: weak.length,
      },
      ports: weak,
    });
  } else if (weak.length > 0 && health?.verdict !== "ok") {
    // Imbalance with no rank to blame it on (L1 off): still worth saying.
    out.push({
      key: "antenna",
      loss: Math.min(0.5, weak.length * 0.12),
      params: { db: health?.worst_db ?? 0, count: weak.length },
      ports: weak,
    });
  }

  // Busy cell: a small share of resource blocks while this device is downloading.
  if (r.shareApplied !== null && r.shareApplied <= BUSY_SHARE_MAX) {
    out.push({
      key: "busy",
      loss: 1 - r.shareApplied,
      params: { pct: Math.round(r.shareApplied * 100) },
    });
  }

  // Modulation: below 256QAM the link is not using the table's best step.
  const best = mcsEfficiency(MCS_MAX) ?? 1;
  const eff = mcsEfficiency(lead.mcs) ?? best;
  if (lead.qm < 8) {
    const sinr = input.carriers.find((c) => c.rat === rat)?.sinr ?? null;
    out.push({
      key: "modulation",
      loss: 1 - eff / best,
      params: { modulation: modulationName(lead.qm), sinr: sinr ?? "", has_sinr: sinr === null ? 0 : 1 },
    });
  }

  // Carrier count and width.
  const nrCarriers = r.carriers.filter((c) => c.rat === "nr");
  if (input.networkType === "LTE" || nrCarriers.length === 0) {
    if (input.networkType === "LTE") out.push({ key: "lte_only", loss: 0.1, params: {} });
  } else if (nrCarriers.length === 1 && nrCarriers[0].bandwidthMhz < 100) {
    out.push({
      key: "single_carrier",
      loss: 0.1,
      params: { bw: nrCarriers[0].bandwidthMhz },
    });
  }

  return out.sort((a, b) => b.loss - a.loss);
}

// --- From the status poll ----------------------------------------------------

function usablePortCount(
  rsrp: readonly (number | null | undefined)[] | undefined,
  health: TechAntennaHealth,
): number {
  let n = 0;
  for (let i = 0; i < ANTENNA_PORTS.length; i++) {
    const v = normalizeSignalValue(rsrp?.[i], "rsrp");
    if (v !== null && !health.weak_ports.includes(i)) n++;
  }
  return n;
}

function toCarrier(c: CarrierComponent): CeilingCarrierInput | null {
  if (!c.bandwidth_mhz || c.bandwidth_mhz <= 0) return null;
  return {
    rat: c.technology === "NR" ? "nr" : "lte",
    band: c.band,
    bandwidthMhz: c.bandwidth_mhz,
    sinr: c.sinr,
  };
}

/** Adapt one status snapshot. Null when there is nothing to size. */
export function ceilingInputFromStatus(status: ModemStatus | null | undefined): CeilingInput | null {
  if (!status) return null;
  const comps = status.network?.carrier_components ?? [];
  const carriers = comps.map(toCarrier).filter((c): c is CeilingCarrierInput => c !== null);
  if (carriers.length === 0) return null;

  const spa = status.signal_per_antenna;
  const ah = antennaHealth(spa?.lte_rsrp, spa?.nr_rsrp);
  const l1 = status.l1;
  const enabled = l1?.enabled === true;
  const share =
    enabled && l1?.prb?.mean != null && l1.prb.n_rb != null && l1.prb.n_rb > 0
      ? l1.prb.mean / l1.prb.n_rb
      : null;
  const down = status.traffic?.rx_bps ?? l1?.modem_dl_bps ?? null;

  return {
    carriers,
    lte: { mcs: enabled ? (l1?.lte.mcs ?? null) : null, layers: enabled ? (l1?.lte.ri ?? null) : null },
    nr: { mcs: enabled ? (l1?.nr.mcs ?? null) : null, layers: enabled ? (l1?.nr.ri ?? null) : null },
    nrScs: status.nr?.scs ?? null,
    prbShare: share,
    prbSrc: share === null ? null : (l1?.prb.src ?? null),
    // Per-RAT counts when the backend publishes them (suncomm8+); otherwise the
    // single prb object above is used.
    prbUsed:
      enabled && (l1?.lte.prb !== undefined || l1?.nr.prb !== undefined)
        ? { lte: l1?.lte.prb ?? null, nr: l1?.nr.prb ?? null }
        : undefined,
    downBps: down,
    usablePorts: {
      lte: usablePortCount(spa?.lte_rsrp, ah.lte),
      nr: usablePortCount(spa?.nr_rsrp, ah.nr),
    },
    antenna: { lte: ah.lte, nr: ah.nr },
    l1Enabled: enabled,
    networkType: status.network?.type ?? "",
  };
}
