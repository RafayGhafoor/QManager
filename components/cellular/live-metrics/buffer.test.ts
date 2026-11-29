import { describe, expect, it } from "bun:test";

import type { RfLiveSnapshot } from "@/types/rf-live";

import {
  GAP_SECONDS,
  RING_CAPACITY,
  lastValue,
  peak,
  recentMean,
  pointFromSnapshot,
  pushPoint,
  toRows,
  windowPoints,
  type RfPoint,
} from "./buffer";

const tx = { pusch: 17, pucch: -13, srs: null, prach: 4 };

function snap(seq: number, over: Partial<RfLiveSnapshot> = {}): RfLiveSnapshot {
  return {
    success: true,
    available: true,
    v: 1,
    ts: 1_795_800_000 + seq,
    mono: 100 + seq,
    seq,
    slow_mono: 100,
    rat: "NSA",
    state: "CONNECT",
    lte: {
      band: 1, earfcn: 250, pci: 104, bw_mhz: 10, rsrp: -75, rsrq: -11, rssi: -46, sinr: 4,
      cqi: 5, ri: 1, mcs: 8, pmi: 0, ul_mcs: 5, prb: 6, tx, ta: 3, ant: [-85, -124, -118, -75],
    },
    nr: null,
    traffic: { iface: "rmnet_mhi0.1", rx_bps: 2_000_000, tx_bps: null },
    ...over,
  };
}

describe("pointFromSnapshot", () => {
  it("flattens the legs, keeps absent legs as null and never as zero", () => {
    const p = pointFromSnapshot(snap(1), 50) as RfPoint;
    expect(p.lte_rsrp).toBe(-75);
    expect(p.lte_tx).toBe(17);
    expect(p.nr_rsrp).toBeNull();
    expect(p.nr_mcs).toBeNull();
    expect(p.dl_bps).toBe(2_000_000);
    expect(p.ul_bps).toBeNull();
    expect(p.t).toBe(50);
  });
  it("an error snapshot has no point", () => {
    expect(pointFromSnapshot(snap(1, { error: "busy" }), 50)).toBeNull();
  });
});

describe("pushPoint", () => {
  const p = (seq: number, t = seq): RfPoint => pointFromSnapshot(snap(seq), t) as RfPoint;
  it("drops the same second polled twice", () => {
    const a = pushPoint([], p(1));
    expect(pushPoint(a, p(1, 1.5))).toBe(a);
    expect(pushPoint(a, p(2)).length).toBe(2);
  });
  it("keeps a restarted sampler's seq 1", () => {
    let pts = pushPoint([], p(5));
    pts = pushPoint(pts, { ...p(1), mono: 3 });
    expect(pts.length).toBe(2);
  });
  it("caps at the ring capacity, oldest out", () => {
    let pts: RfPoint[] = [];
    for (let i = 1; i <= RING_CAPACITY + 25; i++) pts = pushPoint(pts, p(i));
    expect(pts.length).toBe(RING_CAPACITY);
    expect(pts[0].seq).toBe(26);
    expect(pts[pts.length - 1].seq).toBe(RING_CAPACITY + 25);
  });
});

describe("windowPoints / toRows", () => {
  const pts = [1, 2, 3, 10, 11].map((s) => pointFromSnapshot(snap(s), s) as RfPoint);
  it("slices by time", () => {
    expect(windowPoints(pts, 5, 11).map((q) => q.seq)).toEqual([10, 11]);
  });
  it("cuts a null row into a silence longer than the gap threshold", () => {
    const rows = toRows(pts, { rsrp: (q) => q.lte_rsrp });
    expect(rows.length).toBe(pts.length + 1);
    const gap = rows[3];
    expect(gap.rsrp).toBeNull();
    expect(gap.ts).toBe(6.5);
    expect(10 - 3).toBeGreaterThan(GAP_SECONDS);
  });
  it("rows carry ts in seconds and ms for the time axis", () => {
    const rows = toRows(pts.slice(0, 1), { rsrp: (q) => q.lte_rsrp });
    expect(rows[0].ts).toBe(1);
    expect(rows[0].ms).toBe(1000);
  });
});

describe("lastValue / peak", () => {
  const mk = (seq: number, dl: number | null) =>
    ({ ...(pointFromSnapshot(snap(seq), seq) as RfPoint), dl_bps: dl });
  it("skips trailing nulls and ignores them for the peak", () => {
    const pts = [mk(1, 5), mk(2, 9), mk(3, null)];
    expect(lastValue(pts, "dl_bps")).toBe(9);
    expect(peak(pts, "dl_bps")).toBe(9);
    expect(peak([mk(1, null)], "dl_bps")).toBeNull();
  });
});

describe("recentMean", () => {
  const mk = (seq: number, mcs: number | null) =>
    ({ ...(pointFromSnapshot(snap(seq), seq) as RfPoint), lte_mcs: mcs });
  it("averages the newest readings and skips nulls", () => {
    const pts = [mk(1, 100), mk(2, 10), mk(3, null), mk(4, 20)];
    expect(recentMean(pts, "lte_mcs", 2)).toBe(15);
    expect(recentMean(pts, "lte_mcs", 10)).toBeCloseTo(130 / 3, 6);
    expect(recentMean([mk(1, null)], "lte_mcs")).toBeNull();
  });
});
