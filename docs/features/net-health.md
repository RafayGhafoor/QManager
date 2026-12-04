# net-health watchdog

Bounded auto-heal for the LAN's DNS path (smartdns + dnsmasq), the tpws redirect and
Force-TCP drift. Daemon `scripts/usr/bin/net_health`, procd service
`scripts/etc/init.d/net-health` (START=99, respawn 3600 5 5), one tick every 60 s.
Test harness: `tools/net-health-test/run-tests.sh` (shims for every command; 155 cases).

## Invariants

- **Name.** The init script is `net-health`, never `qmanager*`: `install.sh`'s
  `cleanup_legacy_scripts()` deletes unknown `/etc/init.d/qmanager*` files. Because the
  installer's `qmanager*` globs miss it, `install.sh` stops it before the file copy,
  enables and starts it explicitly, and `uninstall.sh` removes it by name (lifecycle
  lockstep).
- **The opt-out is UCI, read every tick**, so the instance always runs:
  `quecmanager.net_health.enabled` (unset = on, `0` = idle and undo its own failover),
  `quecmanager.net_health.dry_run=1` (log the action, take none).
- **No DNS action while the WAN is down.** The gate is the default route plus a fresh
  `/tmp/qmanager_ping.json`. The tpws and Force-TCP checks are local and still run.
- **The smartdns probe needs a positive answer.** smartdns-rs `resolve` exits 0 for every
  outcome and prints the same text for NXDOMAIN and SERVFAIL, so healthy means a
  never-cached `<random>.1-2-3-4.sslip.io` (or nip.io) name resolving to `1.2.3.4`, asked
  directly at `127.0.0.1:<port>`. The C smartdns build has no `resolve`; the probe then
  reports `unsupported` and the DNS ladder never runs.
- **Every DNS heal is gated twice:** the same name is asked again, and the carrier
  resolver must answer it. If the carrier can't, the problem is upstream, not smartdns.
- **A soft negative is not a failure.** Both providers answering a fast "no records" while
  the LAN probe (a third name through dnsmasq, same tick) still resolves is logged once per
  episode as `smartdns_negative` and counts neither toward the ladder nor as healthy. It
  never heals: on the X75, 13 restarts in a night did not stop such episodes, and the LAN
  was unaffected. Timeouts, errors, `not_listening` or a failing LAN probe still count.
  State fields: `neg_episodes`, `neg_ticks`.
- **Per-upstream diagnosis.** `smartdns_negative` and `smartdns_failing` carry `upstreams:
  <host>=ok|NEG|TO|ERR ...`. That is every `server` line of `smartdns.conf` plus the custom
  file, deduplicated, `quic://` skipped, asked in parallel for the failing name with `smartdns
  resolve -H/-S/-T/-U @<server>` (6 s each), at most once per 10 min (`NH_DIAG_MIN`,
  `last_diag`). It costs ~2 s of wall time on the X75 with 8 upstreams.
- **Ladder:** 2 failures -> `smartdns-qm restart` (<= 1 / 15 min); 2 more -> failover;
  10 healthy probes -> failback. dnsmasq not answering `net-health-probe.lan` for 2 ticks
  -> dnsmasq restart (<= 1 / 15 min).
- **Budget:** at most 4 heal actions per rolling hour. When it runs out, nothing heals,
  `heal_budget_exhausted` is logged once, and `budget_exhausted` is set in the state.
  There is no heal in the first 300 s after boot, or while `/tmp/qmanager_watchcat.lock`
  is fresh (install, low-power window).
- **The failover is runtime-only.** `127.0.0.1#<port>` is removed from dnsmasq's server
  list with an uncommitted `uci del_list` and a `dnsmasq reload`, so `/etc/config/dhcp`
  never changes and a reboot boots wired. `quecmanager.smartdns.lan_dns` is never
  touched. Failback = `uci revert` + reload. If someone committed the delta meanwhile,
  failback re-wires with `smartdns_wire`. The marker
  `/usrdata/qmanager/net_health/failover.marker` survives a reboot so the first tick can
  reconcile. A failover is refused while dhcp has other pending changes. The operator
  turning smartdns or LAN DNS off, or the page rewiring, ends it (`failover_overridden`).
- **tpws guard:** redirect jump present and listener state *absent* (never "unknown") on
  2 ticks -> `dpi_tpws_rules_remove` at once (outside the budget: removing a blackhole is
  always safe), then `qmanager_dpi restart` (budgeted, <= 1 / 15 min).
- **Force-TCP:** reads `qmanager_force_tcp status` (one line, `enabled= active=`). If they
  differ it runs `qmanager_force_tcp sync` (<= 1 / 5 min). The jump must sit above fw3's
  RELATED,ESTABLISHED accept; that ordering is the CLI's job (see `dpi-settings.md`).
- **Config last-known-good:** `smartdns.custom.conf` is snapshotted once it has been valid
  (QManager's directive allowlist) and smartdns healthy for 60 min. It is restored only
  when the live file fails the allowlist AND smartdns is failing, through the same gate.
- **No AT path.** The daemon never calls `qcmd` or touches the modem.

## Files and state

| path | what |
|---|---|
| `/var/run/qmanager/net_health.json` | one-line state, written every tick (printf + tmp/mv); `mono` is the heartbeat; resumed after a procd respawn, not after a reboot |
| `/usrdata/qmanager/net_health/events.jsonl` | one line per action or state change, trimmed to 500 at 550; also syslog tag `net_health` |
| `/usrdata/qmanager/net_health/smartdns.custom.conf.lkg` / `.bad` | config snapshot / the rejected file kept for reading |
| `services_health.sh` | reports it on the services CGI. `use-services.ts` drops unknown ids, so the UI doesn't show it yet |

Event names: `smartdns_negative started resumed enabled disabled dry_run_changed wan_down wan_up
smartdns_failing smartdns_recovered smartdns_restart failover failback failover_overridden
failover_cleared_by_reboot rewired boot_rewire smartdns_down_unwired lan_dns_failing
lan_dns_recovered dnsmasq_restart tpws_rules_removed dpi_restart force_tcp_resynced
config_lkg_saved config_restored config_bad_no_lkg config_invalid_but_serving heal_held
heal_skipped heal_budget_exhausted`.

## Cost and validation

About 105 ms CPU per tick (cutime+cstime) -> ~0.17 % of one core. Validated on the
Suncomm X75 (runbook change 76): dry run, then live; deleting the Force-TCP jump by hand
was repaired on the next tick. **Untested live:** a real smartdns hang through restart,
failover and failback, and a real tpws blackhole (harness and recording shims only).
