import { describe, expect, it } from "bun:test";
import {
  CHART_MAX_POINTS,
  buildChart,
  choiceFromSchedule,
  intervalForChoice,
  snapChips,
} from "./speedtest-history";
import type { SpeedtestHistoryRow } from "@/types/speedtest";

const row = (over: Partial<SpeedtestHistoryRow> = {}): SpeedtestHistoryRow => ({
  ts: 1_795_800_000,
  trigger: "manual",
  dl_bps: 100_000_000,
  ul_bps: 20_000_000,
  ping_ms: 20,
  jitter_ms: 1,
  server: "S",
  bytes_dl: 1,
  bytes_ul: 1,
  snap: null,
  ...over,
});

describe("buildChart", () => {
  it("needs two placeable rows", () => {
    expect(buildChart([])).toBeNull();
    expect(buildChart([row()])).toBeNull();
    expect(buildChart([row({ ts: 0 }), row({ ts: 0 })])).toBeNull();
  });

  it("never plots a row whose clock was never set", () => {
    const m = buildChart([row({ ts: 0 }), row({ ts: 1_795_800_000 }), row({ ts: 1_795_803_600 })]);
    expect(m?.points.length).toBe(2);
    expect(m?.startMs).toBe(1_795_800_000_000);
    expect(m?.endMs).toBe(1_795_803_600_000);
  });

  it("converts bits per second to Mbps and rounds the ceiling up to a step", () => {
    const m = buildChart([row({ ts: 1_795_800_000 }), row({ ts: 1_795_803_600, dl_bps: 340_000_000 })]);
    expect(m?.points[0].dl).toBe(100);
    expect(m?.points[0].ul).toBe(20);
    expect(m?.yMax).toBe(400);
  });

  it("keeps only the newest points and flags a multi-day span", () => {
    const rows = Array.from({ length: CHART_MAX_POINTS + 10 }, (_, i) =>
      row({ ts: 1_795_000_000 + i * 7200 }),
    );
    const m = buildChart(rows);
    expect(m?.points.length).toBe(CHART_MAX_POINTS);
    expect(m?.points[0].ts).toBe(1_795_000_000 + 10 * 7200);
    expect(m?.longSpan).toBe(true);
  });

  it("is a clock-time axis within a day", () => {
    const m = buildChart([row({ ts: 1_795_800_000 }), row({ ts: 1_795_810_000 })]);
    expect(m?.longSpan).toBe(false);
  });
});

describe("snapChips", () => {
  it("is empty without a snapshot", () => {
    expect(snapChips(row())).toEqual([]);
  });

  it("renders only the readings that exist", () => {
    const chips = snapChips(
      row({
        snap: {
          rat: "NSA", lte_rsrp: -75, lte_sinr: 12, nr_rsrp: -88, nr_sinr: 9.5,
          nr_band: "n41", ca: 2, prb_mean: 120.4, nr_mcs: 14, nr_ri: 2,
        },
      }),
    );
    expect(chips.map((c) => c.text)).toEqual([
      "NSA · n41",
      "LTE -75 dBm · 12 dB",
      "NR -88 dBm · 9.5 dB",
      "CA 2",
      "PRB 120 · MCS 14 · RI 2",
    ]);
    const sparse = snapChips(
      row({
        snap: {
          rat: "LTE", lte_rsrp: -90, lte_sinr: null, nr_rsrp: null, nr_sinr: null,
          nr_band: null, ca: 1, prb_mean: null, nr_mcs: null, nr_ri: null,
        },
      }),
    );
    expect(sparse.map((c) => c.text)).toEqual(["LTE", "LTE -90 dBm"]);
  });
});

describe("schedule choice", () => {
  const s = { enabled: true, interval_h: 12 as const, next_ts: null };
  it("maps the schedule to the control value and back", () => {
    expect(choiceFromSchedule(null)).toBe("off");
    expect(choiceFromSchedule({ ...s, enabled: false })).toBe("off");
    expect(choiceFromSchedule(s)).toBe("12");
    expect(intervalForChoice("4", s)).toBe(4);
    expect(intervalForChoice("off", s)).toBe(12);
    expect(intervalForChoice("off", null)).toBe(6);
  });
});
