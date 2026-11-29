import { toMs } from "@/lib/chart-time";
import type {
  SpeedtestHistoryRow,
  SpeedtestSchedule,
  SpeedtestScheduleHours,
} from "@/types/speedtest";
import { SPEEDTEST_SCHEDULE_HOURS } from "@/types/speedtest";

// =============================================================================
// speedtest-history - pure shaping of the archive for the History view
// =============================================================================
// Rows arrive newest LAST in BITS per second, with `ts` 0 when the router's
// clock was never set. A row without a time is still a result (the list shows
// it) but it must never be placed on a time axis, so the chart takes only rows
// `toMs` can place. The chart is capped: hundreds of points on a 400 px axis
// are noise, and the list below carries every row.
// =============================================================================

/** Most points the chart draws (the newest ones). */
export const CHART_MAX_POINTS = 60;
/** Rows shown before "Show more", and per click. */
export const LIST_PAGE = 20;

/** The control's values: "off" or the interval in hours as a string. */
export type ScheduleChoice = "off" | `${SpeedtestScheduleHours}`;

export const SCHEDULE_CHOICES: readonly ScheduleChoice[] = [
  "off",
  ...SPEEDTEST_SCHEDULE_HOURS.map((h) => `${h}` as const),
];

export function choiceFromSchedule(s: SpeedtestSchedule | null): ScheduleChoice {
  if (!s || !s.enabled) return "off";
  return `${s.interval_h}` as ScheduleChoice;
}

/** The interval to keep when the choice is "off": the last one, else 6 h. */
export function intervalForChoice(
  choice: ScheduleChoice,
  s: SpeedtestSchedule | null,
): SpeedtestScheduleHours {
  if (choice !== "off") return Number(choice) as SpeedtestScheduleHours;
  return s?.interval_h ?? 6;
}

export interface ChartPoint {
  /** Epoch seconds, what the tooltip reads */
  ts: number;
  /** The same instant in ms, because a `scale="time"` axis measures in ms */
  ms: number;
  /** Mbps */
  dl: number;
  ul: number;
}

export interface ChartModel {
  points: ChartPoint[];
  startMs: number;
  endMs: number;
  /** Past a day the axis labels dates, not clock times */
  longSpan: boolean;
  /** Mbps ceiling, rounded up to a tidy step so a re-read does not rescale the axis */
  yMax: number;
}

const DAY_MS = 24 * 3600 * 1000;

/** Build the chart from archive rows (newest last). Null when there is nothing to draw as a line. */
export function buildChart(rows: readonly SpeedtestHistoryRow[]): ChartModel | null {
  const points: ChartPoint[] = [];
  for (const r of rows) {
    const ms = toMs(r.ts);
    if (ms === null) continue;
    points.push({ ts: r.ts, ms, dl: r.dl_bps / 1e6, ul: r.ul_bps / 1e6 });
  }
  points.sort((a, b) => a.ms - b.ms);
  const kept = points.slice(-CHART_MAX_POINTS);
  if (kept.length < 2) return null;
  const startMs = kept[0].ms;
  const endMs = kept[kept.length - 1].ms;
  if (endMs <= startMs) return null;
  const peak = Math.max(...kept.map((p) => Math.max(p.dl, p.ul)), 1);
  const step = peak > 200 ? 100 : peak > 50 ? 50 : peak > 10 ? 10 : 5;
  return {
    points: kept,
    startMs,
    endMs,
    longSpan: endMs - startMs > DAY_MS,
    yMax: Math.ceil(peak / step) * step,
  };
}

export interface SnapChip {
  key: string;
  /** neutral | nr | lte, a Tag variant: identity of the radio the figures are from */
  tone: "neutral" | "nr" | "lte";
  text: string;
}

const num = (v: number | null | undefined): v is number =>
  typeof v === "number" && Number.isFinite(v);
const r1 = (v: number) => `${Math.round(v * 10) / 10}`;

/**
 * The signal snapshot as short chips: the radio and band, each leg's RSRP and
 * SINR, the carrier count and, when the poller's L1 sampling was on, the
 * scheduler's own figures. Technical abbreviations are the same in every
 * language, so they are not translated. A missing reading is simply absent.
 */
export function snapChips(row: SpeedtestHistoryRow): SnapChip[] {
  const s = row.snap;
  if (!s) return [];
  const out: SnapChip[] = [];
  const radio = [s.rat, s.nr_band].filter(Boolean).join(" · ");
  if (radio) out.push({ key: "radio", tone: "neutral", text: radio });
  if (num(s.lte_rsrp)) {
    out.push({
      key: "lte",
      tone: "lte",
      text: `LTE ${r1(s.lte_rsrp)} dBm${num(s.lte_sinr) ? ` · ${r1(s.lte_sinr)} dB` : ""}`,
    });
  }
  if (num(s.nr_rsrp)) {
    out.push({
      key: "nr",
      tone: "nr",
      text: `NR ${r1(s.nr_rsrp)} dBm${num(s.nr_sinr) ? ` · ${r1(s.nr_sinr)} dB` : ""}`,
    });
  }
  if (num(s.ca) && s.ca > 1) out.push({ key: "ca", tone: "neutral", text: `CA ${s.ca}` });
  const l1 = [
    num(s.prb_mean) ? `PRB ${Math.round(s.prb_mean)}` : null,
    num(s.nr_mcs) ? `MCS ${Math.round(s.nr_mcs)}` : null,
    num(s.nr_ri) ? `RI ${Math.round(s.nr_ri)}` : null,
  ].filter(Boolean);
  if (l1.length > 0) out.push({ key: "l1", tone: "neutral", text: l1.join(" · ") });
  return out;
}
