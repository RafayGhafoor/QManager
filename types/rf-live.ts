// =============================================================================
// rf-live.ts - the Live RF snapshot (cellular/rf_live.sh GET)
// =============================================================================
// One whole-file snapshot the sampler publishes every second. `null` is "not
// reported" (the modem's -32768 included), never zero. The slow half (carriers,
// per-antenna RSRP, SSB beams, timing advance, path loss) is re-read every third
// second; `slow_mono` is the sampler uptime of that read.
// =============================================================================

export type RfRat = "LTE" | "NSA" | "SA";

export interface RfTxPower {
  pusch: number | null;
  pucch: number | null;
  srs: number | null;
  prach: number | null;
}

/** Four per-antenna RSRP values in ANTENNA_PORTS order, or null. */
export type RfAntennas = (number | null)[] | null;

export interface RfLteLeg {
  band: number | null;
  earfcn: number | null;
  pci: number | null;
  bw_mhz: number | null;
  rsrp: number | null;
  rsrq: number | null;
  rssi: number | null;
  sinr: number | null;
  cqi: number | null;
  ri: number | null;
  mcs: number | null;
  pmi: number | null;
  ul_mcs: number | null;
  prb: number | null;
  tx: RfTxPower;
  ta: number | null;
  ant: RfAntennas;
}

export interface RfNrLeg {
  band: number | null;
  arfcn: number | null;
  pci: number | null;
  bw_mhz: number | null;
  scs_khz: number | null;
  rsrp: number | null;
  rsrq: number | null;
  sinr: number | null;
  cqi: number | null;
  ri: number | null;
  mcs: number | null;
  pmi: number | null;
  ul_mcs: number | null;
  prb: number | null;
  tx: RfTxPower;
  ta: number | null;
  pathloss: number | null;
  ant: RfAntennas;
}

/** [pci, beam, rsrp, rsrq] */
export type RfBeam = [number | null, number | null, number | null, number | null];

export interface RfCarrier {
  type: "PCC" | "SCC";
  tech: "LTE" | "NR";
  band: string;
  earfcn: number | null;
  bw_mhz: number | null;
  pci: number | null;
  rsrp: number | null;
  rsrq: number | null;
  rssi: number | null;
  sinr: number | null;
}

export interface RfLiveSnapshot {
  success: true;
  available: true;
  v: 1;
  ts: number;
  mono: number;
  seq: number;
  slow_mono: number | null;
  /** Set (and every data field absent) when the modem could not be read this second. */
  error?: "busy" | "scan" | "not_ready" | "timeout" | "failed";
  rat?: RfRat | null;
  state?: string | null;
  rrc?: { rat: string | null; state: number } | null;
  lte?: RfLteLeg | null;
  nr?: RfNrLeg | null;
  modem?: { dl_bps: number | null; ul_bps: number | null };
  beams?: RfBeam[];
  carriers?: RfCarrier[];
  traffic?: { iface: string | null; rx_bps: number | null; tx_bps: number | null };
}

export type RfLiveEnvelope =
  | RfLiveSnapshot
  | { success: true; available: false }
  | { success: false; error?: string };

/** The connection state of the hook, as the page words it. */
export type RfLiveStatus =
  | "connecting"
  | "live"
  | "stale"
  | "modem_busy"
  | "paused"
  | "hidden"
  | "unavailable";
