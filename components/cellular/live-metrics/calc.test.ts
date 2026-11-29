import { describe, expect, it } from "bun:test";

import {
  groupBeamsByPci,
  histogram,
  lteCeilingBps,
  lteMaxPrb,
  lteTaDistanceM,
  nrBitsPerRe,
  nrCeilingBps,
  nrMaxPrb,
  nrTaDistanceM,
  nrTaStepM,
  prbShare,
  scatterPoints,
  sortBeams,
  spectralEfficiency,
} from "./calc";

describe("timing advance", () => {
  it("LTE: one TA step is 78.125 m one-way", () => {
    expect(lteTaDistanceM(0)).toBe(0);
    expect(lteTaDistanceM(1)).toBeCloseTo(78.125, 3);
    expect(lteTaDistanceM(10)).toBeCloseTo(781.25, 2);
  });
  it("LTE: an index outside 0-1282 is not a distance", () => {
    expect(lteTaDistanceM(-1)).toBeNull();
    expect(lteTaDistanceM(1283)).toBeNull();
    expect(lteTaDistanceM(null)).toBeNull();
  });
  it("NR: N_TA in Tc, sign ignored, 512 units is about 39 m", () => {
    expect(nrTaDistanceM(512)).toBeCloseTo(39.06, 1);
    expect(nrTaDistanceM(-512)).toBeCloseTo(39.06, 1);
    expect(nrTaDistanceM(null)).toBeNull();
  });
  it("NR: resolution is 16*64*Tc*c/2/2^mu", () => {
    expect(nrTaStepM(15)).toBeCloseTo(78.125, 3);
    expect(nrTaStepM(30)).toBeCloseTo(39.0625, 3);
    expect(nrTaStepM(60)).toBeCloseTo(19.53125, 3);
    expect(nrTaStepM(120)).toBeCloseTo(9.765625, 4);
    expect(nrTaStepM(45)).toBeNull();
    expect(nrTaStepM(null)).toBeNull();
  });
});

describe("resource blocks", () => {
  it("looks up LTE and NR FR1 totals", () => {
    expect(lteMaxPrb(20)).toBe(100);
    expect(lteMaxPrb(1.4)).toBe(6);
    expect(lteMaxPrb(7)).toBeNull();
    expect(nrMaxPrb(100, 30)).toBe(273);
    expect(nrMaxPrb(50, 30)).toBe(133);
    expect(nrMaxPrb(20, 15)).toBe(106);
    expect(nrMaxPrb(100, 15)).toBeNull();
    expect(nrMaxPrb(null, 30)).toBeNull();
  });
  it("prbShare is a percentage, capped, null without both numbers", () => {
    expect(prbShare(133, 266)).toBe(50);
    expect(prbShare(300, 273)).toBe(100);
    expect(prbShare(null, 273)).toBeNull();
    expect(prbShare(10, 0)).toBeNull();
  });
});

describe("spectral efficiency estimate", () => {
  it("reads 38.214 Table 5.1.3.1-2", () => {
    expect(nrBitsPerRe(0)).toBeCloseTo(0.2344, 3);
    expect(nrBitsPerRe(10)).toBeCloseTo(2.5703, 3);
    expect(nrBitsPerRe(20)).toBeCloseTo(5.332, 3);
    expect(nrBitsPerRe(27)).toBeCloseTo(7.4063, 3);
    expect(nrBitsPerRe(28)).toBeNull();
    expect(nrBitsPerRe(null)).toBeNull();
  });
  it("NR: 4 layers, MCS 27, 100 MHz at 30 kHz is ~2.3 Gbit/s on FDD-style slots", () => {
    const bps = nrCeilingBps({ mcs: 27, ri: 4, prb: 273, scsKhz: 30, tdd: false }) as number;
    expect(bps / 1e9).toBeGreaterThan(2.2);
    expect(bps / 1e9).toBeLessThan(2.45);
  });
  it("NR: TDD applies the downlink share, a missing rank reads as one layer", () => {
    const fdd = nrCeilingBps({ mcs: 20, ri: 1, prb: 133, scsKhz: 30, tdd: false }) as number;
    const tdd = nrCeilingBps({ mcs: 20, ri: null, prb: 133, scsKhz: 30, tdd: true }) as number;
    expect(tdd / fdd).toBeCloseTo(0.75, 5);
  });
  it("NR: nothing without an MCS, an SCS or PRBs", () => {
    expect(nrCeilingBps({ mcs: null, ri: 2, prb: 100, scsKhz: 30, tdd: true })).toBeNull();
    expect(nrCeilingBps({ mcs: 5, ri: 2, prb: 100, scsKhz: null, tdd: true })).toBeNull();
    expect(nrCeilingBps({ mcs: 5, ri: 2, prb: 0, scsKhz: 30, tdd: true })).toBeNull();
  });
  it("LTE: MCS 28, 100 PRB is the 75.376 Mbit/s single-layer peak, two layers double it", () => {
    expect(lteCeilingBps({ mcs: 28, ri: 1, prb: 100, tdd: false })).toBe(75_376_000);
    expect(lteCeilingBps({ mcs: 28, ri: 2, prb: 100, tdd: false })).toBe(150_752_000);
    expect(lteCeilingBps({ mcs: 29, ri: 1, prb: 100, tdd: false })).toBeNull();
  });
  it("bit/s per Hz", () => {
    expect(spectralEfficiency(150_752_000, 20)).toBeCloseTo(7.5376, 4);
    expect(spectralEfficiency(null, 20)).toBeNull();
    expect(spectralEfficiency(1e6, 0)).toBeNull();
  });
});

