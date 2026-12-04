import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { startVisibleInterval } from "../visible-interval";

// Minimal stand-in for `document`: visibilityState plus the one event.
type Listener = () => void;
let listeners: Listener[] = [];
const fakeDoc = {
  visibilityState: "visible" as "visible" | "hidden",
  addEventListener: (_: string, l: Listener) => listeners.push(l),
  removeEventListener: (_: string, l: Listener) => {
    listeners = listeners.filter((x) => x !== l);
  },
};
const setVisibility = (v: "visible" | "hidden") => {
  fakeDoc.visibilityState = v;
  listeners.forEach((l) => l());
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const g = globalThis as unknown as { document?: unknown };
let saved: unknown;
beforeEach(() => {
  saved = g.document;
  g.document = fakeDoc;
  listeners = [];
  fakeDoc.visibilityState = "visible";
});
afterEach(() => {
  g.document = saved;
});

describe("startVisibleInterval", () => {
  it("runs at once and then on the interval while visible", async () => {
    let n = 0;
    const stop = startVisibleInterval(() => n++, 20);
    expect(n).toBe(1);
    await sleep(70);
    stop();
    expect(n).toBeGreaterThanOrEqual(3);
  });

  it("does not run while hidden, and runs at once when shown again", async () => {
    let n = 0;
    fakeDoc.visibilityState = "hidden";
    const stop = startVisibleInterval(() => n++, 10);
    await sleep(40);
    expect(n).toBe(0);
    setVisibility("visible");
    expect(n).toBe(1);
    setVisibility("hidden");
    const at = n;
    await sleep(40);
    expect(n).toBe(at);
    stop();
  });

  it("skips ticks while a call is still in flight", async () => {
    let started = 0;
    const stop = startVisibleInterval(async () => {
      started++;
      await sleep(60);
    }, 10);
    await sleep(45);
    expect(started).toBe(1);
    await sleep(40);
    stop();
    expect(started).toBe(2);
  });

  it("stops and unregisters on cleanup", async () => {
    let n = 0;
    const stop = startVisibleInterval(() => n++, 10);
    stop();
    expect(listeners.length).toBe(0);
    const at = n;
    await sleep(40);
    expect(n).toBe(at);
  });
});
