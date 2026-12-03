# DPI Settings (Video Optimizer + Traffic Masquerade)

CGI: `network/video_optimizer.sh` · Hooks: `use-video-optimizer.ts`, `use-cdn-hostlist.ts`, `use-traffic-masquerade.ts` · Types: `video-optimizer.ts` · Reboot: No

- **Unified UI — "Traffic Engine".** Both modes share ONE page at `/local-network/traffic-engine` (a first-class Local Network sidebar entry, icon `MonitorPlay`). Since v2 the page is three cards with no tabs: the **Engine** card (mode switch, live packet chart, Bypass Hotspot) on top, then **Video Optimizer** and **Masquerade** side by side. `?mode=video|masquerade` scrolls to that card and highlights it for 1.6 s. Layout detail: "Frontend layout (v2)" below.
- Routes: canonical `/local-network/traffic-engine`. Old `/local-network/video-optimizer` → `…/traffic-engine`, `/local-network/traffic-masquerade` → `…/traffic-engine?mode=masquerade`, `/local-network/dpi-masking` → `…/traffic-engine` (all redirects).
- **Mutex is the mode switch.** The Engine card's 3-way `SegmentedField` (Off / Video Optimizer / Masquerade, a `Select` below the `sm` card width) expresses one-mode-at-a-time structurally; there is no takeover dialog. Picking a mode issues a single `saveSettings({enabled:true})` (the backend auto-disables the other mode on save, see below) and toasts. The composer holds a `pending` target until the polled status agrees, with an 8 s safety net, and after any save refreshes BOTH hooks (plus TTL and the hostlist). The packets/s figure and 60 s chart are derived client-side from per-poll `packets_processed` deltas; no new backend field.
- **Two engines, chosen per Video Optimizer** (see "Engines" below). `nfqws` (packet queue) and `tpws` (redirect) both come from zapret, installed to `/usr/bin/` on demand by `qmanager_dpi_install` (arch-detect → fetch `openwrt-embedded.tar.gz`). State files: `/tmp/qmanager_dpi_install.{json,pid}`.
- **The zapret release is pinned** (`ZAPRET_TAG` + `ZAPRET_SHA256` at the top of `qmanager_dpi_install`, currently v72.13). It downloads HTTPS-only from the fixed release URL (no GitHub API, no "latest"), and the sha256 must match before `tar` reads the archive; a mismatch or missing `sha256sum` fails closed. nfqws runs as root, so never relax this. To bump: take the `-openwrt-embedded.tar.gz` asset's `digest` from `gh api repos/bol-van/zapret/releases/tags/<tag>`, re-hash a download to confirm, and update both constants together.
- **Single shared nfqws on queue 200** — VO and masquerade are mutually exclusive modes of ONE process: single PID (`/var/run/nfqws.pid`). Backend enforces mutex in `save`/`save_masquerade`; init.d checks masquerade first, then VO.
- **A save proves the daemon came up.** `save`/`save_masquerade` restart the service and then require `dpi_get_status` to read `running` (`dpi_service_restart_checked`, bounded at 5 s); the disable path requires `stopped` (`dpi_service_stop_checked`). A failed proof returns `{"success":false,"error":"engine_start_failed"|"engine_stop_failed","detail":"Daemon <state> after restart"}` instead of `cgi_success`, so the page's existing error path says the engine did not start rather than confirming a mode that is not running. The init script's exit status alone cannot gate this: rc.common's procd wrapper discards `start_service()`'s return value and procd registers the instance asynchronously, so both signals are used (non-zero status = failure outright, otherwise the bounded poll). The UCI flag is written before the restart and is not rolled back: the next GET reports `enabled` with `status:"stopped"`, and the switch reads the status. `save_hostlist`/`restore_hostlist` use the same check when they have to restart a running engine (the list is already written at that point, and the detail says so).
- **procd writes `/var/run/nfqws.pid`** (`procd_set_param pidfile`). Do not `pidof` inside `start_service`: procd spawns the instance only after `start_service` returns, so the old `sleep 1; pidof nfqws > …` always wrote an empty file and `dpi_get_status` read `stopped` (uptime `0s`, `test_masquerade` refused "not running"). procd rewrites the file on every respawn, so its mtime (used by `dpi_get_uptime`) is the current process's start. `dpi_get_status` gates on `qm_read_pid "$NFQWS_PID" nfqws` (B5.11).
- **nft rules are persistent**, shipped as `/etc/nftables.d/12-mangle-qmanager-dpi.nft` (chain `mangle_postrouting_qmanager_dpi`, `oifname "rmnet*"`, `queue num 200 bypass`). fw4 sources the file on every load/reload, so rules survive `fw4 reload` (VPN toggles, port-forward edits, mwan3 ipset refreshes, etc. — all of which used to silently wipe the runtime-injected rules). The `bypass` flag means rules are safe to leave permanent even when nfqws is not running. The init.d script never touches nftables — it only manages the daemon. `dpi_helper.sh` no longer has `dpi_insert_rules` / `dpi_remove_rules`. Uninstall removes the .nft file and drops the live chain.
- Modes: VO = SNI split (`split2`) + QUIC desync, filtered by `--hostlist`. Masquerade = fake TLS ClientHello with spoofed SNI (default `speedtest.net`), all traffic.
- Hostlist: `/etc/qmanager/video_domains.txt` (active) + `video_domains_default.txt` (immutable). Hostlist CGI supports GET `?section=hostlist`, POST `save_hostlist`, POST `restore_hostlist`. `dpi_get_domain_count()` must print exactly ONE integer, because the GET feeds it to `jq --argjson domains_loaded`: `grep -c` prints `0` **and** exits 1 when nothing matches, so a `|| echo 0` suffix printed a second line, `jq` rejected `0\n0`, and the engine's whole GET came back with an empty body - which the page can only render as its load-error card, with the hostname editor (the only way to add a domain back) behind that same read.
- GET handlers gate live stats on UCI `enabled` to avoid cross-mode contamination. Kernel check: `dpi_check_kmod()` reads `/proc/config.gz` for `CONFIG_NETFILTER_NETLINK_QUEUE=y`.
- Boot persistence: enabling either mode → init.d `enable`; disabling → `disable` only if BOTH are off. Uninstall always `disable`s.
- Deps: `libnetfilter-queue`, `libnfnetlink`, `libmnl`, full `curl`, NFQUEUE kernel support.
- **Bypass Hotspot row** (`bypass-hotspot-row.tsx`) is a friendly alias over the **global TTL/HL** state — NOT part of nfqws/the engine. It reuses `useTtlSettings` + `network/ttl.sh` (no new backend). The row is **presentational**: the `useTtlSettings` instance lives in the composer (`traffic-engine.tsx`) and is passed down as the `ttl` prop to the Engine card, which renders the row once. Owned in the composer so a refresh after a mode save reaches it, and `ttl.isLoading` is folded into the page's skeleton gate so its first load is covered too. Ownership is **value-based** because the canonical file `/etc/firewall.user.ttl` is written by both `ttl.sh` AND `qmanager_profile_apply` (a SIM profile's TTL shows up in the same global read, with no provenance marker): `0/0` → OFF + interactive (toggle on ⇒ `saveTtlHl(64,64)`); `64/64` → ON + interactive (toggle off ⇒ `saveTtlHl(0,0)`); any other active value → ON + **disabled** (external owner — TTL page or SIM profile — manage it there). i18n keys: `traffic_engine.bypass_*`.

