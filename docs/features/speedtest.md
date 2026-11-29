# Speed Test (run, archive, schedule)

Dashboard speed test: the Ookla CLI (`/usr/bin/speedtest`) run as a supervised background job, an archive of every completed test, and an opt-in scheduled run. UI: `components/dashboard/speedtest-dialog.tsx` (Test view) + `speedtest-history.tsx` (History view), tile in `device-metrics.tsx`.

## Files

| Layer | File | Role |
|---|---|---|
| Lib | `scripts/usr/lib/qmanager/speedtest_lib.sh` | Everything: run dir, `st_start`, `st_status`, `_st_finalize_core`, `st_watchdog`, archive, schedule decision, cron line |
| Supervisor | `scripts/usr/bin/qmanager_speedtest_run` | Owns ONE Ookla process: launch, watchdog, finalize |
| Cron worker | `scripts/usr/bin/qmanager_speedtest_sched` | Hourly: decide, then `st_start scheduled` |
| CGI | `at_cmd/speedtest_start.sh`, `speedtest_status.sh`, `speedtest_check.sh`, `speedtest_servers.sh`, `speedtest_history.sh` | Thin wrappers over the lib |
| Frontend | `lib/speedtest-store.ts` (shared poller), `hooks/use-speedtest.ts`, `hooks/use-speedtest-history.ts`, `lib/speedtest-history.ts`, `types/speedtest.ts` | |
| Tests | `tools/speedtest-test/` (`sh run.sh`, fake `speedtest`, dash), `lib/speedtest-store.test.ts`, `lib/speedtest-history.test.ts` | |

## Invariants

1. **Run state is in the root-only run dir**, `/var/run/qmanager/speedtest/` (0700, `qm_run_dir` / `qm_root_dir`), never fixed `/tmp` names. Files: `lock`, `pid`, `meta`, `ready`, `child`, `output`, `error`, `timeout`, `cancelled`, `result.json`, `failed.json`, `last_manual`, `last_scheduled`. `/var/run` is tmpfs, so a reboot clears it.
2. **One writer at a time.** `st_start`, the supervisor's finalize and the status CGI's orphan harvest all take the same flock (fd 9 on `lock`; BusyBox has no `-w`, so `flock -x -n` is polled every 0.2 s). The spawned supervisor gets fd 9 closed (`9<&-`): an inherited copy would hold the lock for the whole run and stall its own finalize.
3. **Start does not guess a PID file.** The spawner records `$!`, then waits at most `ST_START_TICKS` x 0.2 s (5 s) for the supervisor's `ready` marker. If the supervisor never gets ready it is killed (`st_kill_run`, supervisor and Ookla child) and the start answers `start_failed`. The old fixed `sleep 0.8` gave a false `start_failed` plus an orphaned running test on a slow `/etc/profile`.
4. **Liveness is `kill -0` AND `/proc/<pid>/cmdline` contains `speedtest`** (`st_pid_alive`). The supervisor (`qmanager_speedtest_run`) and the binary both match; a reused pid does not.
5. **Watchdog.** Ookla is killed (TERM, then KILL after 2 s) when the run exceeds `ST_MAX_RUN_S` (150) or the output file has not grown for `ST_STALL_S` (45). It uses the uptime clock (a 1970 -> now clock step must not fire it) and leaves a `timeout` marker; the verdict is `{"status":"error","error":"timeout"}`. A `result` line in the output wins over a late kill. A timed-out run is not archived.
6. **The supervisor finalizes**, not the status poll, so a scheduled run (nobody polling) is archived. `_st_finalize_core` is idempotent and removes the pid file LAST. A run whose supervisor died without finalizing (crash, power cut) is settled by the next status poll or the next start, under the lock.
7. **`speedtest_status.sh` runs no jq** (it is polled every 500 ms while Ookla saturates the core): `read`/`tail`/`grep`/`printf` only. It forwards only complete `testStart|ping|download|upload` lines (ending `}}`); log events and a half-written last line are skipped. The verdict, once written, is kept until the next start.
8. **Archive** `/usrdata/qmanager/speedtest_history.jsonl` (flash): ONE `>>` append per completed test (manual or scheduled), newest last. At more than 550 rows it is rewritten durably (`qm_durable_write`) to the newest 500, so a rewrite happens once per 50 tests. `ts` is 0 when the clock was never set; the UI lists such a row but never plots it. Row (C3): `ts, trigger, dl_bps, ul_bps` (BITS/s; the live CLI lines are bytes/s), `ping_ms, jitter_ms, server, bytes_dl, bytes_ul, snap`.
9. **`snap`** is read at completion from `/tmp/qmanager_status.json` with `jsonfilter` (no jq): `rat` (`LTE`/`NSA`/`SA`), `lte_rsrp`, `lte_sinr`, `nr_rsrp`, `nr_sinr`, `nr_band` (lower case), `ca` (carrier components), and, only while `l1.age_s <= 60`, `prb_mean`, `nr_mcs`, `nr_ri`. Every field is `null` when absent.
10. **Schedule** is UCI `quecmanager.speedtest.schedule_enabled` / `schedule_interval_h` (2, 4, 6, 12, 24), default OFF. `install.sh` seeds `0` / `6` only when the keys are unset. Turning it on writes an hourly cron line (`17 * * * * /usr/bin/qmanager_speedtest_sched  # qmanager_speedtest_sched`, read-filter-write like `system/update.sh`); turning it off removes it. The seed never writes the cron line.
11. **The cron worker decides, the lib starts.** `qmanager_speedtest_sched` first passes the clock-step guard (`_qm_timer_fire_allowed ""`: sane year, uptime >= 300 s; see [`scheduled-jobs.md`](scheduled-jobs.md)), then `st_sched_decide` prints `run` or `skip <reason>`: `disabled`, `not_installed`, `running`, `no_wan` (no UP default route in `/proc/net/route`), `clock`, `recent_manual` (a manual start < 30 min ago), `not_due`. Due means `now - last scheduled start >= interval - 10 min` (an hourly tick plus a ~1 min test would otherwise slip a whole hour). The last start is the newer of the run-dir stamp and the archive's last scheduled row (so it survives a reboot). A scheduled test always uses the automatic server.
12. **Frontend: one poller.** `lib/speedtest-store.ts` owns the run state; the tile (`watch`) and the dialog are subscribers. The loop runs at 500 ms while a test runs, at 10 s for a watcher, not at all otherwise, and pauses while the tab is hidden. A stale `error` verdict (an overnight scheduled timeout) is not adopted as a view; only a run the store was following ends in the error view. `failedAt` is only set on the running -> error transition, not on every watch poll.

