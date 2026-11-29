import { describe, expect, it } from "bun:test";

import {
  GRADES,
  gradeBarTone,
  gradeQuality,
  isPastGood,
} from "./quality-grade";
import {
  RSRP_THRESHOLDS,
  SINR_THRESHOLDS,
  getLatencyQuality,
  getSignalQuality,
} from "@/types/modem-status";

describe("shared grading", () => {
  it("agrees with the signal helpers the cards already used", () => {
    for (let v = -140; v <= -60; v += 1) {
      expect(gradeQuality(v, GRADES.rsrp)).toBe(getSignalQuality(v, RSRP_THRESHOLDS));
    }
    for (let v = -10; v <= 35; v += 1) {
      expect(gradeQuality(v, GRADES.sinr)).toBe(getSignalQuality(v, SINR_THRESHOLDS));
    }
  });

  it("agrees with the latency helper", () => {
    for (const ms of [5, 30, 31, 60, 61, 100, 101, 400]) {
      expect(gradeQuality(ms, GRADES.lat)).toBe(getLatencyQuality(ms));
    }
  });

  it("grades lower-is-better metrics from the boundary inward", () => {
    expect(gradeQuality(60, GRADES.temp)).toBe("good");
    expect(gradeQuality(61, GRADES.temp)).toBe("fair");
    expect(gradeQuality(75, GRADES.temp)).toBe("fair");
    expect(gradeQuality(76, GRADES.temp)).toBe("poor");
    expect(gradeQuality(80, GRADES.mem)).toBe("good");
    expect(gradeQuality(85, GRADES.mem)).toBe("fair");
    expect(gradeQuality(93, GRADES.mem)).toBe("poor");
  });

  it("treats a missing reading as none, never poor", () => {
    expect(gradeQuality(null, GRADES.rsrp)).toBe("none");
    expect(gradeQuality(Number.NaN, GRADES.cpu)).toBe("none");
  });

  it("maps a grade onto the operational bar tones", () => {
    expect(gradeBarTone(40, GRADES.cpu, "primary")).toBe("primary");
    expect(gradeBarTone(80, GRADES.cpu, "primary")).toBe("warning");
    expect(gradeBarTone(95, GRADES.cpu)).toBe("destructive");
    expect(gradeBarTone(null, GRADES.cpu)).toBeNull();
    expect(isPastGood(70, GRADES.cpu)).toBe(false);
    expect(isPastGood(71, GRADES.cpu)).toBe(true);
  });
});