## Engines

The Video Optimizer runs on one of two engines; Masquerade runs only on `nfqws`.

| | `nfqws` ("Packet queue") | `tpws` ("Local redirect") |
|---|---|---|
| Kernel need | NFQUEUE (`CONFIG_NETFILTER_NETLINK_QUEUE`) | none — only `iptables -t nat … -j REDIRECT` |
| Packet path | static nft chain `mangle_postrouting_qmanager_dpi`, `queue num 200 bypass` | our own NAT chain `QMANAGER_DPI_TPWS`, jump from `PREROUTING`, port 12443 |
| Hostlist | `--hostlist` | `--hostlist` (same file, same "Acts on" meaning) |
| Masquerade | yes (fake SNI) | no (no fake-packet injection) |
| Counter | nft chain counters | our NAT rule counters |
| Liveness proof | pidfile `/var/run/nfqws.pid` via `qm_read_pid` | a LISTEN socket on 12443 (`/proc/net/tcp`) |

- **Default is probed, not assumed.** `dpi_default_engine` (`dpi_helper.sh`) returns `tpws` when `dpi_check_kmod` fails and `nfqws` otherwise; `ensure_dpi_config` backfills UCI `quecmanager.video_optimizer.engine` from it, and the init script resolves the same way (`dpi_vo_engine`) when the key is absent. Installing the code changes no traffic behaviour: `enabled` stays `0` until the mode switch is used, which is when rules first appear.
- **The UI offers an engine only when it can run**: `nfqws` needs `kernel_module_loaded` AND `nfqws_installed`, `tpws` needs `tpws_installed`. The GET reports `engine`, `nfqws_installed`, `tpws_installed`, and `binary_installed` is the SELECTED engine's binary (it gates onboarding). A save is refused server-side too: `invalid_engine`, `engine_not_installed`, `engine_unavailable` (saved to UCI only after those pass).
- **Masquerade is not gated by the saved engine** — `save_masquerade` proves `nfqws` came up whatever `video_optimizer.engine` says, and the mode switch disables the Masquerade segment while the packet queue is missing.
- **Desync Strength is packet-queue only.** `--dpi-desync-repeats` has no `tpws` equivalent, so with the redirect engine the stepper is disabled and the hint says so; `tpws` runs a fixed `--split-pos=1 --disorder`.
- **While the redirect engine runs, LAN HTTPS passes through it.** The rule redirects every LAN TCP/443 connection to it (not only hostlisted ones) because the hostname is only visible after the ClientHello; `--hostlist` decides where desync is APPLIED, and everything else is relayed untouched. That is what makes the rules-without-listener case an all-HTTPS failure rather than a partial one, and why the invariants below are mandatory.
- **UDP/QUIC is NOT touched by the redirect engine.** `tpws` desyncs TCP only and is a plain relay for every other connection redirected to it, so QUIC keeps working. Nothing blocks or drops QUIC; dropping it to force TCP would be the operator's call, not a default. The engine hint in the UI says this.