## CGI contracts

- `speedtest_start.sh` POST `{"server_id"?: n}` -> `{"success":true,"pid":n}` or `{"success":false,"error":"already_running|not_installed|start_failed","detail":"..."}`.
- `speedtest_status.sh` GET -> `{"status":"idle"}`, `{"status":"running","phase":"initializing|ping|download|upload","progress":<line>|null}`, `{"status":"complete","result":{...}}`, `{"status":"error","error":"speedtest_failed|timeout","detail":"..."}`.
- `speedtest_history.sh` GET -> `{"success":true,"rows":[...],"schedule":{"enabled":bool,"interval_h":n,"next_ts":n|null}}`. POST `{"action":"set_schedule","enabled":bool,"interval_h":2|4|6|12|24}` -> `{"success":true,"schedule":{...}}`; `{"action":"clear_history"}` -> `{"success":true}`. Errors: `invalid_value`, `invalid_action`.

## Lifecycle

`install.sh` copies the lib and both bins (`install_dir_flat`), seeds the UCI keys, and `retire_speedtest_tmp` drops the old `/tmp/qmanager_speedtest*` files (unless a legacy test is still alive). `uninstall.sh` removes the cron line (its pattern matches `/usr/bin/qmanager_` and `# qmanager_speedtest_sched`), the archive, and `/var/run/qmanager`. A package removal keeps the cron line with the UCI config it mirrors.

## Tests

`sh tools/speedtest-test/run.sh` (dash; shims for `flock`, `jsonfilter`, `uci`, `crontab`, and a fake `speedtest` with `normal|hang|hang-immune|stall|stream|error|crash` modes) covers the slow-supervisor start, the wedged-start kill, the watchdog (stall, ceiling, TERM-immune), the pid-reuse check, archive append and the 500/550 cap, the schedule decision matrix, the cron worker end to end, cron line idempotence, and the CGI envelopes. Not covered: BusyBox ash itself (dash stands in) and a real Ookla run, which spends cellular data; owed on the device.

## Not done / known gaps

- The status poll still forks about six processes per request (pid check, `tail | grep | tail`); a poll count under a real test load was not measured.
- A scheduled test uses real data (several hundred MB per run); the UI says so beside the control, but there is no data-cap guard.
