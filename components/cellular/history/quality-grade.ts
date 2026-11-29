// =============================================================================
// quality-grade.ts — colour a reading by how good it is, at every instant
// =============================================================================
// A graded series draws its stroke in the quality ramp (`qualityStrokeVar`, the
// same tokens the meters and numerals use), so a stretch of bad SINR is red
// where it happened and a recovery turns green again. Identity (which carrier,
// which antenna, LTE vs NR) stays on the dash pattern and the label, never on
// the hue of a graded line.
//
// The thresholds themselves live in `lib/quality-grade.ts` (shared with the
// dashboard); this module adds the colour half.
// =============================================================================

import { qualityStrokeVar } from "@/components/cellular/signal-quality-display";
import {
  GRADES,
  gradeFor,
  gradeQuality,
  type Grade,
  type GradedMetric,
} from "@/lib/quality-grade";

// The grading table moved to `lib/quality-grade.ts` so the dashboard grades from
// the same numbers; it is re-exported here so the history imports are unchanged.
export { GRADES, gradeFor, gradeQuality };
export type { Grade, GradedMetric };

/** The stroke/fill colour of one reading. */
export function gradeColor(value: number | null | undefined, grade: Grade): string {
  return qualityStrokeVar(gradeQuality(value, grade));
}

export interface GradientStop {
  offset: number;
  color: string;
}

/**
 * Hard-stop stops for a vertical `objectBoundingBox` gradient over a series
 * whose plotted values span [min, max] (offset 0 = the top = max). Each
 * threshold strictly inside the span gets two stops at the same offset, so the
 * colour changes exactly where the line crosses it. Returns null when the span
 * is degenerate (a flat line has a zero-height box, which an objectBoundingBox
 * gradient cannot paint) - the caller then uses one solid colour.
 */
export function gradientStops(
  min: number,
  max: number,
  grade: Grade,
): GradientStop[] | null {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max - min < 1e-9) return null;
  const span = max - min;
  const cuts = [grade.excellent, grade.good, grade.fair]
    .filter((c) => c > min && c < max)
    .sort((a, b) => b - a); // top (high values) first
  const stops: GradientStop[] = [];
  let upper = max;
  for (const cut of cuts) {
    const offset = (max - cut) / span;
    // colour of the band just above the cut (between cut and `upper`)
    const above = gradeColor((upper + cut) / 2, grade);
    const below = gradeColor(cut - span * 1e-6, grade);
    // For "lower is better" the band exactly AT a threshold belongs below the
    // cut's open side; the midpoint test above already resolves both sides.
    stops.push({ offset, color: above }, { offset, color: below });
    upper = cut;
  }
  stops.unshift({ offset: 0, color: gradeColor(max, grade) });
  stops.push({ offset: 1, color: gradeColor(min, grade) });
  return stops;
}
