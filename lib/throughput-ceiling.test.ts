import { describe, expect, it } from "bun:test";

import { antennaHealth } from "@/lib/antenna-health";
import {
  carrierRateBps,
  ceilingInputFromStatus,
  computeCeiling,
  defaultNrScs,
  isTddBand,
  limitingFactors,
  lteResourceBlocks,
  mcsEfficiency,
  mcsEntry,
  mcsFromSinr,
  nrResourceBlocks,
  type CeilingInput,
} from "./throughput-ceiling";

const healthy = antennaHealth([-90, -91, -92, -93], [-90, -91, -92, -93]);
const imbalanced = antennaHealth([-90, -91, -92, -93], [-80, -82, -125, -126]);

function base(over: Partial<CeilingInput> = {}): CeilingInput {
  return {
    carriers: [{ rat: "nr", band: "N41", bandwidthMhz: 50, sinr: 20 }],
    lte: { mcs: null, layers: null },
    nr: { mcs: 27, layers: 2 },
    nrScs: 30,
    prbShare: null,
    prbSrc: null,
    downBps: null,
    usablePorts: { lte: 4, nr: 4 },
    antenna: { lte: healthy.lte, nr: healthy.nr },
    l1Enabled: true,
    networkType: "5G-NSA",
    ...over,
  };
}

describe("tables", () => {
  it("resource blocks match TS 38.101-1 and TS 36.101", () => {
    expect(nrResourceBlocks(50, 30)).toBe(133);
    expect(nrResourceBlocks(100, 30)).toBe(273);
    expect(nrResourceBlocks(20, 15)).toBe(106);
    expect(nrResourceBlocks(7, 30)).toBeNull();
    expect(nrResourceBlocks(50, 120)).toBeNull();
    expect(lteResourceBlocks(10)).toBe(50);
    expect(lteResourceBlocks(20)).toBe(100);
    expect(lteResourceBlocks(12)).toBeNull();
  });

  it("MCS 27 is 256QAM at 948/1024 and 28+ carries nothing", () => {
    expect(mcsEntry(27)).toEqual({ qm: 8, rate: 948 / 1024 });
    expect(mcsEntry(0)).toEqual({ qm: 2, rate: 120 / 1024 });
    expect(mcsEntry(28)).toBeNull();
    expect(mcsEntry(-1)).toBeNull();
    expect(mcsEntry(null)).toBeNull();
  });

  it("efficiency rises with the MCS index", () => {
    for (let i = 1; i <= 27; i++) {
      expect(mcsEfficiency(i)!).toBeGreaterThan(mcsEfficiency(i - 1)!);
    }
  });

  it("knows TDD bands and default spacing", () => {
    expect(isTddBand("nr", "N41")).toBe(true);
    expect(isTddBand("nr", "N78")).toBe(true);
    expect(isTddBand("nr", "N1")).toBe(false);
    expect(isTddBand("lte", "B1")).toBe(false);
    expect(isTddBand("lte", "B41")).toBe(true);
    expect(defaultNrScs("N41")).toBe(30);
    expect(defaultNrScs("N28")).toBe(15);
  });
});

describe("carrier rate", () => {
  it("n41 50 MHz, 2 layers, MCS 27 is ~569 Mbit/s with every RB and no TDD cut", () => {
    const bps = carrierRateBps({
      rat: "nr", bandwidthMhz: 50, nRb: 133, scsKhz: 30, layers: 2, mcs: 27, tdd: false,
    });
    expect(bps! / 1e6).toBeCloseTo(569.2, 0);
  });

  it("the TDD downlink share scales it to ~421 Mbit/s", () => {
    const bps = carrierRateBps({
      rat: "nr", bandwidthMhz: 50, nRb: 133, scsKhz: 30, layers: 2, mcs: 27, tdd: true,
    });
    expect(bps! / 1e6).toBeCloseTo(421.2, 0);
  });

  it("doubles with the bandwidth class and with the layers", () => {
    const one = carrierRateBps({ rat: "nr", bandwidthMhz: 100, nRb: 273, scsKhz: 30, layers: 1, mcs: 20, tdd: false })!;
    const two = carrierRateBps({ rat: "nr", bandwidthMhz: 100, nRb: 273, scsKhz: 30, layers: 2, mcs: 20, tdd: false })!;
    expect(two / one).toBeCloseTo(2, 6);
  });

  it("LTE 10 MHz, 2 layers, MCS 27 uses 1000 slots/s and the 0.25 overhead", () => {
    const bps = carrierRateBps({
      rat: "lte", bandwidthMhz: 10, nRb: 50, scsKhz: 15, layers: 2, mcs: 27, tdd: false,
    });
    expect(bps! / 1e6).toBeCloseTo(93.3, 0);
  });

  it("refuses an index with no rate", () => {
    expect(
      carrierRateBps({ rat: "nr", bandwidthMhz: 50, nRb: 133, scsKhz: 30, layers: 2, mcs: 30, tdd: false }),
    ).toBeNull();
  });
});