### Redirect engine safety invariants (do not "simplify" these)

A `REDIRECT` rule whose listener is gone refuses **all** matching HTTPS, so rules and listener are a single unit:

1. **Rules are added only after the listener is proven.** `/usr/bin/qmanager_dpi_tpws` starts `tpws`, waits up to 10 s for a LISTEN socket on 12443, and only then calls `dpi_tpws_rules_add`. Not proven → it exits non-zero and adds nothing.
2. **Rules are removed before the engine stops.** `dpi_tpws_rules_remove` deletes the `PREROUTING` jump FIRST, then `-F` and `-X` the chain. `/etc/init.d/qmanager_dpi` `stop_service` calls it, and rc.common runs `stop_service` BEFORE procd kills the instance.
3. **A crash cannot leave the rules behind.** The supervisor's `EXIT` trap (TERM/INT/HUP exit into it) removes the rules, then kills `tpws`. It also notices a dead child within 2 s and exits through the same trap. This is a **shell supervisor, not a procd watchdog** — procd alone cannot hold the invariant, because it respawns a crashed instance only after a delay, and the rule would stay during it.
4. **Nothing but our own chain is touched.** No rule is appended to a built-in chain: the chain is `QMANAGER_DPI_TPWS` and the only jump is `iptables -t nat -I PREROUTING 1 -j QMANAGER_DPI_TPWS`. Removal is one `-D` plus that chain's `-F`/`-X`.
5. **A bad scope fails harmless.** The redirect rule matches `-i <LAN device>` (`uci get network.lan.device`, else `ifname`, else `br-lan`) and `-p tcp --dport 443`. A wrong LAN name matches nothing (feature does nothing, traffic fine) and WAN-inbound port forwards on 443 are never captured. **There is deliberately no `nat OUTPUT` rule**: redirecting the router's own traffic would loop `tpws`'s own outbound connections back into itself.
6. **Runtime rules are re-asserted.** They are iptables state, not a shipped `.nft` file, so a firewall reload can drop them; the supervisor re-checks every ~30 s and re-adds them (the chain is ours alone). Losing them is safe — traffic goes direct, just unoptimised.

