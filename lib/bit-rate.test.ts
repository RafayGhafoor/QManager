import { describe, expect, it } from "bun:test";

import { formatBitRate } from "./bit-rate";

describe("formatBitRate", () => {
  it("quotes under 1 Mbit/s in kbit/s", () => {
    expect(formatBitRate(0)).toEqual({ value: "0", unit: "kbit" });
    expect(formatBitRate(456_400)).toEqual({ value: "456", unit: "kbit" });
    expect(formatBitRate(999_499)).toEqual({ value: "999", unit: "kbit" });
  });

  it("uses decimal Mbit/s with three significant figures", () => {
    expect(formatBitRate(1_000_000)).toEqual({ value: "1.00", unit: "mbit" });
    expect(formatBitRate(14_240_000)).toEqual({ value: "14.2", unit: "mbit" });
    expect(formatBitRate(142_300_000)).toEqual({ value: "142", unit: "mbit" });
    expect(formatBitRate(1_250_000_000)).toEqual({ value: "1250", unit: "mbit" });
  });

  it("is null for no reading", () => {
    expect(formatBitRate(null)).toBeNull();
    expect(formatBitRate(undefined)).toBeNull();
    expect(formatBitRate(NaN)).toBeNull();
    expect(formatBitRate(-1)).toBeNull();
  });
});
