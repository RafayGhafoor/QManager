import { describe, expect, it } from "bun:test";

import {
  TRAFFIC_MAX_SAMPLES,
  TRAFFIC_STORAGE_KEY,
  TRAFFIC_WINDOW_MS,
  createTrafficHistoryStore,
  nearestSample,
  niceCeiling,
  summarizeTraffic,
  type TrafficStorage,
} from "./traffic-history-store";

function memStorage(): TrafficStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const T0 = 1_700_000_000_000;
const push = (
  s: ReturnType<typeof createTrafficHistoryStore>,
  i: number,
  rx: number | null = 1e6,
  tx: number | null = 1e5,
) => s.push({ at: T0 + i * 2000, dts: 1000 + i * 2, rx, tx });

describe("traffic history store", () => {
  it("keeps samples in order and replaces the snapshot on each push", () => {
    const s = createTrafficHistoryStore();
    const a = s.getSnapshot();
    push(s, 0);
    const b = s.getSnapshot();
    push(s, 1);
    const c = s.getSnapshot();
    expect(a).not.toBe(b);
    expect(b).not.toBe(c);
    expect(c.map((x) => x.at)).toEqual([T0, T0 + 2000]);
  });

  it("ignores null rates and a re-delivered device sample", () => {
    const s = createTrafficHistoryStore();
    expect(push(s, 0, null, 1)).toBe(false);
    expect(push(s, 0, 1, null)).toBe(false);
    expect(push(s, 0)).toBe(true);
    expect(s.push({ at: T0 + 500, dts: 1000, rx: 5, tx: 5 })).toBe(false);
    expect(s.getSnapshot().length).toBe(1);
  });

  it("dedupes on the browser clock when the device sent no timestamp", () => {
    const s = createTrafficHistoryStore();
    expect(s.push({ at: T0, dts: null, rx: 1, tx: 1 })).toBe(true);
    expect(s.push({ at: T0 + 100, dts: null, rx: 1, tx: 1 })).toBe(false);
    expect(s.push({ at: T0 + 2000, dts: null, rx: 1, tx: 1 })).toBe(true);
  });

  it("drops samples older than the window", () => {
    const s = createTrafficHistoryStore();
    push(s, 0);
    s.push({ at: T0 + TRAFFIC_WINDOW_MS + 10_000, dts: 99999, rx: 1, tx: 1 });
    const snap = s.getSnapshot();
    expect(snap.length).toBe(1);
    expect(snap[0].at).toBe(T0 + TRAFFIC_WINDOW_MS + 10_000);
  });

  it("caps the ring", () => {
    const s = createTrafficHistoryStore();
    for (let i = 0; i < TRAFFIC_MAX_SAMPLES + 50; i++) {
      s.push({ at: T0 + i * 1000, dts: i + 1, rx: 1, tx: 1 });
    }
    expect(s.getSnapshot().length).toBeLessThanOrEqual(TRAFFIC_MAX_SAMPLES);
  });

  it("resets when the browser clock steps back", () => {
    const s = createTrafficHistoryStore();
    push(s, 0);
    push(s, 1);
    s.push({ at: T0 - 120_000, dts: 5000, rx: 7, tx: 7 });
    expect(s.getSnapshot().map((x) => x.rx)).toEqual([7]);
  });

  it("mirrors to storage and rehydrates, tolerating junk", () => {
    const st = memStorage();
    const a = createTrafficHistoryStore({ storage: () => st });
    push(a, 0);
    expect(st.data.has(TRAFFIC_STORAGE_KEY)).toBe(true);
    const b = createTrafficHistoryStore({ storage: () => st });
    expect(b.getSnapshot().length).toBe(1);

    st.data.set(TRAFFIC_STORAGE_KEY, "{not json");
    expect(createTrafficHistoryStore({ storage: () => st }).getSnapshot()).toEqual([]);
    st.data.set(TRAFFIC_STORAGE_KEY, JSON.stringify([{ at: "x" }, { at: T0, dts: null, rx: 1, tx: 2 }]));
    expect(createTrafficHistoryStore({ storage: () => st }).getSnapshot().length).toBe(1);
  });

  it("works with storage that throws", () => {
    const s = createTrafficHistoryStore({
      storage: () => {
        throw new Error("blocked");
      },
    });
    expect(push(s, 0)).toBe(true);
    expect(s.getSnapshot().length).toBe(1);
  });

  it("notifies subscribers and stops after unsubscribe", () => {
    const s = createTrafficHistoryStore();
    let n = 0;
    const off = s.subscribe(() => n++);
    push(s, 0);
    off();
    push(s, 1);
    expect(n).toBe(1);
  });

  it("clear empties it", () => {
    const st = memStorage();
    const s = createTrafficHistoryStore({ storage: () => st });
    push(s, 0);
    s.clear();
    expect(s.getSnapshot()).toEqual([]);
    expect(st.data.has(TRAFFIC_STORAGE_KEY)).toBe(false);
  });
});

describe("helpers", () => {
  it("summarizes peaks", () => {
    expect(summarizeTraffic([])).toEqual({ peakRx: null, peakTx: null });
    expect(
      summarizeTraffic([
        { at: 1, dts: null, rx: 5, tx: 9 },
        { at: 2, dts: null, rx: 7, tx: 1 },
      ]),
    ).toEqual({ peakRx: 7, peakTx: 9 });
  });

  it("floors and rounds the axis ceiling up to a nice step", () => {
    expect(niceCeiling(1e6, 10e6)).toBe(10e6);
    expect(niceCeiling(12e6, 10e6)).toBe(20e6);
    expect(niceCeiling(48e6, 10e6)).toBe(50e6);
    expect(niceCeiling(51e6, 10e6)).toBe(100e6);
    expect(niceCeiling(412e6, 10e6)).toBe(500e6);
  });

  it("finds the nearest sample", () => {
    const rows = [1, 3, 10].map((at) => ({ at, dts: null, rx: 0, tx: 0 }));
    expect(nearestSample([], 5)).toBe(-1);
    expect(nearestSample(rows, 0)).toBe(0);
    expect(nearestSample(rows, 2.2)).toBe(1);
    expect(nearestSample(rows, 6)).toBe(1);
    expect(nearestSample(rows, 7)).toBe(2);
    expect(nearestSample(rows, 99)).toBe(2);
  });
});
