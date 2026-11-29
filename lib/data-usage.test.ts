import { describe, expect, it } from "bun:test";

import type { DailyUsage } from "@/types/data-used";
import {
  BYTES_PER_GB,
  addDays,
  billingPeriodStart,
  currentPeriod,
  daysBetween,
  axisUnit,
  formatBytesShort,
  formatGb,
  lastDays,
  monthlyTotals,
  nextPeriodStart,
  quotaProgress,
} from "./data-usage";

describe("date arithmetic", () => {
  it("adds days across month, year and leap boundaries", () => {
    expect(addDays("2026-11-29", 1)).toBe("2026-11-30");
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(addDays("nope", 1)).toBeNull();
  });

  it("counts days between", () => {
    expect(daysBetween("2026-11-01", "2026-11-30")).toBe(29);
    expect(daysBetween("2026-12-28", "2027-01-28")).toBe(31);
    expect(daysBetween("x", "2026-11-01")).toBeNull();
  });
});

describe("billing periods", () => {
  it("starts on the reset day, rolling back a month before it", () => {
    expect(billingPeriodStart("2026-11-29", 1)).toBe("2026-11-01");
    expect(billingPeriodStart("2026-11-09", 10)).toBe("2026-10-10");
    expect(billingPeriodStart("2026-11-10", 10)).toBe("2026-11-10");
    expect(billingPeriodStart("2027-01-03", 15)).toBe("2026-12-15");
  });

  it("treats an out-of-range reset day as 1", () => {
    expect(billingPeriodStart("2026-11-29", 0)).toBe("2026-11-01");
    expect(billingPeriodStart("2026-11-29", 31)).toBe("2026-11-01");
  });

  it("finds the next period start", () => {
    expect(nextPeriodStart("2026-11-10", 10)).toBe("2026-12-10");
    expect(nextPeriodStart("2026-12-10", 10)).toBe("2027-01-10");
  });
});

const daily: DailyUsage[] = [
  ["2026-09-20", 100, 10],
  ["2026-10-05", 200, 20],
  ["2026-10-09", 300, 30],
  ["2026-10-10", 400, 40],
  ["2026-11-02", 500, 50],
  ["2026-11-09", 600, 60],
  ["2026-11-10", 700, 70],
  ["2026-11-12", 800, 80],
];

describe("monthly totals", () => {
  it("groups by billing period and marks the first as partial", () => {
    const p = monthlyTotals(daily, 10);
    expect(p.map((x) => x.start)).toEqual(["2026-09-10", "2026-10-10", "2026-11-10"]);
    expect(p[0]).toMatchObject({ rx: 100 + 200 + 300, tx: 10 + 20 + 30, days: 3, partial: true });
    expect(p[1]).toMatchObject({ start: "2026-10-10", end: "2026-11-09", rx: 400 + 500 + 600, partial: false });
    expect(p[2]).toMatchObject({ start: "2026-11-10", end: "2026-12-09", rx: 700 + 800, days: 2 });
  });

  it("is empty for an empty series and skips bad rows", () => {
    expect(monthlyTotals([], 1)).toEqual([]);
    expect(monthlyTotals([["bad", 1, 1] as DailyUsage], 1)).toEqual([]);
  });
});

describe("current period", () => {
  it("is the period of the newest date, with its position in the cycle", () => {
    const c = currentPeriod(daily, 10)!;
    expect(c.start).toBe("2026-11-10");
    expect(c.total).toBe(700 + 800 + 70 + 80);
    expect(c.dayOfPeriod).toBe(3);
    expect(c.periodDays).toBe(30);
  });

  it("is null without data", () => {
    expect(currentPeriod([], 1)).toBeNull();
  });
});

describe("last days", () => {
  it("fills absent days with zero and ends on the newest date", () => {
    const d = lastDays(daily, 5);
    expect(d.map((x) => x.date)).toEqual([
      "2026-11-08", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12",
    ]);
    expect(d.map((x) => x.rx)).toEqual([0, 600, 700, 0, 800]);
    expect(lastDays([], 30)).toEqual([]);
  });
});

describe("quota progress", () => {
  const gb = BYTES_PER_GB;
  it("is quiet under 80 %, warns from 80 %, fails from 100 %", () => {
    expect(quotaProgress(50 * gb, 100)).toMatchObject({ pct: 50, tone: "ok", fillPct: 50 });
    expect(quotaProgress(79.9 * gb, 100)!.tone).toBe("ok");
    expect(quotaProgress(80 * gb, 100)!.tone).toBe("warning");
    expect(quotaProgress(100 * gb, 100)!.tone).toBe("destructive");
    const over = quotaProgress(130 * gb, 100)!;
    expect(over.pct).toBe(130);
    expect(over.fillPct).toBe(100);
  });

  it("is null without a usable quota", () => {
    expect(quotaProgress(1, null)).toBeNull();
    expect(quotaProgress(1, 0)).toBeNull();
    expect(quotaProgress(1, undefined)).toBeNull();
  });

  it("formats GB in three significant figures", () => {
    expect(formatGb(4.21 * gb)).toBe("4.21");
    expect(formatGb(86.8 * gb)).toBe("86.8");
    expect(formatGb(976 * gb)).toBe("976");
  });
});

describe("byte formatting", () => {
  it("matches the Data Used row's three significant figures", () => {
    expect(formatBytesShort(0)).toBe("0 B");
    expect(formatBytesShort(1536)).toBe("1.50 KB");
    expect(formatBytesShort(86.8 * BYTES_PER_GB)).toBe("86.8 GB");
    expect(formatBytesShort(976 * BYTES_PER_GB)).toBe("976 GB");
    expect(formatBytesShort(4.21 * 1024 ** 4)).toBe("4.21 TB");
  });

  it("picks an axis unit for the largest bar", () => {
    expect(axisUnit(500)).toEqual({ label: "KB", divisor: 1024 });
    expect(axisUnit(5 * 1024 ** 2).label).toBe("MB");
    expect(axisUnit(5 * BYTES_PER_GB).label).toBe("GB");
    expect(axisUnit(5 * 1024 ** 4).label).toBe("TB");
  });
});
