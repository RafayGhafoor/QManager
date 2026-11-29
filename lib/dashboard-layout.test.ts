import { describe, expect, it } from "bun:test";

import {
  DASHBOARD_LAYOUT_KEY,
  DEFAULT_LAYOUT,
  DEFAULT_ORDER,
  createLayoutStore,
  groupBands,
  isDefaultLayout,
  moveCard,
  normalizeLayout,
  setCardHidden,
  visibleOrder,
  type LayoutStorage,
} from "./dashboard-layout";

function memoryStorage(initial: Record<string, string> = {}): LayoutStorage & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v;
    },
    removeItem: (k) => {
      delete data[k];
    },
  };
}

describe("normalizeLayout", () => {
  it("returns the default for junk and for another version", () => {
    expect(normalizeLayout(null)).toBe(DEFAULT_LAYOUT);
    expect(normalizeLayout("x")).toBe(DEFAULT_LAYOUT);
    expect(normalizeLayout({ v: 2, order: ["network"] })).toBe(DEFAULT_LAYOUT);
    expect(normalizeLayout({ v: 1, order: "network" })).toBe(DEFAULT_LAYOUT);
  });

  it("drops unknown ids and duplicates", () => {
    const l = normalizeLayout({
      v: 1,
      order: ["services", "gone", "services", ...DEFAULT_ORDER],
      hidden: ["gone", "services", "services"],
    });
    expect(l.order[0]).toBe("services");
    expect(l.order.length).toBe(DEFAULT_ORDER.length);
    expect(new Set(l.order).size).toBe(DEFAULT_ORDER.length);
    expect(l.hidden).toEqual(["services"]);
  });

  it("places a card the saved layout lacks after its default predecessor", () => {
    const saved = DEFAULT_ORDER.filter((id) => id !== "limiting-speed").reverse();
    const l = normalizeLayout({ v: 1, order: saved });
    const at = l.order.indexOf("limiting-speed");
    // Predecessor in the default order is carrier-aggregation.
    expect(l.order[at - 1]).toBe("carrier-aggregation");
  });

  it("puts a new first card first", () => {
    const saved = DEFAULT_ORDER.filter((id) => id !== "network");
    expect(normalizeLayout({ v: 1, order: saved }).order[0]).toBe("network");
  });
});

describe("edits", () => {
  it("hides and shows without changing order", () => {
    const hidden = setCardHidden(DEFAULT_LAYOUT, "services", true);
    expect(hidden.order).toEqual(DEFAULT_LAYOUT.order);
    expect(visibleOrder(hidden)).not.toContain("services");
    expect(setCardHidden(hidden, "services", false).hidden).toEqual([]);
    expect(setCardHidden(DEFAULT_LAYOUT, "services", false)).toBe(DEFAULT_LAYOUT);
  });

  it("moves among visible cards and stops at the ends", () => {
    const hid = setCardHidden(DEFAULT_LAYOUT, "limiting-speed", true);
    // carrier-aggregation moves down past the hidden card.
    const down = moveCard(hid, "carrier-aggregation", 1);
    expect(visibleOrder(down).indexOf("carrier-aggregation")).toBe(
      visibleOrder(hid).indexOf("carrier-aggregation") + 1,
    );
    expect(moveCard(DEFAULT_LAYOUT, "network", -1)).toBe(DEFAULT_LAYOUT);
    const last = DEFAULT_ORDER[DEFAULT_ORDER.length - 1];
    expect(moveCard(DEFAULT_LAYOUT, last, 1)).toBe(DEFAULT_LAYOUT);
  });
});

describe("groupBands", () => {
  it("rebuilds the shipped page from the default order", () => {
    const bands = groupBands(DEFAULT_ORDER);
    expect(bands.map((b) => b.kind)).toEqual(["hero", "full", "full", "trio", "full", "full"]);
    expect(bands[0].ids).toEqual(["network", "signal", "device-info"]);
    expect(bands[3].ids).toEqual(["device-metrics", "connection-quality", "recent-activities"]);
  });

  it("merges trios that hiding a card brought together", () => {
    const l = setCardHidden(
      moveCard(DEFAULT_LAYOUT, "services", -1),
      "recent-activities",
      true,
    );
    const bands = groupBands(visibleOrder(l));
    expect(bands.filter((b) => b.kind === "trio").length).toBe(1);
  });

  it("starts a new band when a card moves out of its run", () => {
    let l = DEFAULT_LAYOUT;
    l = moveCard(l, "connection-quality", -1);
    l = moveCard(l, "connection-quality", -1);
    const bands = groupBands(visibleOrder(l));
    const trios = bands.filter((b) => b.kind === "trio");
    expect(trios.length).toBe(2);
    expect(trios[0].ids).toEqual(["connection-quality"]);
  });
});

describe("store", () => {
  it("round-trips an edit and drops the key at the default", () => {
    const s = memoryStorage();
    const store = createLayoutStore(() => s);
    expect(isDefaultLayout(store.get())).toBe(true);
    store.set(setCardHidden(store.get(), "services", true));
    expect(JSON.parse(s.data[DASHBOARD_LAYOUT_KEY]).hidden).toEqual(["services"]);
    const again = createLayoutStore(() => s);
    expect(again.get().hidden).toEqual(["services"]);
    again.reset();
    expect(DASHBOARD_LAYOUT_KEY in s.data).toBe(false);
    expect(isDefaultLayout(again.get())).toBe(true);
  });

  it("returns a stable reference until storage changes and notifies listeners", () => {
    const s = memoryStorage();
    const store = createLayoutStore(() => s);
    let calls = 0;
    const off = store.subscribe(() => {
      calls += 1;
    });
    const a = store.get();
    expect(store.get()).toBe(a);
    store.set(setCardHidden(a, "network", true));
    expect(calls).toBe(1);
    const b = store.get();
    expect(b).not.toBe(a);
    expect(store.get()).toBe(b);
    off();
    store.reset();
    expect(calls).toBe(1);
  });

  it("survives corrupt storage and a storage that throws", () => {
    const bad = memoryStorage({ [DASHBOARD_LAYOUT_KEY]: "{not json" });
    expect(isDefaultLayout(createLayoutStore(() => bad).get())).toBe(true);

    const throwing: LayoutStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    const store = createLayoutStore(() => throwing);
    expect(isDefaultLayout(store.get())).toBe(true);
    store.set(setCardHidden(store.get(), "services", true));
    expect(store.get().hidden).toEqual(["services"]);
    store.reset();
    expect(isDefaultLayout(store.get())).toBe(true);
  });
});
