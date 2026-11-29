# Services Health, Restarts and Update Headroom

Three small read-only backend endpoints and one guard, added for the dashboard v4 work (plan `docs/plans/2026-11-29-dashboard-v4.md`, contract C4). The dashboard cards that show them belong to another workstream; this doc covers the backend, the hooks and the Software Update guard.

## Files

| Layer | Path |
|---|---|
| Services CGI + lib | `scripts/www/cgi-bin/quecmanager/system/services.sh`, `scripts/usr/lib/qmanager/services_health.sh` |
| Restarts CGI + lib | `system/restarts.sh`, `usr/lib/qmanager/restarts_summary.sh` |
| Headroom lib | `usr/lib/qmanager/storage_lib.sh` (used by `system/storage.sh` and `qmanager_update`) |
| Guards | `qmanager_update` `preflight()`; `install.sh` `check_install_space()` (inline duplicate, `--force-space` skips) |
| Frontend | `hooks/use-services.ts` (30 s), `hooks/use-restarts.ts` (60 s), `hooks/use-storage.ts` (`install`), `types/services.ts`, `types/restarts.ts`, `types/storage.ts`; Software Update banner in `components/system-settings/software-update/software-update.tsx` |
| Tests | `tools/services-test/run-tests.sh` (127 cases; passes under bash-as-sh and dash; fixtures for `/proc/net/*`, `ubus`, `uci`, `df`, `boot_log.jsonl`) |

## `GET system/services.sh`

`{"success":true,"services":[{"id","state","detail"}]}`, ids in this order: `nanoproxy`, `prx_tunnel`, `smartdns`, `video_optimizer`, `data_call`. States: `ok | down | off | unknown`.

- **Only services that exist are listed** (init script `/etc/init.d/nanoproxy`, `prx-tunnel`, `smartdns-qm`; the redirect engine binary `/usr/bin/tpws`). `data_call` is always listed. The same code therefore serves any install; most boxes list only smartdns/video optimizer/data call.
- **ok needs running AND observed.** nanoproxy: procd instance running + LISTEN (0A/8A) on a loopback/wildcard address at port 18080. prx_tunnel: instance running + an ESTABLISHED (01) socket to the target's ssh port; the target host (the `user@host` argv element) and `-p` are parsed from the procd command, and a dotted-IPv4 host must match the remote address (v4-mapped tcp6 rows included); a hostname cannot be compared without a lookup, so any connection to that port counts. smartdns: UCI `quecmanager.smartdns.enabled=1` + UDP 5353 bound (state 07); `off` when disabled. video_optimizer (tpws): `off` unless `video_optimizer.enabled=1`, Masquerade off and the engine is `tpws` (or unset); then a LISTEN on 12443 is the proof, same fact as `dpi_engine_status`. data_call: a process whose argv0 is `quectel-CM` + a default route in `/proc/net/route` (detail: interface, `no_cm`, `no_route`).
- **`unknown` is not `down`**: it means the procfs table itself was unreadable.
- Port hex values are computed with `printf '%04X'` (18080 is `46A0`, not `469C`).
- procd JSON is parsed from the raw `ubus call service list` text with awk, not jsonfilter wildcards, so pretty and compact dumps both work and no jsonfilter feature level is assumed.
- The quectel-CM scan matches whole argv elements only; a process that merely mentions the name (`grep quectel-CM`, an awk program) does not count. No `pgrep`.
- Cost: no jq, no per-process loop. Two awk passes over `/proc/net`, one over `/proc/*/cmdline` (via `cat | tr | awk`), one over `/proc/net/route`, up to two `ubus` calls and four `uci -q get`.

## `GET system/restarts.sh`

`{"success":true,"last":{boot_ts,last_alive_ts,down_sec,cause}|null,"counts_7d":{power_loss,restart,planned,unknown},"uptime_s":N,"clock_ok":bool}` from `/usrdata/qmanager/boot_log.jsonl` (written once per boot by `boot_log_try` in the poller; see [Connection Quality](connection-quality.md) restart history). One awk pass.

- Unrecognised `cause` counts as `unknown`; malformed or torn rows are skipped; `null` fields stay `null`.
- **Clock gate** mirrors the poller's `clock_trusted()` (ntp marker `/tmp/qmanager_clock_synced`, dnsmasq `/var/state/dnsmasqsec`, or uptime >= 1800 s) AND a date past 2024-01-01. Only then is the window `now - 7 d`. Otherwise `clock_ok:false` and the counts cover the **last 50 rows by order**. The UI must say so rather than present them as "last 7 days".

## Update free-space guard

`storage_lib.sh`: free KB is the Available column of `df -P -k` for the first readable of `/overlay`, `/usrdata`, `/www`; required is 10752 KB (10.5 MB), overridable with UCI `quecmanager.update.min_free_kb` (integer, clamped 2048..65536, junk falls back to the default). Measured context: an install's transient flash use was ~9 MB on a 32 MB UBIFS overlay (the web tree is staged beside the live one).

- `qmanager_update preflight()` (every mode: install, download, install_staged, rollback) calls `die ... ota_insufficient_space` **before** the watchdog is stopped or anything is downloaded, so a refused run changes nothing. The status file carries the code; the page resolves it through `errors.ota_insufficient_space` (all five catalogs).
- `install.sh` repeats the check at the start of a real run (`check_install_space`, a deliberate inline duplicate: install.sh runs from a fresh tree before the libs are copied). `--force-space` skips it. The ipk `--configure` path is not guarded (opkg owns that transaction).
- **Unreadable df fails open** (`SL_OK` empty, `install.ok:true`, `free_kb:null`): refusing an update on a missing reading is worse than the risk.
- `storage.sh` adds `"install":{"free_kb","required_kb","ok"}` to its response (also when the `/usrdata` df fails: `storage:null`, `install` still present).
- Software Update shows a warning `Banner` (free vs required in MB, no paths or UCI names) and disables Download, Install and the version Install button while `install.ok === false` and the page can still offer an update (not while a run is in flight, not for a package-managed install).

## Invariants

- All three endpoints are GET-only, authenticated like every system CGI, and must stay cheap: no jq loops, no AT, no flash writes.
- Keep `check_install_space` in `install.sh` and `storage_lib.sh` in step (same default, clamp and candidate paths).
- A new service needs: an existence gate (its init script/binary), a state rule that distinguishes `down` from `off`, a fixture in `tools/services-test/`, and a row in `types/services.ts` / `use-services.ts` (unknown ids are dropped by the hook).
- Never add `/etc/init.d/qmanager*` scripts for these (installer cleanup deletes them).

## Not measured

No on-device timing of `services.sh` yet (target < 100 ms on the ARM box); the harness runs against fixtures on a dev machine and dash, not the device BusyBox.
