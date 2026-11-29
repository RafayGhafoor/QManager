import { describe, expect, it } from "bun:test";

import {
  clockOffsetMin,
  posixOffsetMin,
  routerOffsetMin,
  tableEntryFor,
  zoneOffsetMin,
} from "./timezone-compare";

const JAN = new Date("2026-01-15T12:00:00Z");
const JUL = new Date("2026-07-15T12:00:00Z");

describe("zone offsets", () => {
  it("reads IANA zones, DST included", () => {
    expect(zoneOffsetMin("Asia/Karachi", JAN)).toBe(300);
    expect(zoneOffsetMin("Asia/Kolkata", JAN)).toBe(330);
    expect(zoneOffsetMin("America/New_York", JAN)).toBe(-300);
    expect(zoneOffsetMin("America/New_York", JUL)).toBe(-240);
    expect(zoneOffsetMin("UTC", JAN)).toBe(0);
  });

  it("is null for an unknown zone", () => {
    expect(zoneOffsetMin("Nowhere/Land", JAN)).toBeNull();
  });
});

describe("router clock", () => {
  it("derives the applied offset from epoch and wall time", () => {
    const epoch = Date.UTC(2026, 0, 15, 12, 0, 0) / 1000;
    expect(clockOffsetMin(epoch, "2026-01-15T17:00:00")).toBe(300);
    expect(clockOffsetMin(epoch, "2026-01-15T12:00:00")).toBe(0);
    expect(clockOffsetMin(epoch, "2026-01-15T07:00:00")).toBe(-300);
    expect(clockOffsetMin(0, "2026-01-15T07:00:00")).toBeNull();
    expect(clockOffsetMin(epoch, "garbage")).toBeNull();
  });

  it("prefers the clock, then the zone name, then the POSIX string", () => {
    const epoch = Date.UTC(2026, 0, 15, 12, 0, 0) / 1000;
    expect(
      routerOffsetMin({ zonename: "UTC", timezone: "UTC0", clock: { epoch, local: "2026-01-15T17:00:00" } }, JAN),
    ).toBe(300);
    expect(routerOffsetMin({ zonename: "Asia/Karachi", timezone: "PKT-5" }, JAN)).toBe(300);
    expect(routerOffsetMin({ zonename: "Bad/Zone", timezone: "IST-5:30" }, JAN)).toBe(330);
  });
});

describe("POSIX TZ", () => {
  it("counts west of UTC, so a minus sign is east", () => {
    expect(posixOffsetMin("PKT-5")).toBe(300);
    expect(posixOffsetMin("IST-5:30")).toBe(330);
    expect(posixOffsetMin("EST5EDT,M3.2.0,M11.1.0")).toBe(-300);
    expect(posixOffsetMin("UTC0")).toBe(0);
    expect(posixOffsetMin("???")).toBeNull();
  });
});

describe("table lookup", () => {
  it("finds a zone the router's table carries and not one it lacks", () => {
    expect(tableEntryFor("Asia/Karachi")?.timezone).toBe("PKT-5");
    expect(tableEntryFor("Mars/Olympus")).toBeNull();
    expect(tableEntryFor(null)).toBeNull();
  });
});
