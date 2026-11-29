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
- **Throughput ceiling is derived, not measured.** The formula, the 38.214 MCS table, the 38.101-1 / 36.101 resource-block tables and the assumptions (NR overhead 0.14, LTE 0.25, TDD downlink share 0.74, LTE reusing the NR MCS table, every carrier of a RAT using that RAT's one MCS and rank) are in the header of `lib/throughput-ceiling.ts`. The PRB share scales the estimate only while a download saturates the link (>= 20 Mbit/s), because it only says how much of the cell this device was *given*. **Per carrier:** with `l1.lte.prb` / `l1.nr.prb` each RAT's share applies to its own serving carrier (the first carrier of that RAT; secondary carriers keep their full rate), and the card lists every carrier (band Tag, width, blocks used / total and %, its estimate) above a combined total. `shareApplied` (the busy-cell factor) is the share of the fastest carrier that has one. With `l1.enabled` false the MCS comes from SINR (attenuated Shannon) and the layers from the antennas that report; the card says the detailed readings are off.
- **Limiting factors appear only when the data supports them**; they are ordered by their rough share of the ceiling.
- **Billing months** come from the router-local `daily` dates and the quota's `reset_day`; "today" is the newest date in the series, never the browser's. GB is 1024^3, like every other size on the dashboard. A period the series only partly covers is labelled.
- **Time-zone banner** compares UTC offsets now (router clock reading, else the IANA name, else the POSIX string) against the browser's. "Use my time zone" needs the browser's zone in `TIMEZONES` (`types/system-settings.ts`); otherwise the button is absent. Dismissal is per router zone in `localStorage` (`qm.tz-banner-dismissed`).
- **Cell lock chip** shows only for `true`; `false` and `null` show nothing. It never offers to clear the lock.
- The services strip is hidden entirely when the endpoint fails or lists nothing. `unknown` is a warning chip, not `down`.
- Geometry for these cards is in `components/dashboard/shapes-v4.ts` (the live tile is pinned at 124 px; skeletons import the same constants).
- W4b needed no new Material glyphs; the polish layer added `trending_up`, `trending_down` and `trending_flat` (trend arrows).

## Polish layer (W4c)

### Hide and reorder

- Every card has a stable id (`lib/dashboard-layout.ts`, `DASHBOARD_CARDS`): `network`, `signal` (the LTE and 5G carrier pair is one card), `device-info`, `carrier-aggregation`, `limiting-speed`, `device-metrics`, `connection-quality`, `recent-activities`, `services`, `signal-history`. Each wrapper carries `data-card-id`.
- The preference is per browser: `localStorage` key `qm.dashboard.layout.v1`, `{v:1, order, hidden}`. A wrong version or malformed value is the default; unknown ids are dropped; an id the saved order lacks is inserted after its nearest default predecessor. The default layout stores nothing (the key is removed). A blocked storage keeps the edit in memory for the session.
- **Bands come from runs.** The page is not a free grid: `groupBands` forms a hero band from consecutive `network` / `signal` / `device-info`, a row of up to three from consecutive trio cards (`device-metrics`, `connection-quality`, `recent-activities`; one card spans the row, two split it), and every other card is a full-width band. Hiding a card removes it from its run; moving a card past one of another kind starts a new band. Inside the hero band `device-info` sits on the right unless it comes first in the order (then it leads, on phones too).
- **A hidden card is not mounted**, so its own polling stops. The page also gates the `useRadioDetails` read on `device-metrics` and the live LTE overlay on `signal`. The trends hook is not gated on card visibility because the phone glance reads the same trends (see below), so it makes two cached reads a minute even with those cards hidden.
- Customize (`customize-dialog.tsx`, header button): per card an eye toggle and move up / down. All plain buttons; after a move focus returns to the same direction on the card's new row (the other one at an end) and a polite live region says where it landed. Moves skip hidden cards.
- **Toast decision** (`docs/reference/toast-confirmation.md`): hide, show and reorder are instant per-browser preferences and the page behind the dialog changes as they happen, so they do not toast. Reset to default is the one multi-card action and toasts (`customize.toast_reset`, fixed id). Drag to reorder was not built.

### Trend arrows

- `lib/trend.ts`: mean of the last 15 min against the mean of the 45 min before, anchored on the archive's own `window.end` (the router wall clock at generation), never the browser clock. Dead-bands 1 dB (RSRP), 2 dB (SINR), 5 ms (latency). Fewer than 3 readings in the recent window or 10 in the prior one is `null` and nothing renders. Higher is better for RSRP and SINR, lower for latency; the glyph is direction, the ink is the verdict (green better, red worse, neutral steady), the accessible name says both. Tip: "Last 15 min vs previous 45 min: -3 dB"; a touch press toggles it.
- RSRP and SINR come from `useCellHistory("1h", {panels: ["rsrp","sinr"]})`, read off the per-carrier series (`carriers[]`): the carrier whose channel the card shows now, else the technology's usual primary (`pickCarrier`). SINR points go through `normalizeMetricValue` (the carrier SINR column can carry a raw QCAINFO value). Latency comes from `usePingHistory("1h")` (`points[].avg`). The dashboard's own Signal History is a 2-minute RAM ring and the latency ring is 10 minutes, so neither could say what the last hour did. Both hooks read at most every 60 s and nothing while the tab is hidden; the CGI caches the response for ~55 s.
- Mixed windows are not hidden: a handover inside the hour is read against the carrier now serving only if that carrier has history.

### Quality colour alignment

Shared grading now lives in `lib/quality-grade.ts` (`GRADES`, `gradeQuality`, `gradeBarTone`, `isPastGood`); `components/cellular/history/quality-grade.ts` re-exports it and keeps the colour half. Audit of dashboard surfaces that colour a graded value:

| Surface | Before | Now |
|---|---|---|
| Signal cards (RSRP / RSRQ / SINR) | `getSignalQuality` on the `*_THRESHOLDS` | unchanged: identical to `GRADES` (test) |
| Carrier Aggregation per-carrier RSRP | identity bar (primary / lte), unscored | unchanged on purpose: identity colour never says healthy |
| Connection Quality latency bar | amber at the poller profile's cut, red at 2x it | `GRADES.lat` (30 / 60 / 100 ms), bar full scale 125 ms. The reachability strip keeps the profile's cut: that is a verdict, not a graded value |
| Connection Quality jitter strip | amber from 15 ms, red from 40 ms | `GRADES.jit` (good to 15, fair to 30, poor above) |
| Device Metrics temperature, CPU | warn 60 / 75 °C, 70 / 90 % with `>=` | `GRADES.temp`, `GRADES.cpu`; the same cut values, boundary now `>` like Cell History |
| Device Metrics memory | warn 70 %, red 90 % | `GRADES.mem` (80 / 92 %): this was the one real mismatch |
| Data Used quota meter | 80 / 100 % of the quota | unchanged: a quota is not a graded reading |

The Device Metrics and Connection Quality meters keep the operational tones (success / warning / destructive, or `primary` for CPU and memory), now picked by `gradeBarTone`, not the five-stop ramp.

### Phone first

- `glance-strip.tsx` leads the page below `@4xl/main` and is `hidden` above it: network and carrier, live download and upload, RSRP and SINR of the leg that carries the session (NR when the session is on NR), latency. Quality figures follow the ramp rule (ink, a bar beside it, an `sr-only` quality word); the latency bar is fuller-is-better here. It reads the status poll the page already makes.
- Progressive disclosure keys on the page container, not the card: below `@xl/main` (36 rem) the signal cards show band, RSRP and SINR and keep channel, cell id, RSRQ, RSSI and SCS behind "More"; Connection Quality keeps the two latency rows, the reachability strip and the footer and tucks the probe target, last outage and jitter strip behind "More". From 36 rem every row shows, no toggle.
- The signal rows are a `minmax(0,1fr)` grid and narrow below a 20 rem card (`@max-xs/card`: 32 px lane, 64 px value) so a half-width card at a desktop width no longer spills its rows past its padding. The Data Used expand control got the coarse-pointer 44 px hit area.
- Checked headless at 360 and 390 px against a mock backend: no horizontal scroll, desktop (1280 px) unchanged.

### Data Used errors

`useDataUsed` exposes `error` (the last read failed; cleared by the next good answer). The usage dialog renders an error state with Retry only when nothing is on screen yet and hides the quota editor then, instead of "No daily totals yet".

## Tests

`bun test lib` covers `throughput-ceiling`, `bit-rate`, `traffic-history-store`, `data-usage`, `timezone-compare`, `trend` (windows, dead-bands, direction against verdict, insufficient data, carrier pick), `dashboard-layout` (normalising, new-card placement, edits, bands, store round-trip and failing storage) and `quality-grade` (agreement with the signal and latency helpers).
