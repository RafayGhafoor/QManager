"use client";

import React, { useId, useMemo, useState } from "react";

import { ChartTooltipTime } from "@/components/ui/chart-tooltip-time";
import { formatClockSeconds } from "@/lib/chart-time";
import {
  TRAFFIC_WINDOW_MS,
  nearestSample,
  niceCeiling,
  type TrafficSample,
} from "@/lib/traffic-history-store";
import { cn } from "@/lib/utils";

import { LIVE } from "./shapes-v4";

// =============================================================================
// TrafficSparkline: the last five minutes of download and upload
// =============================================================================
// Two 2px strokes over a fixed 5-minute window ending at the newest sample, on
// an axis that never closes below LIVE.FLOOR_BPS and then steps up in 1-2-5
// increments, so the area wash under the download line encodes "how close to the
// ceiling" and not "whatever else happened to be in the window" (DESIGN.md > The
// Area-Fill Rule). The wash is capped at 0.32 at the stroke.
//
// Plain SVG on a stretched viewBox: this is a glance mark, not a chart, and it
// avoids pulling the chart stack into the dashboard's first paint. Strokes use
// `vector-effect: non-scaling-stroke` so they stay 2px at any width. The hover
// reading is an HTML overlay positioned in percent, so nothing in it is
// distorted by the stretch.
//
// A gap in the data (a hidden tab pauses the poll) breaks the line rather than
// drawing a straight bridge across it.
// =============================================================================

const W = 1000;
const H = 48;
const PAD_TOP = 3;

const INK_DOWN = "var(--downlink-on-surface)";
const INK_UP = "var(--uplink-on-surface)";

interface Props {
  samples: readonly TrafficSample[];
  /** Muted while the poll is stale. */
  stale?: boolean;
  ariaLabel: string;
  downLabel: string;
  upLabel: string;
  /** Formats a rate for the hover card ("142 Mbit/s"). */
  formatRate: (bps: number) => string;
}

interface Pt {
  x: number;
  yRx: number;
  yTx: number;
}

function segments(samples: readonly TrafficSample[], pts: Pt[]): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    if (i > 0 && samples[i].at - samples[i - 1].at > LIVE.GAP_MS) {
      out.push(cur);
      cur = [];
    }
    cur.push(pts[i]);
  }
  if (cur.length) out.push(cur);
  return out;
}

const line = (seg: Pt[], key: "yRx" | "yTx") =>
  seg.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p[key].toFixed(1)}`).join(" ");

const area = (seg: Pt[]) =>
  `${line(seg, "yRx")} L${seg[seg.length - 1].x.toFixed(1)} ${H} L${seg[0].x.toFixed(1)} ${H} Z`;

export function TrafficSparkline({
  samples,
  stale = false,
  ariaLabel,
  downLabel,
  upLabel,
  formatRate,
}: Props) {
  const gid = useId().replace(/:/g, "");
  const [hover, setHover] = useState<number | null>(null);

  const model = useMemo(() => {
    if (samples.length === 0) return null;
    const end = samples[samples.length - 1].at;
    const start = end - TRAFFIC_WINDOW_MS;
    let max = 0;
    for (const s of samples) max = Math.max(max, s.rx, s.tx);
    const top = niceCeiling(max, LIVE.FLOOR_BPS);
    const y = (v: number) => H - (v / top) * (H - PAD_TOP);
    const pts: Pt[] = samples.map((s) => ({
      x: ((s.at - start) / TRAFFIC_WINDOW_MS) * W,
      yRx: y(s.rx),
      yTx: y(s.tx),
    }));
    return { start, end, pts, segs: segments(samples, pts) };
  }, [samples]);

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!model) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0) return;
    const frac = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    setHover(nearestSample(samples, model.start + frac * TRAFFIC_WINDOW_MS));
  };

  const hovered = hover !== null && model && samples[hover] ? samples[hover] : null;
  const hx = hovered && model ? model.pts[hover as number].x / W : 0;

  return (
    <div
      className={cn(LIVE.CHART, stale && "opacity-60")}
      role="img"
      aria-label={ariaLabel}
      onPointerMove={onMove}
      onPointerDown={onMove}
      onPointerLeave={() => setHover(null)}
    >
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="absolute inset-0 size-full overflow-visible"
        aria-hidden
      >
        <defs>
          <linearGradient id={`${gid}-rx`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={INK_DOWN} stopOpacity={0.32} />
            <stop offset="1" stopColor={INK_DOWN} stopOpacity={0} />
          </linearGradient>
        </defs>
        {/* The baseline: the one thing drawn when nothing has arrived yet. */}
        <line
          x1="0"
          x2={W}
          y1={H - 0.5}
          y2={H - 0.5}
          stroke="var(--border)"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
        {model?.segs.map((seg, i) =>
          seg.length > 1 ? (
            <path key={`a${i}`} d={area(seg)} fill={`url(#${gid}-rx)`} />
          ) : null,
        )}
        {model?.segs.map((seg, i) => (
          <React.Fragment key={`l${i}`}>
            {seg.length > 1 ? (
              <>
                <path
                  d={line(seg, "yTx")}
                  fill="none"
                  stroke={INK_UP}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  d={line(seg, "yRx")}
                  fill="none"
                  stroke={INK_DOWN}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </>
            ) : null}
          </React.Fragment>
        ))}
      </svg>

      {hovered && model ? (
        <>
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-px bg-border"
            style={{ left: `${hx * 100}%` }}
          />
          <div
            className="pointer-events-none absolute z-10"
            style={{
              left: `${hx * 100}%`,
              bottom: "calc(100% + 6px)",
              transform: hx > 0.5 ? "translateX(calc(-100% - 8px))" : "translateX(8px)",
            }}
          >
            <ChartTooltipTime
              active
              formatTime={formatClockSeconds}
              payload={[
                {
                  name: downLabel,
                  value: formatRate(hovered.rx),
                  color: INK_DOWN,
                  dataKey: "rx",
                  payload: { ts: hovered.at },
                },
                {
                  name: upLabel,
                  value: formatRate(hovered.tx),
                  color: INK_UP,
                  dataKey: "tx",
                  payload: { ts: hovered.at },
                },
              ]}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
