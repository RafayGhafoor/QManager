# Live RF (`/cellular/live-metrics`)

One-second radio readings while the page is open: synced quality-graded charts, distributions, SSB beam and cell tables, carriers, per-antenna RSRP, timing advance and path loss, a PRB panel and a spectral-efficiency estimate (per band and width: blocks in use, the full-carrier ceiling and the ceiling at this device's share while downloading, plus the combined figure). It is the right-now sibling of Cell History (`/cellular/history`, the archive). It is AT-based on purpose: QMI is closed on this board, so [`live-signal.md`](live-signal.md) (QMI lane) cannot feed it.

## Quick Reference

| Item | Value |
|---|---|
| Page | `app/cellular/live-metrics/page.tsx` -> `components/cellular/live-metrics/live-metrics.tsx` |
| Hook | `hooks/use-rf-live.ts` (`useRfLive`), types `types/rf-live.ts` |
| CGI | `GET\|POST /cgi-bin/quecmanager/cellular/rf_live.sh` (`POST ?stop=1` drops the lease) |
| Sampler | `/usr/bin/qmanager_rf_live` (BusyBox ash daemon, **not** an init script: rule 4) |
| Lease stamp | `/var/run/qmanager/rf_live.lease` (`/proc/uptime` integer seconds, written by the CGI) |
| Singleton | `flock -n` on `/var/run/qmanager/rf_live.lock` held for the daemon's life; pid in `rf_live.pid` |
| Snapshot | `/tmp/qmanager_rf_live.json` (0644, written by rename; read through `qm_trusted_file`) |
| Tests | `tools/rf-live-test/run.sh` (daemon + fixtures), `bun test components/cellular/live-metrics` |
| Chart reuse | `HistoryChart` via its optional `live` prop, `quality-grade.ts`, `syncNearest`, `chart-time.ts` |

## Invariants

1. **Read-only.** Every AT command is a query. No set command, no `AT+QCAINFO=1` wrapper (plain `AT+QCAINFO` only), and never any `*_mimo_layers` key (firmware hazard in the wrong RAT). `tools/rf-live-test/run.sh` asserts both on the call log.
2. **Lease-gated.** The page POSTs every 4 s while visible; the sampler exits when the stamp is more than 10 s old, removes its snapshot and pid file, and a hidden tab or Pause stops renewing. Unmount sends `?stop=1` so it ends within a second. A sampler can never outlive its audience.
3. **One instance.** Two POSTs racing at start both spawn; the loser exits at the flock.
4. **RAT-gated reads.** The serving cell is read first; only that RAT's keys are requested (LTE: no `nr5g_*`, SA: no `lte_*`). A key that answers `ERROR` inside a compound line drops batching to one key per call for the rest of the process.
5. **Handover gate.** On the tick where the RAT or a serving PCI changed, only the serving cell is published (no L1 reads, slow half reset), like the poller's `l1_stats` identity gate.
6. **Busy backs off.** `modem_busy` / `scan_in_progress` (an `AT+QSCAN` owns the lane for minutes) publishes `{"error":"busy"|"scan"}` and sleeps 2 s; `QCMD_WAIT_MS=1500` so a call never queues long behind it.
7. **Absent is null.** `-32768` becomes `null`; the page draws a gap or an empty track, never zero.
8. **Default-route interface only** for throughput (`/proc/net/route` lowest metric, `/sys/class/net/<if>/statistics`), rate = byte delta x 800 / uptime centiseconds. `rmnet_mhi0` and `rmnet_mhi0.1` are never summed (same bytes). A counter going backwards skips the sample.
9. **No jq in the loop.** One awk pass composes the whole JSON; `printf` frames it; `mv` publishes it.

## AT list and cadence

Every tick (fast): `AT+QENG="servingcell"`, then `AT+QNWCFG=` keys `lte_csi`, `nr5g_csi`, `nr5g_dlMCS`, `lte_ulMCS`, `nr5g_ulMCS`, `lte_tx_pwr`, `nr5g_tx_pwr`, `rrc_state`, `lte_csi_ext`, `nr5g_csi_ext`, `up/down` (per RAT, batched 5 per `qcmd` call with `;+QNWCFG=`).

Every 3rd tick (slow, and on the first tick after a RAT change): `ssb_beam_id`, `lte_time_advance`, `nr5g_time_advance`, `nr5g_pathloss` (batched), `AT+QCAINFO`, `AT+QRSRP`. The slow reply is re-parsed every tick so a snapshot is always whole; `slow_mono` is its age.

Reply formats (measured, [plan](../plans/2026-11-29-dashboard-v4.md)): `lte_csi` / `nr5g_csi` = `mcs,ri,cqi,pmi`; `*_csi_ext` = `1,mcs,ri,cqi,pmi,?,prb,?` (field 7 is the DL PRB count, as in `l1_stats.sh`); `nr5g_dlMCS`, `*_ulMCS` = `enable,mcs,?`; `*_tx_pwr` = `en,PUSCH,PUCCH,SRS,PRACH` dBm; `*_time_advance` = `en,ta[,?]`; `nr5g_pathloss` = `en,dB`; `ssb_beam_id` = `1,<beam count>,<beam>,<rsrp>,<rsrq>,<pci>` (field 2 is a **count**, not the serving beam); `rrc_state` = `0,"LTE",4`; `up/down` = `ul,dl` bit/s.

**Cost (derived, not measured):** ~6 ms per `qcmd` call. Batched NSA is 4 calls on a fast tick and 7 on a slow tick, about 5 calls/s average, ~30 ms/s; fully sequential (batch size 1) is 12 / 18 calls, about 13/s average, ~80 ms/s. Plus ~1 awk, 1 date, 1 mv, 1 sleep per tick. Re-measure on the device (`poller_tier`, load, uptime-delta of the daemon's `/proc/<pid>/stat` cutime+cstime) before quoting.

## Snapshot (`rf_live.sh` GET)

```json
{"success":true,"available":true,"v":1,"ts":1795800000,"mono":100.00,"seq":1,"slow_mono":100.00,
 "rat":"NSA","state":"CONNECT","rrc":{"rat":"LTE","state":4},
 "lte":{"band":1,"earfcn":250,"pci":104,"bw_mhz":10,"rsrp":-75,"rsrq":-11,"rssi":-46,"sinr":4,"cqi":5,"ri":1,"mcs":8,"pmi":0,"ul_mcs":5,"prb":6,
        "tx":{"pusch":17,"pucch":-13,"srs":null,"prach":4},"ta":3,"ant":[-85,-124,-118,-75]},
 "nr":{"band":41,"arfcn":509070,"pci":47,"bw_mhz":50,"scs_khz":30,"rsrp":-58,"rsrq":-10,"sinr":30,"cqi":15,"ri":1,"mcs":1,"pmi":7,"ul_mcs":25,"prb":2,
       "tx":{"pusch":13,"pucch":-22,"srs":20,"prach":-20},"ta":-512,"pathloss":80,"ant":[-58,-99,null,null]},
 "modem":{"dl_bps":299388,"ul_bps":96672},
 "beams":[[47,0,-80,-11],[45,0,-104,-15]],
 "carriers":[{"type":"PCC","tech":"LTE","band":"B1","earfcn":250,"bw_mhz":10,"pci":104,"rsrp":-75,"rsrq":-10,"rssi":-45,"sinr":null}],
 "traffic":{"iface":"rmnet_mhi0.1","rx_bps":1000000,"tx_bps":5000}}
```

`{"success":true,"available":false}` before the first sample or when the sampler is not installed. An error tick is `{"success":true,"available":true,"v":1,"ts":..,"mono":..,"seq":..,"error":"busy|scan|not_ready|timeout|failed"}` with no readings. LTE SINR is QENG's `2x-20` conversion (0..25 only); NR carriers' SINR is QCAINFO `raw/100`; LTE carrier SINR is not published (QCAINFO RSSNR oddity, known-issues 25). ANT values keep the modem's other sentinels (-140); the page reads them through `normalizeSignalValue`.

## Frontend

- `useRfLive`: lease renewed every 4 s, GET every 1 s, both stopped on a hidden tab, Pause and unmount. Status: `connecting | live | stale | modem_busy | paused | hidden | unavailable`. Silent: no toasts.
- `buffer.ts`: ring of 600 points (10 min at 1 Hz) in memory only, stamped with the **browser** receive time (the router clock can read 1970 after boot). Window selector 1 / 5 / 10 min, Pause/Resume, Clear. A silence over 4 s cuts a null row so the line breaks.
- Charts: `HistoryChart` with `live={{syncId, syncToleranceMs, formatTick, tooltip}}`: one crosshair for every chart, `HH:MM:SS` axis, tooltip with the second and the reading's quality colour, no entrance animation. Grades are `GRADES` from `quality-grade.ts` (same thresholds as Cell History).
- Panels: header strip, throughput (area fill with a floored 100 Mbit/s scale), PRB share next to download (LTE anchor dashed and NR solid, each over its own carrier), LTE and NR cards (RSRP, RSRQ, SINR, CQI, rank, DL/UL MCS, PUSCH power, PUCCH/SRS/PRACH as values), timing advance + path loss, beams and cells detected, carriers, per-antenna RSRP (`ANTENNA_PORTS`, `antennaHealth`), distributions (rank, CQI, DL MCS histograms; SINR vs MCS and PRB vs rate scatters), spectral-efficiency estimate.

## Estimates and their sources (`calc.ts`)

- **LTE timing advance:** index x 16 Ts x c / 2 = **78.125 m per step** (TS 36.213 4.2.3, Ts = 1/30.72 MHz).
- **NR timing advance:** distance = \|N_TA\| x Tc x c / 2 (Tc = 1/(480 kHz x 4096), the Cellular Information card's conversion, so the pages agree); resolution = **16 x 64 x Tc x c / 2 / 2^mu** (78.125 m at 15 kHz, 39.06 m at 30 kHz, mu from the NR cell's SCS). The modem's NR TA unit is assumed to be N_TA in Tc; labelled an estimate.
- **N_RB:** LTE 6/15/25/50/75/100; NR FR1 TS 38.101-1 Table 5.3.2-1 (15/30/60 kHz).
- **NR rate:** bits/RE (TS 38.214 Table 5.1.3.1-2, 256QAM, `Qm x R/1024`) x layers x 12 x N_PRB x 14 x 2^mu x 1000 x (1 - 0.14) x TDD share (0.75 assumed on TDD bands). Check: MCS 27, 4 layers, 273 PRB at 30 kHz is ~2.3 Gbit/s.
- **LTE rate:** TBS per PRB per subframe (TS 36.213 Table 7.1.7.1-1 MCS -> I_TBS, Table 7.1.7.2.1-1 100-PRB column / 100) x PRB x layers x 1000. MCS 28 x 100 PRB = 75.376 Mbit/s per layer. The 256QAM LTE table is not used, so a 256QAM LTE cell reads low at high MCS. TDD LTE bands use an assumed 0.6.
- MCS and rank are the mean of the last 10 readings.

## Lifecycle

`install.sh` copies `usr/bin/*` (755) and the whole CGI tree, so nothing per-file is needed; `uninstall.sh` `killall`s every `/usr/bin/qmanager_*` present, removes them, removes `/var/run/qmanager` (lease, pid, lock) and `/tmp/qmanager_rf_live.json`. An install while a page is open leaves the old process running until its lease lapses. The deferred install and file-sync deploy rules in `CLAUDE.md` apply; the sampler needs no reboot.

## Not verified on a device (builder had no device access)

Compound-batch behaviour of the live modem, plain `AT+QCAINFO` returning rows without the enable wrapper, the real per-call cost, SSR behaviour under 1 Hz L1 reads, and the NR TA unit. The harness proves parsing, gating and lease logic against recorded reply formats only.