describe("MCS from SINR", () => {
  it("is monotone and capped at the table", () => {
    expect(mcsFromSinr(-5)).toBeLessThan(mcsFromSinr(10)!);
    expect(mcsFromSinr(10)).toBeLessThan(mcsFromSinr(25)!);
    expect(mcsFromSinr(60)).toBe(27);
    expect(mcsFromSinr(null)).toBeNull();
  });
});

describe("computeCeiling", () => {
  it("the worked example: n41 50 MHz, rank 2, MCS 27, 67 % share while downloading", () => {
    const r = computeCeiling(
      base({ prbShare: 0.67, prbSrc: "nr", downBps: 200e6 }),
    )!;
    expect(r.saturated).toBe(true);
    expect(r.fullBps / 1e6).toBeCloseTo(421.2, 0);
    expect(r.expectedBps / 1e6).toBeCloseTo(282.2, 0);
    expect(r.shareApplied).toBe(0.67);
    expect(r.basis).toBe("measured");
  });

  it("ignores the PRB share while the link is not saturated", () => {
    const r = computeCeiling(base({ prbShare: 0.2, prbSrc: "nr", downBps: 1e6 }))!;
    expect(r.shareApplied).toBeNull();
    expect(r.expectedBps).toBe(r.fullBps);
  });

  it("applies the share to the RAT it was read from only", () => {
    const r = computeCeiling(
      base({
        carriers: [
          { rat: "lte", band: "B1", bandwidthMhz: 10, sinr: 15 },
          { rat: "nr", band: "N41", bandwidthMhz: 50, sinr: 20 },
        ],
        lte: { mcs: 27, layers: 2 },
        prbShare: 0.5,
        prbSrc: "nr",
        downBps: 100e6,
      }),
    )!;
    const lte = r.carriers.find((c) => c.rat === "lte")!;
    const nr = r.carriers.find((c) => c.rat === "nr")!;
    expect(r.expectedBps).toBeCloseTo(lte.fullBps + nr.fullBps * 0.5, 3);
  });

  it("estimates MCS and layers when L1 is off, and says so", () => {
    const r = computeCeiling(
      base({ nr: { mcs: null, layers: null }, l1Enabled: false }),
    )!;
    expect(r.basis).toBe("estimated");
    expect(r.carriers[0].layers).toBe(4);
    expect(r.carriers[0].mcs).toBeGreaterThan(15);
  });

  it("is null with nothing to size", () => {
    expect(computeCeiling(base({ carriers: [] }))).toBeNull();
    expect(
      computeCeiling(base({ carriers: [{ rat: "nr", band: "N41", bandwidthMhz: 7, sinr: 20 }] })),
    ).toBeNull();
    expect(
      computeCeiling(
        base({ nr: { mcs: null, layers: null }, carriers: [{ rat: "nr", band: "N41", bandwidthMhz: 50, sinr: null }] }),
      ),
    ).toBeNull();
  });
});