Reversal, by hand (`sh`):

```sh
/etc/init.d/qmanager_dpi stop          # removes the rules, then kills the engine
/etc/init.d/qmanager_dpi disable
iptables -t nat -D PREROUTING -j QMANAGER_DPI_TPWS
iptables -t nat -F QMANAGER_DPI_TPWS; iptables -t nat -X QMANAGER_DPI_TPWS
rm -f /usr/bin/tpws /var/run/tpws.pid
```

`uninstall.sh` and the CGI's `uninstall` action do the same (rules first, then both binaries); `install.sh` drops a stale chain after stopping services, since a supervisor killed with `SIGKILL` cannot run its trap.

**Not verified on hardware.** This work had no router access, so the rules were exercised only against a simulated `iptables` and a `/proc/net/tcp` fixture: never-listens adds nothing, listener-then-crash removes the rules, TERM tears down in ~0.2 s with exit 0, and an external flush is re-added within a window. What that leaves unproven, with the commands that prove it:

| Unproven | Command |
|---|---|
| `tpws` accepts the argument set of the pinned release | `tpws --help`, then `/usr/bin/qmanager_dpi_tpws` and read `/tmp/qmanager.log` |
| the listener really comes up on 12443 | `awk '$4=="0A"' /proc/net/tcp` (port `309B` = 12443) |
| LAN HTTPS is really redirected and relayed | from a LAN client: `curl -sS -o /dev/null -w '%{http_code}\n' https://<hostlisted domain>/` (expect 200/3xx, not a connection refusal), and `iptables -t nat -L QMANAGER_DPI_TPWS -vnx` shows a rising counter |
| the original destination survives the REDIRECT (tpws relays to the real host) | `logread`/`/tmp/qmanager.log` shows the connection completing, and the packet counter rises on both the redirect rule and `oifname rmnet*` |
| disabling leaves no rules behind | `iptables -t nat -S \| grep QMANAGER_DPI_TPWS` prints nothing, `pgrep tpws` prints nothing |
| survival across `fw4 reload` | `fw4 reload`, wait ~30 s, re-run the `-S \| grep` above; the supervisor's log says it re-added them |

## Frontend layout (v2)

Frontend only; no CGI contract changed. Class constants live in `components/local-network/traffic-engine/shapes.ts` and the loading skeletons read the same constants, so a skeleton cannot drift from the loaded card. Files: `traffic-engine.tsx` (composer), `engine-card.tsx`, `mode-card.tsx` (`VideoOptimizerCard`, `MasqueradeCard`, shared foot and check result), `hostnames-view.tsx`, `card-view.tsx` (in-card view header/body crossfade + Back), `packet-chart.tsx`, `handshake-strip.tsx`, `metric-row.tsx` (`MetricRow`, `DrillRow`), `check-row.tsx`, `bypass-hotspot-row.tsx`, `video-services.ts`, `engine-onboarding.tsx` + `result-alert.tsx` (not-installed state).

