import { describe, expect, it } from "bun:test";
import {
  DETECT_INTERVAL_MS,
  LIVE_INTERVAL_MS,
  PING_FLOOR_MS,
  createSpeedtestStore,
  type SpeedtestStoreDeps,
} from "./speedtest-store";
import type {
  SpeedtestFinalResult,
  SpeedtestStartResponse,
  SpeedtestStatusResponse,
} from "@/types/speedtest";

// A manual clock + timer queue, so the loop's cadence is observable.
function harness(opts: { hidden?: boolean } = {}) {
  let nowMs = 1_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const status: { next: SpeedtestStatusResponse | null }[] = [];
  let polls = 0;
  let visibilityListener: (() => void) | null = null;
  let hidden = opts.hidden ?? false;
  const start: { next: SpeedtestStartResponse | null } = {
    next: { success: true, pid: 1 },
  };

  const deps: SpeedtestStoreDeps = {
    fetchStatus: async () => {
      polls++;
      return status.length > 0 ? status.shift()!.next : { status: "idle" };
    },
    postStart: async () => start.next,
    now: () => nowMs,
    setTimeout: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { at: nowMs + ms, fn });
      return id;
    },
    clearTimeout: (h) => {
      timers.delete(h as number);
    },
    visibility: {
      isHidden: () => hidden,
      onChange: (l) => {
        visibilityListener = l;
        return () => {
          visibilityListener = null;
        };
      },
    },
  };
  const store = createSpeedtestStore(deps);

  /** Advance the clock and run every timer that came due, letting promises settle. */
  const advance = async (ms: number) => {
    const end = nowMs + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      nowMs = Math.max(nowMs, due[1].at);
      due[1].fn();
      await new Promise((r) => setTimeout(r, 0));
    }
    nowMs = end;
  };
  return {
    store,
    status,
    start,
    advance,
    polls: () => polls,
    pendingTimers: () => timers.size,
    setHidden: (h: boolean) => {
      hidden = h;
      visibilityListener?.();
    },
  };
}

const RESULT = { type: "result" } as unknown as SpeedtestFinalResult;
const dl = (p: number, bw = 1000): SpeedtestStatusResponse => ({
  status: "running",
  phase: "download",
  progress: {
    type: "download",
    timestamp: "",
    download: { bandwidth: bw, bytes: 1, elapsed: 1, progress: p },
  },
});

describe("one shared poller", () => {
  it("two consumers mean one request per tick, not two", async () => {
    const h = harness();
    h.status.push({ next: dl(0.1) }, { next: dl(0.2) }, { next: dl(0.3) });
    const unsubA = h.store.subscribe(() => {}, true);
    const unsubB = h.store.subscribe(() => {}, false);
    await h.advance(0);
    expect(h.polls()).toBe(1);
    await h.advance(LIVE_INTERVAL_MS);
    await h.advance(LIVE_INTERVAL_MS);
    // initial + 2 live ticks, regardless of the second subscriber
    expect(h.polls()).toBe(3);
    unsubA();
    unsubB();
  });

  it("does not poll at all when nobody watches and nothing runs", async () => {
    const h = harness();
    const unsub = h.store.subscribe(() => {}, false);
    await h.advance(60_000);
    expect(h.polls()).toBe(0);
    expect(h.pendingTimers()).toBe(0);
    unsub();
  });

  it("a watcher heartbeats at the detect cadence while idle", async () => {
    const h = harness();
    const unsub = h.store.subscribe(() => {}, true);
    await h.advance(0);
    await h.advance(DETECT_INTERVAL_MS);
    await h.advance(DETECT_INTERVAL_MS);
    expect(h.polls()).toBe(3);
    unsub();
    await h.advance(60_000);
    expect(h.polls()).toBe(3);
  });

  it("pauses while the tab is hidden and polls at once when it returns", async () => {
    const h = harness();
    h.store.subscribe(() => {}, true);
    await h.advance(0);
    expect(h.polls()).toBe(1);
    h.setHidden(true);
    await h.advance(120_000);
    expect(h.polls()).toBe(1);
    h.setHidden(false);
    await h.advance(0);
    expect(h.polls()).toBe(2);
  });
});