describe("histogram", () => {
  it("one bin per integer, percentages of the counted readings", () => {
    const h = histogram([1, 1, 2, 4, null, undefined], { min: 1, max: 4 });
    expect(h.n).toBe(4);
    expect(h.bins.map((b) => b.count)).toEqual([2, 1, 0, 1]);
    expect(h.bins[0].pct).toBe(50);
    expect(h.bins.reduce((s, b) => s + b.pct, 0)).toBeCloseTo(100, 6);
  });
  it("clamps an out-of-span reading into the edge bin", () => {
    const h = histogram([-3, 99], { min: 0, max: 5 });
    expect(h.bins[0].count).toBe(1);
    expect(h.bins[5].count).toBe(1);
  });
  it("wider bins are labelled by range", () => {
    const h = histogram([0, 3, 4, 9], { min: 0, max: 8, step: 4 });
    expect(h.bins.map((b) => b.label)).toEqual(["0–3", "4–7", "8–11"]);
    expect(h.bins.map((b) => b.count)).toEqual([2, 1, 1]);
  });
  it("no readings: zero bins' percentages, n 0", () => {
    const h = histogram([null, null], { min: 0, max: 3 });
    expect(h.n).toBe(0);
    expect(h.bins.every((b) => b.pct === 0)).toBe(true);
  });
});

describe("SSB beams", () => {
  const beams: [number | null, number | null, number | null, number | null][] = [
    [47, 0, -80, -11],
    [47, 4, -95, -14],
    [47, 6, -85, -12],
    [45, 0, -104, -15],
    [776, 2, -110, -18],
    [null, 1, -50, -5],
  ];
  it("sorts strongest first and drops rows with no PCI", () => {
    const rows = sortBeams(beams);
    expect(rows.map((r) => [r.pci, r.beam])).toEqual([
      [47, 0], [47, 6], [47, 4], [45, 0], [776, 2],
    ]);
  });
  it("groups by PCI: best beam, beam count, serving first", () => {
    const cells = groupBeamsByPci(beams, 47);
    expect(cells.map((c) => c.pci)).toEqual([47, 45, 776]);
    expect(cells[0]).toEqual({ pci: 47, bestRsrp: -80, bestRsrq: -11, beams: 3, role: "serving" });
    expect(cells[1].role).toBe("neighbour");
    expect(cells[1].beams).toBe(1);
  });
  it("an unknown serving PCI leaves every cell a neighbour, strongest first", () => {
    const cells = groupBeamsByPci(beams, null);
    expect(cells.every((c) => c.role === "neighbour")).toBe(true);
    expect(cells[0].pci).toBe(47);
  });
});

describe("scatterPoints", () => {
  it("keeps only complete pairs", () => {
    const rows = [
      { a: 1, b: 2 },
      { a: null, b: 3 },
      { a: 4, b: undefined },
      { a: 5, b: 6 },
    ];
    expect(scatterPoints(rows, (r) => r.a, (r) => r.b)).toEqual([
      { x: 1, y: 2 },
      { x: 5, y: 6 },
    ]);
  });
  it("thins evenly past the limit", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ a: i, b: i }));
    const out = scatterPoints(rows, (r) => r.a, (r) => r.b, 100);
    expect(out.length).toBe(100);
    expect(out[0].x).toBe(0);
    expect(out[99].x).toBeGreaterThan(900);
  });
});
