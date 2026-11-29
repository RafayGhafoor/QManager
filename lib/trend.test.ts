import { describe, expect, it } from "bun:test";

import type { CarrierSeries } from "@/types/cell-history";
import {
  TREND_SPECS,
  pickCarrier,
  computeTrend,
  formatTrendDelta,
  type TrendPoint,
} from "./trend";

const END = 1_800_000_000;

/** One point a minute, oldest first, `count` points ending at END. */
function series(count: number, value: (minutesAgo: number) => number | null): TrendPoint[] {
  return Array.from({ length: count }, (_, i) => {
    const minutesAgo = count - 1 - i;
    return { ts: END - minutesAgo * 60, v: value(minutesAgo) };
  });
}

describe("computeTrend", () => {
  it("reads a rising RSRP as up and better", () => {
    // 45 min ago -110 dBm, the last 15 min -100 dBm.
    const pts = series(60, (m) => (m < 15 ? -100 : -110));
    const t = computeTrend(pts, END, TREND_SPECS.rsrp);
    expect(t).not.toBeNull();
    expect(t!.direction).toBe("up");
    expect(t!.verdict).toBe("better");
    expect(Math.round(t!.delta)).toBe(10);
  });

  it("reads rising latency as up but worse", () => {
    const pts = series(60, (m) => (m < 15 ? 80 : 30));
    const t = computeTrend(pts, END, TREND_SPECS.latency)!;
    expect(t.direction).toBe("up");
    expect(t.verdict).toBe("worse");
  });

  it("reads falling latency as down and better", () => {
    const pts = series(60, (m) => (m < 15 ? 20 : 60));
    const t = computeTrend(pts, END, TREND_SPECS.latency)!;
    expect(t.direction).toBe("down");
    expect(t.verdict).toBe("better");
  });

  it("holds a change inside the dead-band as flat", () => {
    const pts = series(60, (m) => (m < 15 ? -100.4 : -100));
    const t = computeTrend(pts, END, TREND_SPECS.rsrp)!;
    expect(t.direction).toBe("flat");
    expect(t.verdict).toBe("same");
    // SINR needs 2 dB, so 1.5 dB is still flat there.
    const sinr = series(60, (m) => (m < 15 ? 11.5 : 10));
    expect(computeTrend(sinr, END, TREND_SPECS.sinr)!.direction).toBe("flat");
    expect(computeTrend(sinr, END, { ...TREND_SPECS.sinr, deadband: 1 })!.direction).toBe("up");
  });

  it("returns null without enough data on either side", () => {
    expect(computeTrend([], END, TREND_SPECS.rsrp)).toBeNull();
    expect(computeTrend(null, END, TREND_SPECS.rsrp)).toBeNull();
    // Only 12 minutes of history: no prior window to compare with.
    expect(computeTrend(series(12, () => -100), END, TREND_SPECS.rsrp)).toBeNull();
    // Plenty of history but the recent quarter hour is silent.
    const gap = series(60, (m) => (m < 14 ? null : -100));
    expect(computeTrend(gap, END, TREND_SPECS.rsrp)).toBeNull();
  });

  it("ignores null readings and anything outside the hour", () => {
    const pts: TrendPoint[] = [
      ...series(60, (m) => (m < 15 ? -100 : -110)),
      { ts: END - 7200, v: -40 }, // two hours ago: out of the window
      { ts: END + 600, v: -40 }, // after the anchor: out of the window
    ];
    const t = computeTrend(pts, END, TREND_SPECS.rsrp)!;
    expect(Math.round(t.priorMean)).toBe(-110);
    expect(Math.round(t.recentMean)).toBe(-100);
  });

  it("refuses a missing anchor", () => {
    expect(computeTrend(series(60, () => -100), null, TREND_SPECS.rsrp)).toBeNull();
    expect(computeTrend(series(60, () => -100), Number.NaN, TREND_SPECS.rsrp)).toBeNull();
  });
});

describe("formatTrendDelta", () => {
  it("signs whole units", () => {
    expect(formatTrendDelta(3.4)).toBe("+3");
    expect(formatTrendDelta(-2.6)).toBe("-3");
    expect(formatTrendDelta(0.2)).toBe("0");
  });
});

const carrier = (over: Partial<CarrierSeries>): CarrierSeries => ({
  key: "L:3:1650",
  tech: "LTE",
  band: 3,
  arfcn: 1650,
  bw_mhz: 20,
  role_pct_pcc: 0,
  samples: 50,
  rsrp: [],
  rsrq: [],
  sinr: [],
  rssi: [],
  ...over,
});

describe("pickCarrier", () => {
  const list = [
    carrier({ arfcn: 1650, role_pct_pcc: 20, samples: 60 }),
    carrier({ arfcn: 250, role_pct_pcc: 80, samples: 55 }),
    carrier({ key: "N:41:509070", tech: "NR", band: 41, arfcn: 509070, samples: 40 }),
    carrier({ key: "N:78:632640", tech: "NR", band: 78, arfcn: 632640, samples: 90 }),
  ];

  it("prefers the channel the card shows", () => {
    expect(pickCarrier(list, "LTE", 1650)?.arfcn).toBe(1650);
    expect(pickCarrier(list, "NR", 509070)?.arfcn).toBe(509070);
  });

  it("falls back to the usual primary, then the busiest carrier", () => {
    expect(pickCarrier(list, "LTE", 9999)?.arfcn).toBe(250);
    expect(pickCarrier(list, "NR", null)?.arfcn).toBe(632640);
  });

  it("is null when the technology has no history", () => {
    expect(pickCarrier(list.slice(0, 2), "NR", 509070)).toBeNull();
    expect(pickCarrier(null, "LTE", 1)).toBeNull();
  });
});