describe("run state", () => {
  it("follows a run: initializing -> ping (held) -> download -> complete", async () => {
    const h = harness();
    h.store.subscribe(() => {}, true);
    h.status.push(
      { next: { status: "running", phase: "ping", progress: null } },
      { next: dl(0.2) },
      { next: { status: "complete", result: RESULT } },
    );
    await h.advance(0);
    expect(h.store.getSnapshot().phase).toBe("ping");
    await h.advance(LIVE_INTERVAL_MS); // ping floor (600 ms) not yet elapsed
    expect(h.store.getSnapshot().phase).toBe("ping");
    expect(h.store.getSnapshot().progress).toBe(0.2); // the figures land now
    await h.advance(PING_FLOOR_MS - LIVE_INTERVAL_MS + 1);
    expect(h.store.getSnapshot().phase).toBe("download");
    await h.advance(LIVE_INTERVAL_MS);
    expect(h.store.getSnapshot().phase).toBe("complete");
    expect(h.store.getSnapshot().result).toBe(RESULT);
  });

  it("a failed run keeps WHERE it failed across later watch polls", async () => {
    const h = harness();
    h.store.subscribe(() => {}, true);
    h.status.push(
      { next: dl(0.4, 5000) },
      { next: { status: "error", error: "timeout", detail: "Speedtest timed out" } },
    );
    await h.advance(0);
    await h.advance(LIVE_INTERVAL_MS);
    let s = h.store.getSnapshot();
    expect(s.phase).toBe("error");
    expect(s.failedAt).toBe("download");
    expect(s.errorCode).toBe("timeout");
    expect(s.phaseFigures.download).toBe(5000);
    // the backend keeps the verdict until the next start; the 10 s heartbeat
    // must not overwrite failedAt with null
    h.status.push({ next: { status: "error", error: "timeout" } });
    await h.advance(DETECT_INTERVAL_MS);
    s = h.store.getSnapshot();
    expect(s.phase).toBe("error");
    expect(s.failedAt).toBe("download");
  });

  it("a STALE error (overnight scheduled failure) is not adopted as the view", async () => {
    const h = harness();
    h.status.push({ next: { status: "error", error: "timeout" } });
    h.store.subscribe(() => {}, true);
    await h.advance(0);
    expect(h.store.getSnapshot().phase).toBe("idle");
  });

  it("running then idle is a failure, not a silent drop to the start view", async () => {
    const h = harness();
    h.store.subscribe(() => {}, true);
    h.status.push({ next: dl(0.5) }, { next: { status: "idle" } });
    await h.advance(0);
    await h.advance(LIVE_INTERVAL_MS);
    const s = h.store.getSnapshot();
    expect(s.phase).toBe("error");
    expect(s.failedAt).toBe("download");
  });

  it("a phase-less running answer keeps the phase it already had", async () => {
    const h = harness();
    h.store.subscribe(() => {}, true);
    h.status.push({ next: dl(0.5) }, { next: { status: "running" } });
    await h.advance(0);
    await h.advance(LIVE_INTERVAL_MS);
    expect(h.store.getSnapshot().phase).toBe("download");
  });

  it("a new run seen from elsewhere starts clean (no old error leaks in)", async () => {
    const h = harness();
    h.store.subscribe(() => {}, true);
    h.status.push({ next: dl(0.5, 7) }, { next: { status: "error", error: "timeout" } });
    await h.advance(0);
    await h.advance(LIVE_INTERVAL_MS);
    expect(h.store.getSnapshot().phase).toBe("error");
    h.status.push({ next: { status: "running", phase: "initializing", progress: null } });
    await h.advance(DETECT_INTERVAL_MS);
    const s = h.store.getSnapshot();
    expect(s.phase).toBe("initializing");
    expect(s.error).toBeNull();
    expect(s.failedAt).toBeNull();
    expect(s.phaseFigures).toEqual({});
  });
});

describe("start", () => {
  it("ignores answers about the previous run until the POST settles", async () => {
    const h = harness();
    h.store.subscribe(() => {}, true);
    h.status.push({ next: { status: "complete", result: RESULT } });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    h.start.next = null;
    const store = h.store;
    const p = (async () => {
      await gate;
      return store.start(null);
    })();
    release();
    await p;
    // POST returned a non-2xx: surfaced, not swallowed
    expect(store.getSnapshot().phase).toBe("error");
    expect(store.getSnapshot().errorCode).toBe("start_failed");
  });

  it("already_running follows the run instead of failing", async () => {
    const h = harness();
    h.store.subscribe(() => {}, false);
    h.start.next = { success: false, error: "already_running" };
    h.status.push({ next: dl(0.3) });
    await h.store.start(null);
    await h.advance(0);
    expect(h.store.getSnapshot().phase).toBe("download");
  });

  it("a rejected start surfaces the backend detail and code", async () => {
    const h = harness();
    h.store.subscribe(() => {}, false);
    h.start.next = { success: false, error: "start_failed", detail: "boom" };
    await h.store.start(7);
    const s = h.store.getSnapshot();
    expect(s.phase).toBe("error");
    expect(s.error).toBe("boom");
    expect(s.errorCode).toBe("start_failed");
  });

  it("keeps its state when the last subscriber leaves", async () => {
    const h = harness();
    const unsub = h.store.subscribe(() => {}, true);
    h.status.push({ next: { status: "complete", result: RESULT } });
    await h.advance(0);
    unsub();
    expect(h.store.getSnapshot().result).toBe(RESULT);
    expect(h.store.subscriberCount()).toBe(0);
  });
});
