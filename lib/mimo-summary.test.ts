import { describe, expect, test } from "bun:test";
import { mimoParts } from "./mimo-summary";
import {
  heldPort,
  recentPortCount,
  recordAntennaSignal,
  resetRxHoldForTests,
} from "./rx-hold";
import type { SignalPerAntenna } from "@/types/modem-status";

const sig = (nr: number[], lte = [-84, -113, -102, -75]): SignalPerAntenna =>
  ({
    lte_rsrp: lte,
    lte_rsrq: [-15, -17, -17, -12],
    lte_sinr: [-3, -5, -4, 2],
    nr_rsrp: nr,
    nr_rsrq: nr.map((v) => (v <= -140 ? null : -10)),
    nr_sinr: nr.map((v) => (v <= -140 ? null : 20)),
  }) as unknown as SignalPerAntenna;

describe("mimoParts", () => {
  test("NSA without an NR part gains a derived NR part", () => {
    expect(mimoParts({ mimo: "LTE 1x2", networkType: "5G-NSA", nrRank: 2, nrRxPorts: 4 })).toEqual([
      { kind: "raw", text: "LTE 1x2" },
      { kind: "nr_derived", layers: 2, rx: 4 },
    ]);
  });
  test("an NR part from the modem is kept and not duplicated", () => {
    expect(mimoParts({ mimo: "LTE 1x2 | NR 2x4", networkType: "5G-SA", nrRank: 4, nrRxPorts: 4 })).toEqual([
      { kind: "raw", text: "LTE 1x2" },
      { kind: "raw", text: "NR 2x4" },
    ]);
  });
  test("LTE only: no NR part", () => {
    expect(mimoParts({ mimo: "LTE 1x2", networkType: "LTE", nrRank: 2, nrRxPorts: 4 })).toHaveLength(1);
  });
  test("no rank: no derived part; unknown rx stays null", () => {
    expect(mimoParts({ mimo: "-", networkType: "5G-NSA", nrRank: null, nrRxPorts: 4 })).toEqual([]);
    expect(mimoParts({ mimo: "", networkType: "5G-NSA", nrRank: 1, nrRxPorts: 0 })).toEqual([
      { kind: "nr_derived", layers: 1, rx: null },
    ]);
  });
});

describe("rx-hold", () => {
  test("idle 2-port reading keeps the last 4-port values", () => {
    resetRxHoldForTests();
    recordAntennaSignal(sig([-59, -91, -90, -61]), 1_000);
    recordAntennaSignal(sig([-59, -92, -140, -140]), 61_000);
    expect(heldPort("nr", 0, 61_000)?.at).toBe(61_000);
    expect(heldPort("nr", 2, 61_000)).toEqual({ rsrp: -90, rsrq: -10, sinr: 20, at: 1_000 });
    expect(recentPortCount("nr", 61_000)).toBe(4);
  });
  test("a hold older than the window is dropped", () => {
    resetRxHoldForTests();
    recordAntennaSignal(sig([-59, -91, -90, -61]), 0);
    recordAntennaSignal(sig([-59, -92, -140, -140]), 31 * 60 * 1000);
    expect(heldPort("nr", 3, 31 * 60 * 1000)).toBeNull();
    expect(recentPortCount("nr", 31 * 60 * 1000)).toBe(2);
  });
});