describe("per-RAT PRB (NSA: LTE anchor + NR)", () => {
  const nsa = (over: Partial<CeilingInput> = {}) =>
    base({
      carriers: [
        { rat: "lte", band: "B1", bandwidthMhz: 10, sinr: 10 },
        { rat: "nr", band: "N41", bandwidthMhz: 50, sinr: 20 },
      ],
      lte: { mcs: 20, layers: 2 },
      ...over,
    });

  it("applies each RAT's share to its own carrier while saturated", () => {
    const r = computeCeiling(nsa({ prbUsed: { lte: 25, nr: 100 }, downBps: 200e6 }))!;
    const [lte, nr] = r.carriers;
    expect(lte.nRb).toBe(50);
    expect(lte.share).toBeCloseTo(0.5, 6);
    expect(lte.expectedBps).toBeCloseTo(lte.fullBps * 0.5, 0);
    expect(nr.nRb).toBe(133);
    expect(nr.share).toBeCloseTo(100 / 133, 6);
    expect(r.expectedBps).toBeCloseTo(lte.expectedBps + nr.expectedBps, 0);
    expect(r.fullBps).toBeCloseTo(lte.fullBps + nr.fullBps, 0);
    // the busy-cell figure follows the fastest carrier with a share (NR)
    expect(r.shareApplied).toBeCloseTo(100 / 133, 6);
  });

  it("shows shares but does not scale the ceiling while idle", () => {
    const r = computeCeiling(nsa({ prbUsed: { lte: 6, nr: 2 }, downBps: 50_000 }))!;
    expect(r.carriers[0].share).toBeCloseTo(6 / 50, 6);
    expect(r.carriers[0].expectedBps).toBe(r.carriers[0].fullBps);
    expect(r.expectedBps).toBe(r.fullBps);
    expect(r.shareApplied).toBeNull();
  });

  it("a RAT without a reading keeps its full rate", () => {
    const r = computeCeiling(nsa({ prbUsed: { lte: null, nr: 66.5 }, downBps: 200e6 }))!;
    expect(r.carriers[0].share).toBeNull();
    expect(r.carriers[0].expectedBps).toBe(r.carriers[0].fullBps);
    expect(r.carriers[1].prbUsed).toBe(66.5);
  });

  it("only the first carrier of a RAT carries the reading", () => {
    const r = computeCeiling(
      nsa({
        carriers: [
          { rat: "lte", band: "B1", bandwidthMhz: 10, sinr: 10 },
          { rat: "lte", band: "B3", bandwidthMhz: 20, sinr: 10 },
        ],
        prbUsed: { lte: 25, nr: null },
        downBps: 200e6,
      }),
    )!;
    expect(r.carriers[0].share).toBeCloseTo(0.5, 6);
    expect(r.carriers[1].share).toBeNull();
  });

  it("status adapter reads l1.lte.prb / l1.nr.prb", () => {
    const input = ceilingInputFromStatus({
      network: {
        type: "5G-NSA",
        carrier_components: [
          { type: "PCC", technology: "LTE", band: "B1", bandwidth_mhz: 10, sinr: 3 },
          { type: "SCC", technology: "NR", band: "N41", bandwidth_mhz: 50, sinr: 30 },
        ],
      },
      nr: { scs: 30 },
      l1: {
        enabled: true, age_s: 1,
        lte: { mcs: 20, ri: 2, cqi: 10, ul_mcs: 5, prb: 30, prb_max: 50 },
        nr: { mcs: 27, ri: 2, cqi: 15, ul_mcs: 25, tx_power: 10, prb: 120, prb_max: 133 },
        prb: { mean: 120, max: 133, n_rb: 133, src: "nr" },
        modem_dl_bps: null, modem_ul_bps: null,
      },
    } as never)!;
    expect(input.prbUsed).toEqual({ lte: 30, nr: 120 });
  });
});