- **Engine card is the anchor.** Live view: the mode switch, Uptime / Packets handled / Package rows, Bypass Hotspot, and a 60 s packets/s area chart in uplink ink (null samples are gaps, y floor 500, live pulse on the last point). CardAction holds a chip only while it means something: `info` + spinner while starting, stopping, switching or applying, `success` while a mode runs, **nothing when idle**. The Package row drills into an in-card **Package** view (packet-queue support, engine, source, Remove behind a confirm; Remove is disabled while a mode runs). Missing packet-queue support disables the switch with a one-line reason and shows a page banner.
- **Mode cards** share one shell: a handshake strip ("What the carrier sees", fragments or decoys drawn in send order, a `Preview` tag while the draft differs from the saved value), Carrier reads / Acts on rows, the one setting (Desync Strength stepper, or disguise domain), the Verify Service / Test Injection check row (blocked with a reason while the mode is off), and a `CardFoot`. A running mode shows a `success` "Running" chip.
- **CardFoot Discard / Apply is back** (supersedes `720485b9`, which committed on blur). Strength and disguise domain are drafts; Apply commits them (restarting the engine briefly when that mode runs, otherwise the value rides along with the next enable, and Apply is blocked with a tooltip while the other mode owns the engine). Apply toasts, Discard does not. The mode switch and Bypass Hotspot still apply instantly and toast.
- **Feet never show the dirty state** (Card-Foot Apply Rule, `6b27ed2c`). A clean foot is empty; a dirty mode foot names only the consequence of applying (engine restarts briefly, takes effect on enable, or on switching); the Hostnames foot has no status at all. The slot and its `min-h-16` row stay so nothing jumps, and Apply/Save stays disabled while clean.
- **Hostnames view** opens in-card from the Video Optimizer "Acts on" row: add field on top, one column grouped by service under quiet labels with a muted `tabular-nums` count, **Custom** (domains the map does not know) first, 40 px rows in mono with an always-visible remove button, the list scrolling inside the card so the two mode cards stay equal height. Import / Export live in a `⋯` menu in CardAction next to Back; Restore defaults and Save sit in its own foot. While Masquerade owns the engine an `info` "Not in use" chip shows. Grouping comes from the static map in `video-services.ts`, built from the section comments in `scripts/etc/qmanager/video_domains_default.txt`; **edit both together** (each file says so).
- **No trailing ellipsis** on any label on this surface (busy states, Remove, Restore defaults, install steps; `engine-onboarding.tsx` strips one from backend step messages). This departs from PRODUCT.md Principle 7 (a trailing "…" means a dialog follows) for this page only.
- **Install** fires a success or error toast (id `traffic-engine-install`) when the polled install finishes.


### Hook result contract

`use-video-optimizer.ts`, `use-traffic-masquerade.ts` and `use-cdn-hostlist.ts` mutations (save, uninstall, hostlist save, restore defaults) return `MutationResult` (`types/mutation-result.ts`, `{ success, error }`). Handlers fire one `toast.success` or `toast.error` at the terminal moment and take the failure reason from the returned `error`, never from hook `error` state read after an `await` (Toast-Confirms Rule, [`docs/reference/toast-confirmation.md`](../reference/toast-confirmation.md)). Install and verify keep their polled `installResult` / `verifyResult` state.

## Force TCP for video (QUIC reject)

A switch on the Engine card, independent of the mode control (works with the engine
off). `quecmanager.video_optimizer.force_tcp=1` (unset = off) rejects forwarded LAN
UDP/443 with ICMP port-unreachable so browsers and video apps fall back to HTTP/2
over TCP immediately (a DROP would make them wait out their own QUIC timeout).

Invariants:
- IPv4 filter table only: chain `QMANAGER_FORCE_TCP` (one REJECT; its counters are
  the "refused" figure) and exactly one `FORWARD` jump, inserted at position 1 and
  required to stay **above fw3's RELATED,ESTABLISHED accept** so established QUIC
  flows are cut too. Other includes may insert above it after a reload (measured:
  an `ipsec0` accept); `force_tcp_active` checks the order and `sync` repairs it.
- Persistence is the fw3 script include `firewall.qm_force_tcp`
  (`/usr/lib/qmanager/force_tcp.fwinclude`, `reload=1`), which runs
  `qmanager_force_tcp sync` on every firewall start/reload (and so at boot). It
  exists only while the switch is on; the CLI adds/deletes it through uci and never
  reloads the firewall itself.
- `qmanager_force_tcp status|sync|on|off` (lib `force_tcp.sh`). `status` prints one
  line `enabled=0|1 active=0|1 packets=N bytes=N` and `sync` is idempotent: that is
  the contract the `net-health` watchdog relies on to repair drift.
- No IPv6 twin: the unit this was built for has no IPv6 default route.
- CGI: `video_optimizer.sh` GET carries `force_tcp {available, enabled, active,
  rejected_packets, rejected_bytes}`; POST `{action:"force_tcp", enabled}`.
- Uninstall removes the jump, the chain and the include.
