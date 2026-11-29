// =============================================================================
// timezone-compare.ts — is the router's clock in the zone the browser is in?
// =============================================================================
// The dashboard's timezone banner asks one question: do the router and this
// browser disagree about local time RIGHT NOW? Names are not the test (two zone
// ids can share an offset, and one zone's offset changes with daylight saving),
// so this compares offsets in minutes east of UTC at the same instant.
//
// The router's offset comes from, in order of trust:
//   1. its own clock reading (`epoch` against its `local` wall time): the offset
//      it is actually applying, DST included, with no table in between;
//   2. the IANA `zonename` evaluated by Intl at `now`;
//   3. the standard offset parsed out of the POSIX `timezone` string.
// =============================================================================

import { TIMEZONES, type TimezoneEntry } from "@/types/system-settings";

/** Minutes east of UTC the browser applies at `now`. */
export function browserOffsetMin(now: Date): number {
  return -now.getTimezoneOffset() || 0;
}

export function browserZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** Minutes east of UTC that IANA `zone` applies at `now`, or null if Intl does not know it. */
export function zoneOffsetMin(zone: string, now: Date): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    }).formatToParts(now);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    if (!Number.isFinite(asUtc)) return null;
    const real = Math.floor(now.getTime() / 1000) * 1000;
    return Math.round((asUtc - real) / 60000) || 0;
  } catch {
    return null;
  }
}

/** The offset a router clock reading implies: wall time minus epoch, in minutes. */
export function clockOffsetMin(epoch: number, local: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(local);
  if (!m || !(epoch > 0)) return null;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return Math.round((wall - epoch * 1000) / 60000) || 0;
}

/** Standard offset of a POSIX TZ string ("PKT-5", "IST-5:30", "EST5EDT,..."), minutes east. */
export function posixOffsetMin(tz: string): number | null {
  const m = /^[A-Za-z]{3,}([+-]?\d{1,2})(?::(\d{2}))?/.exec(tz);
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const west = Math.abs(h) * 60 + min;
  // POSIX counts WEST of UTC: "PKT-5" is five hours EAST.
  return (h < 0 || m[1].startsWith("-") ? west : -west) || 0;
}

export interface RouterZoneInput {
  zonename: string;
  timezone: string;
  clock?: { epoch: number; local: string } | null;
}

export function routerOffsetMin(r: RouterZoneInput, now: Date): number | null {
  if (r.clock) {
    const o = clockOffsetMin(r.clock.epoch, r.clock.local);
    if (o !== null) return o;
  }
  return zoneOffsetMin(r.zonename, now) ?? posixOffsetMin(r.timezone);
}

/** True only when both offsets are known and differ. */
export function zonesDiffer(router: RouterZoneInput, now: Date): boolean {
  const a = routerOffsetMin(router, now);
  if (a === null) return false;
  return a !== browserOffsetMin(now);
}

/** The table entry for the browser's zone, if the router's table carries it. */
export function tableEntryFor(zone: string | null): TimezoneEntry | null {
  if (!zone) return null;
  return TIMEZONES.find((t) => t.zonename === zone) ?? null;
}