describe("limitingFactors", () => {
  it("names the antenna cause behind a low rank and orders by loss", () => {
    const input = base({
      prbShare: 0.67,
      prbSrc: "nr",
      downBps: 200e6,
      usablePorts: { lte: 4, nr: 2 },
      antenna: { lte: imbalanced.lte, nr: imbalanced.nr },
    });
    const r = computeCeiling(input)!;
    const f = limitingFactors(input, r);
    expect(f[0].key).toBe("layers_antenna");
    expect(f[0].params.used).toBe(2);
    expect(f[0].params.max).toBe(4);
    expect(f[0].ports).toEqual([2, 3]);
    expect(f.map((x) => x.key)).toContain("busy");
    expect(f.map((x) => x.key)).toContain("single_carrier");
    for (let i = 1; i < f.length; i++) expect(f[i - 1].loss).toBeGreaterThanOrEqual(f[i].loss);
  });

  it("does not claim a busy cell while idle", () => {
    const input = base({ prbShare: 0.3, prbSrc: "nr", downBps: 100_000 });
    const f = limitingFactors(input, computeCeiling(input)!);
    expect(f.map((x) => x.key)).not.toContain("busy");
  });

  it("flags modulation below 256QAM", () => {
    const input = base({ nr: { mcs: 15, layers: 4 } });
    const f = limitingFactors(input, computeCeiling(input)!);
    const m = f.find((x) => x.key === "modulation")!;
    expect(m.params.modulation).toBe("64QAM");
  });

  it("has no layer factor at full rank and 256QAM", () => {
    const input = base({
      nr: { mcs: 27, layers: 4 },
      carriers: [{ rat: "nr", band: "N41", bandwidthMhz: 100, sinr: 25 }],
    });
    expect(limitingFactors(input, computeCeiling(input)!)).toEqual([]);
  });

  it("reports an LTE-only link", () => {
    const input = base({
      carriers: [{ rat: "lte", band: "B3", bandwidthMhz: 20, sinr: 15 }],
      lte: { mcs: 22, layers: 2 },
      usablePorts: { lte: 2, nr: 0 },
      networkType: "LTE",
    });
    expect(limitingFactors(input, computeCeiling(input)!).map((x) => x.key)).toContain("lte_only");
  });

  it("falls back to an antenna factor when there is no rank", () => {
    const input = base({
      nr: { mcs: null, layers: null },
      usablePorts: { lte: 4, nr: 2 },
      antenna: { lte: imbalanced.lte, nr: imbalanced.nr },
      l1Enabled: false,
    });
    const f = limitingFactors(input, computeCeiling(input)!);
    expect(f.map((x) => x.key)).toContain("antenna");
  });
});

describe("ceilingInputFromStatus", () => {
  it("returns null without carriers", () => {
    expect(ceilingInputFromStatus(null)).toBeNull();
    expect(
      ceilingInputFromStatus({ network: { carrier_components: [] } } as never),
    ).toBeNull();
  });

  it("reads share, rate and ports from a status snapshot", () => {
    const status = {
      network: {
        type: "5G-NSA",
        carrier_components: [
          { type: "PCC", technology: "LTE", band: "B1", bandwidth_mhz: 10, sinr: 12 },
          { type: "SCC", technology: "NR", band: "N41", bandwidth_mhz: 50, sinr: 18 },
        ],
      },
      nr: { scs: 30 },
      signal_per_antenna: {
        lte_rsrp: [-90, -91, -92, -93],
        nr_rsrp: [-80, -82, -125, -126],
      },
      traffic: { rx_bps: 150e6 },
      l1: {
        enabled: true,
        lte: { mcs: 20, ri: 2 },
        nr: { mcs: 27, ri: 2 },
        prb: { mean: 89, n_rb: 133, src: "nr" },
        modem_dl_bps: null,
      },
    };
    const input = ceilingInputFromStatus(status as never)!;
    expect(input.prbShare).toBeCloseTo(89 / 133, 6);
    expect(input.prbSrc).toBe("nr");
    expect(input.downBps).toBe(150e6);
    expect(input.usablePorts).toEqual({ lte: 4, nr: 2 });
    expect(input.nr.mcs).toBe(27);
  });

  it("drops L1 values while the sampler is off", () => {
    const input = ceilingInputFromStatus({
      network: {
        type: "LTE",
        carrier_components: [{ type: "PCC", technology: "LTE", band: "B1", bandwidth_mhz: 10, sinr: 12 }],
      },
      l1: { enabled: false, lte: { mcs: 20, ri: 2 }, nr: {}, prb: {} },
    } as never)!;
    expect(input.l1Enabled).toBe(false);
    expect(input.lte.mcs).toBeNull();
    expect(input.prbShare).toBeNull();
  });
});
