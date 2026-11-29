# Dashboard v4 + Live RF metrics (2026-11-29)

Operator request: dashboard ideas 1-7 and 10-14 (not 8 per-device traffic, not 9 phone
alerts), fix Live Traffic and Speed Test, and a greenpacket-grade detailed RF page.

## Live evidence (suncomm X75, v0.1.36-suncomm7, read 2026-11-29)

- Default route `rmnet_mhi0.1`. `rmnet_mhi0` (parent) carries the same bytes: summing
  them double counts. No IPA/NSS/HNAT on this MT7981; `xt_FLOWOFFLOAD` loaded, 0 refs,
  no firewall flow-offload option, so netdev counters see all WAN bytes. `ethtool` exists.
- **status.json has no traffic object** (bandwidth monitor was removed upstream on
  2026-10-15), so the dashboard has no live rate at all.
- **Data Used is stuck at 0**: `data_used.sh` defaults `DU_IFACE=rmnet_ipa0`, which does not
  exist here; the QMI WDS source is unavailable (QMI closed on this board).
- Speed test = Ookla CLI `/usr/bin/speedtest` (2.5 MB). Known defects: start waits a fixed
  `sleep 0.8` for the PID file (false "start_failed" with an orphaned test); no timeout
  (hung test = "running" forever); `kill -0` on a reusable PID; fixed `/tmp` output names.
- Cell lock: `AT+QNWLOCK="common/4g"` -> `0`, `"common/5g"` -> `0` (no lock) while camped on
  B1 PCI 104 WITH the n41 leg. Report the lock as a fact; never set or clear it.
- Modem NV reporting toggles enabled 2026-11-29 (each followed by a WAN check, all fine):
  `lte_time_advance`, `nr5g_time_advance`, `nr5g_pathloss`, `ssb_beam_id`, `lte_tx_pwr`.
  Already on: csi_ctrl, *_csi, *_csi_ext, nr5g_dlMCS, lte_ulMCS, nr5g_ulMCS, nr5g_tx_pwr.
  **Never read `nr5g_mimo_layers`** (hazardous in the wrong RAT).
- Measured reply formats (prefix `+QNWCFG: "<key>",`):
  - `lte_csi` `8,1,5,0` = mcs,ri,cqi,pmi ; `nr5g_csi` `1,1,15,7` = mcs,ri,cqi,pmi
  - `nr5g_dlMCS` `1,1,0` ; `lte_ulMCS` `1,5,1` ; `nr5g_ulMCS` `1,25,4` (enable,mcs,...)
  - `lte_tx_pwr` `1,17,-13,-32768,4` = en,PUSCH,PUCCH,SRS,PRACH dBm (-32768 = not transmitting)
  - `nr5g_tx_pwr` `1,13,-22,20,-20` = en,PUSCH,PUCCH,SRS,PRACH (order inferred, like LTE)
  - `lte_time_advance` `1,0` ; `nr5g_time_advance` `1,0,0` ; `nr5g_pathloss` `1,80` (dB)
  - `ssb_beam_id`: one line per beam `1,6,<beam>,<rsrp>,<rsrq>,<pci>`; field 2 is the beam
    COUNT, not the serving beam. Seen: PCI 47 beams 6/5/4/0, PCI 45 beam 0, PCI 776 beam 2.
  - `rrc_state` `0,"LTE",4`
  - `AT+QCAINFO` `"PCC",250,50,"LTE BAND 1",1,104,-75,-10,-45,3` / `"SCC",509070,7,"NR5G BAND 41",47`
- AT cost through `qcmd`: ~6 ms per call (5-call mean, 5 commands).
- Overlay free 9.27 MB and falling with the history archive (capped at 3 MB); an install
  needs >= 10.5 MB. Deploy by file sync, not install.sh.

## Workstreams

| id | scope | files (owned) |
|---|---|---|
| W1 | poller publishes `traffic`, `l1`, `cell_lock`; data used iface fix + daily buckets + quota | `qmanager_poller`, `data_used.sh` (lib + CGI), `types/modem-status.ts`, `types/data-used.ts`, `hooks/use-data-used.ts`, tests |
| W2 | speed test fixes, scheduled tests, archived results | `at_cmd/speedtest_*.sh`, new `qmanager_speedtest_sched`, `hooks/use-speedtest.ts`, `speedtest-dialog.tsx`, `types/speedtest.ts`, cron seed |
| W3 | Live RF page `/cellular/live-metrics` (1 Hz AT sampler, lease-gated) | new daemon + CGI + page + components, sidebar entry |
| W4a | services health, restarts summary, update free-space guard, storage headroom | new `system/services.sh`, `system/restarts.sh`, `qmanager_update` preflight, `system/storage.sh` |
| W4b | dashboard cards: live traffic row, speed-limit card, services strip, storage warning, restarts row, lock fact, data usage chart, TZ banner | `components/dashboard/**` |
| W4c | polish: hide/reorder cards, trend arrows, quality colour alignment, phone-first pass | `components/dashboard/**` (after W4b) |

