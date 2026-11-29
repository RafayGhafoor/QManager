# Dashboard v4 cards

Frontend only. The backend contracts are in [adaptive-polling.md](adaptive-polling.md) (Invariant 16: `traffic`, `l1`, `cell_lock`), [data-used.md](data-used.md) and [services-health.md](services-health.md).

| Card / row | File | Reads |
|---|---|---|
| Live traffic (Device & Speed) | `components/dashboard/live-traffic-row.tsx`, `traffic-sparkline.tsx`, `hooks/use-traffic-history.ts`, `lib/traffic-history-store.ts`, `lib/bit-rate.ts` | `status.traffic` |
| Data Used + usage dialog + quota | `data-used-row.tsx`, `data-used-dialog.tsx`, `lib/data-usage.ts` | `use-data-used` (`daily`, `quota`, `setQuota`) |
| What's limiting speed (`data-card-id="limiting-speed"`) | `limiting-speed-card.tsx`, `lib/throughput-ceiling.ts` | `status` (carriers, `l1`, per-antenna, `traffic`) |
| Services strip (`data-card-id="services"`) | `services-strip.tsx` | `use-services` |
| Storage notice | `storage-notice.tsx` | `use-storage().install` |
| Last restart row (Device Information) | `restarts-row.tsx` | `use-restarts` |
| Cell lock chips (page rail) | `cell-lock-chips.tsx` | `status.cell_lock` |
| Time-zone banner | `timezone-banner.tsx`, `lib/timezone-compare.ts` | `use-system-settings` |

## Invariants

- **Live traffic ring** timestamps are the browser clock at arrival, never the router's (it can read 1970). It holds 5 minutes, is mirrored to `sessionStorage` (`qm.traffic.v1`, at most every 5 s) and is a module store, so it survives navigation. A device sample delivered twice is kept once. Rates are decimal bits per second (Mbit/s, kbit/s). The chart axis never closes below 10 Mbit/s and then steps 1-2-5, so the area wash means the same thing every poll.
- **Throughput ceiling is derived, not measured.** The formula, the 38.214 MCS table, the 38.101-1 / 36.101 resource-block tables and the assumptions (NR overhead 0.14, LTE 0.25, TDD downlink share 0.74, LTE reusing the NR MCS table, every carrier of a RAT using that RAT's one MCS and rank) are in the header of `lib/throughput-ceiling.ts`. The PRB share scales the estimate only while a download saturates the link (>= 20 Mbit/s), because it only says how much of the cell this device was *given*. With `l1.enabled` false the MCS comes from SINR (attenuated Shannon) and the layers from the antennas that report; the card says the detailed readings are off.
- **Limiting factors appear only when the data supports them**; they are ordered by their rough share of the ceiling.
- **Billing months** come from the router-local `daily` dates and the quota's `reset_day`; "today" is the newest date in the series, never the browser's. GB is 1024^3, like every other size on the dashboard. A period the series only partly covers is labelled.
- **Time-zone banner** compares UTC offsets now (router clock reading, else the IANA name, else the POSIX string) against the browser's. "Use my time zone" needs the browser's zone in `TIMEZONES` (`types/system-settings.ts`); otherwise the button is absent. Dismissal is per router zone in `localStorage` (`qm.tz-banner-dismissed`).
- **Cell lock chip** shows only for `true`; `false` and `null` show nothing. It never offers to clear the lock.
- The services strip is hidden entirely when the endpoint fails or lists nothing. `unknown` is a warning chip, not `down`.
- Geometry for these cards is in `components/dashboard/shapes-v4.ts` (the live tile is pinned at 124 px; skeletons import the same constants).
- No new Material glyphs were needed; every glyph used is already in the subset.

## Tests

`bun test lib` covers `throughput-ceiling`, `bit-rate`, `traffic-history-store`, `data-usage` and `timezone-compare`.