Order: W1, W2, W3, W4a in parallel; W4b after W1 + W4a; W4c after W4b; opus review; deploy
by file sync; verify.sh; runbook change 69.

## Contracts

### C1 status.json (W1)

```json
"traffic": {"iface":"rmnet_mhi0.1","rx_bps":123456,"tx_bps":7890,"interval_s":2.0,"ts":1795800000},
"l1": {"enabled":true,"age_s":3,
       "lte":{"mcs":8,"ri":1,"cqi":5,"ul_mcs":5},
       "nr":{"mcs":1,"ri":1,"cqi":15,"ul_mcs":25,"tx_power":13},
       "prb":{"mean":120.5,"max":133,"n_rb":133,"src":"nr"},
       "modem_dl_bps":null,"modem_ul_bps":null},
"cell_lock": {"lte":false,"nr":false,"age_s":12}
```
rx = download. Bits per second, integers. `null` when unknown. Rate = delta bytes x 8 /
delta `/proc/uptime` of the default-route interface only (never sum parent + child);
counter going backwards -> skip the sample. `cell_lock` refreshed every ~60 s.

### C2 data_used.sh GET (W1) adds
`"daily":[["2026-11-29",rx_bytes,tx_bytes],...]` (oldest first, <= 400 days, router-local
date) and `"quota":{"monthly_gb":null|number,"reset_day":1..28}`. POST
`{"action":"set_quota","monthly_gb":...,"reset_day":...}` (UCI `quecmanager.data_used.*`).

### C3 speed test (W2)
Archive `/usrdata/qmanager/speedtest_history.jsonl`, <= 500 rows:
`{"ts":..,"trigger":"manual|scheduled","dl_bps":..,"ul_bps":..,"ping_ms":..,"jitter_ms":..,
"server":"..","bytes_dl":..,"bytes_ul":..,"snap":{"rat":"NSA","lte_rsrp":..,"lte_sinr":..,
"nr_rsrp":..,"nr_sinr":..,"nr_band":"n41","ca":2,"prb_mean":..,"nr_mcs":..,"nr_ri":..}}`.
GET `at_cmd/speedtest_history.sh` -> `{"success":true,"rows":[...],"schedule":{"enabled":bool,"interval_h":2|4|6|12|24}}`;
POST `{"action":"set_schedule",...}`. Scheduled default OFF.

### C4 system endpoints (W4a)
- `system/services.sh` GET -> `{"success":true,"services":[{"id":"prx_tunnel","label_key":"...","state":"ok|down|unknown","detail":"..."}]}`;
  only services whose init script exists are listed (nanoproxy, prx-tunnel, smartdns-qm,
  tpws engine, quectel-CM data call).
- `system/restarts.sh` GET -> `{"success":true,"last":{"boot_ts":..,"cause":"power_loss|restart|planned|unknown","down_sec":..},"counts_7d":{"power_loss":n,"restart":n,"planned":n,"unknown":n}}`.
- `system/storage.sh` adds `"install":{"free_kb":..,"required_kb":10752,"ok":bool}`.
- `qmanager_update` preflight refuses install with `ota_insufficient_space` when overlay
  free < required (override via UCI `quecmanager.update.min_free_kb`).

### C5 live RF (W3)
POST `cellular/rf_live.sh` renews a 10 s lease (and spawns the sampler if absent); GET
returns the latest `/tmp/qmanager_rf_live.json` snapshot (fields: ts, rrc, lte{...csi,
ul_mcs, tx{pusch,pucch,srs,prach}, ta}, nr{..., dl_mcs, ul_mcs, tx{...}, ta, pathloss},
beams[[pci,beam,rsrp,rsrq]], carriers[...], traffic{rx_bps,tx_bps}, prb{...}). The
sampler exits 10 s after the last renewal.

## Safety

Builders never ssh to the router; the main session owns every device action. No
`/etc/init.d/qmanager*` file (rule 4). No `stat`, no `tr -d '[:space:]'`, BusyBox ash only,
printf composers on hot paths, jq only on cold paths.
