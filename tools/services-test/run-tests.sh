#!/bin/sh
# run-tests.sh - dev-only harness for the W4a backend (dashboard v4):
#   usr/lib/qmanager/services_health.sh   + system/services.sh
#   usr/lib/qmanager/restarts_summary.sh  + system/restarts.sh
#   usr/lib/qmanager/storage_lib.sh       + system/storage.sh
#   qmanager_update preflight guard, install.sh check_install_space
#
# Runs on a dev machine or the device's BusyBox (needs jq). Never touches the
# real /proc, /etc, /usrdata or UCI: every path is a QM_* override, and `ubus`,
# `uci`, `df` are shims on PATH. CGIs run with their `. /usr/lib/qmanager/...`
# lines rewritten to a scratch lib dir that holds a stub cgi_base.sh.
#
#   usage: sh tools/services-test/run-tests.sh      (from anywhere)
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
S="$repo/scripts"
T="${TMPDIR:-/tmp}/svc_test.$$"
case "$T" in ''|/) echo "bad scratch dir" >&2; exit 2 ;; esac
rm -rf "$T"
mkdir -p "$T/bin" "$T/lib" "$T/fx"
trap 'rm -rf "$T"' EXIT

pass=0
fail=0
ok()   { pass=$((pass + 1)); }
bad()  { fail=$((fail + 1)); printf 'FAIL: %s\n  got:  %s\n  want: %s\n' "$1" "$2" "$3"; }
eq()   { if [ "$2" = "$3" ]; then ok; else bad "$1" "$2" "$3"; fi; }
jqv()  { printf '%s' "$1" | jq -r "$2" 2>/dev/null; }
valid(){ if printf '%s' "$2" | jq -e . >/dev/null 2>&1; then ok; else bad "$1 (valid JSON)" "$2" "JSON"; fi; }

# ---- shims -------------------------------------------------------------------
# ubus call service list '{"name":"X"}' -> $FX/ubus_X.json (or {} when absent)
cat > "$T/bin/ubus" <<'SHIM'
#!/bin/sh
n=$(printf '%s' "$4" | sed 's/.*"name":"\([^"]*\)".*/\1/')
f="$FX/ubus_$n.json"
if [ -f "$f" ]; then cat "$f"; else echo '{}'; fi
SHIM
# uci -q get a.b.c -> line "a.b.c=value" in $FX/uci.txt
cat > "$T/bin/uci" <<'SHIM'
#!/bin/sh
[ "$1" = "-q" ] && shift
[ "$1" = "get" ] || exit 1
v=$(sed -n "s/^$2=//p" "$FX/uci.txt" 2>/dev/null | head -n 1)
[ -n "$v" ] || exit 1
printf '%s\n' "$v"
SHIM
# df -P -k PATH -> $FX/df/<basename PATH> (exit 1 when absent)
cat > "$T/bin/df" <<'SHIM'
#!/bin/sh
for a in "$@"; do p="$a"; done
f="$FX/df/$(basename "$p")"
[ -f "$f" ] || exit 1
cat "$f"
SHIM
chmod +x "$T/bin/ubus" "$T/bin/uci" "$T/bin/df"
FX="$T/fx"; export FX
PATH="$T/bin:$PATH"; export PATH

# ---- stub lib dir for the CGIs ----------------------------------------------
cat > "$T/lib/cgi_base.sh" <<'SHIM'
qlog_init() { :; }
qlog_warn() { :; }
cgi_headers() { printf 'Content-Type: application/json\n\n'; }
cgi_handle_options() { :; }
cgi_method_not_allowed() { printf '{"success":false,"error":"method_not_allowed"}\n'; exit 0; }
SHIM
cp "$S/usr/lib/qmanager/services_health.sh" "$S/usr/lib/qmanager/restarts_summary.sh" "$S/usr/lib/qmanager/storage_lib.sh" "$T/lib/"
runcgi() {  # runcgi <cgi file> -> body (headers stripped)
    sed "s#/usr/lib/qmanager#$T/lib#g" "$1" > "$T/cgi.sh"
    REQUEST_METHOD="${REQUEST_METHOD:-GET}" sh "$T/cgi.sh" 2>&1 | sed '1,/^$/d'
}

# ============================================================================
# 1. services_health
# ============================================================================
P="$T/proc"
mkdir -p "$T/fx/df"
# Tables in the kernel's format. Hex ports: 18080=46A0 12443=309B 5353=14E9 22=0016
#   tcp 0: 127.0.0.1:18080 LISTEN                 nanoproxy
#   tcp 1: 192.168.88.1:12443 LISTEN (8A)         tpws bound to the LAN address
#   tcp 2: 10.0.0.2:54321 -> 167.86.104.232:22 ESTABLISHED
TCP_HEAD='  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'
{
    echo "$TCP_HEAD"
    echo '   0: 0100007F:46A0 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 11111 1 00000000 100 0 0 10 0'
    echo '   1: 0158A8C0:309B 00000000:0000 8A 00000000:00000000 00:00000000 00000000     0        0 22222 1 00000000 100 0 0 10 0'
    echo '   2: 0200000A:D431 E86856A7:0016 01 00000000:00000000 00:00000000 00000000     0        0 33333 1 00000000 100 0 0 10 0'
} > "$T/fx/tcp_full"
echo "$TCP_HEAD" > "$T/fx/tcp6_empty"
{
    echo '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops'
    echo '   5: 0100007F:14E9 00000000:0000 07 00000000:00000000 00:00000000 00000000     0        0 44444 2 00000000 0'
} > "$T/fx/udp_full"
printf 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\nrmnet_mhi0.1\t00000000\t0100A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0\nbr-lan\t0058A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n' > "$T/fx/route_ok"
printf 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\nbr-lan\t0058A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n' > "$T/fx/route_none"
# Pretty `ubus call service list` dumps (tab-indented, escaped slashes)
cat > "$T/fx/ubus_nanoproxy.json.keep" <<'FIXTURE'
{
	"nanoproxy": {
		"instances": {
			"instance1": {
				"running": true,
				"pid": 1234,
				"command": [
					"\/usr\/sbin\/nanoproxy-run"
				]
			}
		}
	}
}
FIXTURE
cat > "$T/fx/ubus_prx-tunnel.json.keep" <<'FIXTURE'
{
	"prx-tunnel": {
		"instances": {
			"instance1": {
				"running": true,
				"pid": 2345,
				"command": [
					"\/usr\/bin\/dbclient",
					"-N",
					"-K",
					"30",
					"-I",
					"0",
					"-o",
					"ExitOnForwardFailure=yes",
					"-i",
					"\/etc\/prx-tunnel\/id_rsa",
					"-R",
					"127.0.0.1:18080:127.0.0.1:18080",
					"root@167.86.104.232"
				],
				"env": {
					"HOME": "\/root"
				}
			}
		}
	}
}
FIXTURE
printf 'quecmanager.smartdns.enabled=1\nquecmanager.video_optimizer.enabled=1\nquecmanager.video_optimizer.engine=tpws\n' > "$T/fx/uci_on"

reset_world() {
    rm -rf "$P" "$T/initd" "$T/tpws"
    mkdir -p "$P/net" "$P/100" "$T/initd"
    cp "$T/fx/tcp_full" "$P/net/tcp"; cp "$T/fx/tcp6_empty" "$P/net/tcp6"
    cp "$T/fx/udp_full" "$P/net/udp"; cp "$T/fx/tcp6_empty" "$P/net/udp6"
    cp "$T/fx/route_ok" "$P/net/route"
    printf 'quectel-CM\0-4\0' > "$P/100/cmdline"
    touch "$T/initd/nanoproxy" "$T/initd/prx-tunnel" "$T/initd/smartdns-qm"
    : > "$T/tpws"; chmod +x "$T/tpws"
    cp "$T/fx/uci_on" "$T/fx/uci.txt"
    cp "$T/fx/ubus_nanoproxy.json.keep" "$T/fx/ubus_nanoproxy.json"
    cp "$T/fx/ubus_prx-tunnel.json.keep" "$T/fx/ubus_prx-tunnel.json"
}
svc() {  # run svh_json in a clean subshell with the overrides
    (
        QM_PROC="$P" QM_INITD="$T/initd" QM_TPWS_BIN="$T/tpws"
        export QM_PROC QM_INITD QM_TPWS_BIN
        unset _SERVICES_HEALTH_LOADED
        . "$T/lib/services_health.sh"
        svh_json
    )
}
state() { jqv "$1" ".services[] | select(.id==\"$2\") | .state"; }
detail() { jqv "$1" ".services[] | select(.id==\"$2\") | .detail"; }
# edit a procfs table in place: drop rows matching a pattern
drop_rows() { grep -v "$2" "$P/net/$1" > "$T/x"; cp "$T/x" "$P/net/$1"; }
sub_rows() { sed "$2" "$P/net/$1" > "$T/x"; cp "$T/x" "$P/net/$1"; }

if (. "$T/lib/services_health.sh"; [ "$(svh_hex_port 18080)" = 46A0 ] && [ "$(svh_hex_port 12443)" = 309B ] \
    && [ "$(svh_hex_port 5353)" = 14E9 ] && [ "$(svh_hex_port 22)" = 0016 ]); then ok; else bad "port hex values" "mismatch" "46A0 309B 14E9 0016"; fi

reset_world
J=$(svc); valid "svc healthy" "$J"
eq "healthy: success" "$(jqv "$J" .success)" true
eq "healthy: 5 services" "$(jqv "$J" '.services|length')" 5
eq "healthy: order" "$(jqv "$J" '[.services[].id]|join(",")')" "nanoproxy,prx_tunnel,smartdns,video_optimizer,data_call"
for id in nanoproxy prx_tunnel smartdns video_optimizer data_call; do eq "healthy: $id ok" "$(state "$J" $id)" ok; done
eq "healthy: tunnel detail = host" "$(detail "$J" prx_tunnel)" 167.86.104.232
eq "healthy: data call detail = iface" "$(detail "$J" data_call)" rmnet_mhi0.1
eq "healthy: nanoproxy detail = port" "$(detail "$J" nanoproxy)" 18080

# nanoproxy
reset_world; drop_rows tcp ':46A0'
J=$(svc); eq "nanoproxy running, no listener -> down" "$(state "$J" nanoproxy)" down
reset_world; echo '{"nanoproxy":{"instances":{"instance1":{"running":false}}}}' > "$T/fx/ubus_nanoproxy.json"
J=$(svc); eq "nanoproxy listener, not running -> down" "$(state "$J" nanoproxy)" down
reset_world; sub_rows tcp 's/0100007F:46A0/0158A8C0:46A0/'
J=$(svc); eq "nanoproxy listening on a LAN address -> down" "$(state "$J" nanoproxy)" down
reset_world; drop_rows tcp ':46A0'
{ cat "$T/fx/tcp6_empty"; echo '   0: 00000000000000000000000001000000:46A0 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 5 1 00000000 100 0 0 10 0'; } > "$P/net/tcp6"
J=$(svc); eq "nanoproxy on ::1 (tcp6) -> ok" "$(state "$J" nanoproxy)" ok
reset_world; sub_rows tcp 's/^\(   0: 0100007F:46A0 00000000:0000 \)0A/\101/'
J=$(svc); eq "nanoproxy socket not LISTEN -> down" "$(state "$J" nanoproxy)" down

# prx-tunnel
reset_world; drop_rows tcp ':0016'
J=$(svc); eq "tunnel without a connection -> down" "$(state "$J" prx_tunnel)" down
reset_world; sub_rows tcp 's/E86856A7:0016/01020304:0016/'
J=$(svc); eq "tunnel connected to another host -> down" "$(state "$J" prx_tunnel)" down
reset_world; sub_rows tcp 's/E86856A7:0016 01/E86856A7:0016 06/'
J=$(svc); eq "tunnel TIME_WAIT is not established -> down" "$(state "$J" prx_tunnel)" down
reset_world
echo '{"prx-tunnel":{"instances":{"instance1":{"running":false,"command":["dbclient","root@167.86.104.232"]}}}}' > "$T/fx/ubus_prx-tunnel.json"
J=$(svc); eq "tunnel not running, connection present -> down" "$(state "$J" prx_tunnel)" down
eq "tunnel not running keeps the host" "$(detail "$J" prx_tunnel)" 167.86.104.232
reset_world; drop_rows tcp ':0016'
{ cat "$T/fx/tcp6_empty"; echo '   0: 0000000000000000FFFF00000200000A:D431 0000000000000000FFFF0000E86856A7:0016 01 00000000:00000000 00:00000000 00000000     0        0 6 1 00000000 100 0 0 10 0'; } > "$P/net/tcp6"
J=$(svc); eq "tunnel via v4-mapped tcp6 -> ok" "$(state "$J" prx_tunnel)" ok
reset_world
echo '{"prx-tunnel":{"instances":{"instance1":{"running":true,"command":["/usr/bin/dbclient","-N","-p","2222","root@prx.example.net"]}}}}' > "$T/fx/ubus_prx-tunnel.json"
sub_rows tcp 's/E86856A7:0016/01020304:08AE/'
J=$(svc); eq "tunnel hostname + custom -p port (compact JSON) -> ok" "$(state "$J" prx_tunnel)" ok
eq "tunnel detail is the hostname" "$(detail "$J" prx_tunnel)" prx.example.net

# smartdns
reset_world; echo 'quecmanager.smartdns.enabled=0' > "$T/fx/uci.txt"
J=$(svc); eq "smartdns disabled -> off" "$(state "$J" smartdns)" off
reset_world; : > "$T/fx/uci.txt"
J=$(svc); eq "smartdns no UCI key -> off" "$(state "$J" smartdns)" off
reset_world; drop_rows udp ':14E9'
J=$(svc); eq "smartdns enabled, no udp listener -> down" "$(state "$J" smartdns)" down
reset_world; sub_rows udp 's/ 07 / 01 /'
J=$(svc); eq "smartdns udp state not 07 -> down" "$(state "$J" smartdns)" down

# video optimizer
reset_world; echo 'quecmanager.video_optimizer.enabled=0' > "$T/fx/uci.txt"
J=$(svc); eq "VO disabled -> off" "$(state "$J" video_optimizer)" off
reset_world; printf 'quecmanager.video_optimizer.enabled=1\nquecmanager.video_optimizer.engine=nfqws\n' > "$T/fx/uci.txt"
J=$(svc); eq "VO on the nfqws engine -> off" "$(state "$J" video_optimizer)" off
reset_world; printf 'quecmanager.video_optimizer.enabled=1\nquecmanager.traffic_masquerade.enabled=1\n' > "$T/fx/uci.txt"
J=$(svc); eq "VO with Masquerade on -> off" "$(state "$J" video_optimizer)" off
reset_world; drop_rows tcp ':309B'
J=$(svc); eq "VO enabled, no listener -> down" "$(state "$J" video_optimizer)" down
reset_world; echo 'quecmanager.video_optimizer.enabled=1' > "$T/fx/uci.txt"
J=$(svc); eq "VO enabled, engine unset -> ok via listener" "$(state "$J" video_optimizer)" ok

# net-health watchdog (listed only when its init script exists)
nh() {  # nh <state json or ''> -> svh_json with net-health installed, uptime 5000
    touch "$T/initd/net-health"; echo "5000.11 900.00" > "$P/uptime"
    if [ -n "$1" ]; then printf '%s\n' "$1" > "$T/nh.json"; else rm -f "$T/nh.json"; fi
    ( QM_NET_HEALTH_JSON="$T/nh.json"; export QM_NET_HEALTH_JSON; svc )
}
reset_world; J=$(svc)
eq "no net-health init -> not listed" "$(state "$J" net_health)" ""
reset_world; J=$(nh '{"ts":1,"mono":4950,"enabled":1,"dry_run":0,"failover":0}')
eq "net-health fresh -> ok" "$(state "$J" net_health)" ok
eq "net-health fresh detail empty" "$(detail "$J" net_health)" ""
reset_world; J=$(nh '{"ts":1,"mono":4950,"enabled":1,"dry_run":0,"phase":"failover","failover":1}')
eq "net-health failover -> ok + detail" "$(state "$J" net_health)/$(detail "$J" net_health)" ok/failover
reset_world; J=$(nh '{"ts":1,"mono":4950,"enabled":1,"dry_run":1,"failover":0}')
eq "net-health dry run detail" "$(detail "$J" net_health)" dry_run
reset_world; J=$(nh '{"ts":1,"mono":4700,"enabled":1,"dry_run":0,"failover":0}')
eq "net-health stale (300 s) -> down" "$(state "$J" net_health)" down
reset_world; J=$(nh '')
eq "net-health no state file -> down" "$(state "$J" net_health)" down
reset_world; echo 'quecmanager.net_health.enabled=0' >> "$T/fx/uci.txt"; J=$(nh '')
eq "net-health disabled -> off" "$(state "$J" net_health)" off
valid "svc with net-health" "$J"

# data call
reset_world; printf 'sh\0-c\0grep quectel-CM\0' > "$P/100/cmdline"
J=$(svc); eq "only a mention of quectel-CM -> down" "$(state "$J" data_call)" down
eq "no quectel-CM detail" "$(detail "$J" data_call)" no_cm
reset_world; printf '/usr/bin/quectel-CM\0-4\0' > "$P/100/cmdline"
J=$(svc); eq "quectel-CM by full path -> ok" "$(state "$J" data_call)" ok
reset_world; cp "$T/fx/route_none" "$P/net/route"
J=$(svc); eq "CM but no default route -> down" "$(state "$J" data_call)" down
eq "no route detail" "$(detail "$J" data_call)" no_route
reset_world; sed 's/0003/0002/' "$T/fx/route_ok" > "$P/net/route"
J=$(svc); eq "default route not UP -> down" "$(state "$J" data_call)" down

# absent services are not listed; data_call always is
reset_world; rm -rf "$T/initd" "$T/tpws"; mkdir "$T/initd"
J=$(svc); valid "svc minimal" "$J"
eq "minimal box lists only data_call" "$(jqv "$J" '[.services[].id]|join(",")')" data_call
# unreadable procfs tables -> unknown, not down
reset_world; rm -f "$P/net/tcp" "$P/net/tcp6" "$P/net/udp" "$P/net/udp6"
J=$(svc)
eq "no tcp table: nanoproxy unknown" "$(state "$J" nanoproxy)" unknown
eq "no tcp table: tunnel unknown" "$(state "$J" prx_tunnel)" unknown
eq "no tcp table: VO unknown" "$(state "$J" video_optimizer)" unknown
eq "no udp table: smartdns unknown" "$(state "$J" smartdns)" unknown
# ubus answers {} -> nothing running
reset_world; rm -f "$T/fx/ubus_nanoproxy.json" "$T/fx/ubus_prx-tunnel.json"
J=$(svc); valid "svc without ubus answers" "$J"
eq "ubus {} -> nanoproxy down" "$(state "$J" nanoproxy)" down

# CGI end to end
reset_world
export QM_PROC="$P" QM_INITD="$T/initd" QM_TPWS_BIN="$T/tpws"
J=$(runcgi "$S/www/cgi-bin/quecmanager/system/services.sh"); valid "services.sh" "$J"
eq "services.sh CGI: 5 ok" "$(jqv "$J" '[.services[]|select(.state=="ok")]|length')" 5
J=$(REQUEST_METHOD=POST runcgi "$S/www/cgi-bin/quecmanager/system/services.sh")
eq "services.sh rejects POST" "$(jqv "$J" .error)" method_not_allowed
unset QM_PROC QM_INITD QM_TPWS_BIN

# ============================================================================
# 2. restarts_summary
# ============================================================================
NOW=1795761660
D=86400
rowj() { printf '{"boot_ts":%s,"last_alive_ts":%s,"down_sec":%s,"cause":"%s"}\n' "$1" "$2" "$3" "$4"; }
mkdir -p "$T/pr" "$T/pr2"
echo "90000.55 80000.10" > "$T/pr/uptime"
echo "120.00 100.00" > "$T/pr2/uptime"
rs() {  # rs <log> <now> <proc dir> [clock mark]
    (
        QM_BOOT_LOG="$1" QM_NOW="$2" QM_PROC="$3" QM_CLOCK_MARK="${4:-$T/nomark}" QM_CLOCK_NTP_STATE="$T/nontp"
        export QM_BOOT_LOG QM_NOW QM_PROC QM_CLOCK_MARK QM_CLOCK_NTP_STATE
        unset _RESTARTS_SUMMARY_LOADED
        . "$T/lib/restarts_summary.sh"
        rs_json
    )
}
{
    rowj $((NOW - 20 * D)) $((NOW - 20 * D - 90)) 90 restart
    rowj $((NOW - 6 * D)) $((NOW - 6 * D - 600)) 600 power_loss
    rowj $((NOW - 5 * D)) $((NOW - 5 * D - 60)) 60 restart
    rowj $((NOW - 4 * D)) null null unknown
    echo 'not json at all'
    printf '{"boot_ts":%s,"last_alive_ts":null,"down_sec":null,"cause":"weird"}\n' $((NOW - 3 * D))
    rowj $((NOW - 2 * D)) $((NOW - 2 * D - 30)) 30 planned
    rowj $((NOW - 1 * D)) $((NOW - 1 * D - 70)) 70 restart
    printf '{"boot_ts":%s,"last_alive_ts":%s,"down_sec":50,"cause":"plan' $((NOW - 100)) $((NOW - 150))
} > "$T/fx/boot_mixed"
J=$(rs "$T/fx/boot_mixed" $NOW "$T/pr"); valid "restarts mixed" "$J"
eq "restarts: success" "$(jqv "$J" .success)" true
eq "restarts: clock_ok (uptime > 1800)" "$(jqv "$J" .clock_ok)" true
eq "restarts: uptime_s" "$(jqv "$J" .uptime_s)" 90000
eq "restarts: power_loss 7d" "$(jqv "$J" .counts_7d.power_loss)" 1
eq "restarts: restart 7d (20 d old row excluded)" "$(jqv "$J" .counts_7d.restart)" 2
eq "restarts: planned 7d" "$(jqv "$J" .counts_7d.planned)" 1
eq "restarts: unknown 7d (explicit + unrecognised cause)" "$(jqv "$J" .counts_7d.unknown)" 2
eq "restarts: last is the final complete row (torn tail skipped)" "$(jqv "$J" .last.boot_ts)" $((NOW - 1 * D))
eq "restarts: last.cause" "$(jqv "$J" .last.cause)" restart
eq "restarts: last.down_sec" "$(jqv "$J" .last.down_sec)" 70
rowj $((NOW - 50)) null null unknown > "$T/fx/boot_null"
J=$(rs "$T/fx/boot_null" $NOW "$T/pr")
eq "restarts: null down_sec stays null" "$(jqv "$J" '.last.down_sec')" null
eq "restarts: null last_alive_ts stays null" "$(jqv "$J" '.last.last_alive_ts')" null
J=$(rs "$T/fx/none" $NOW "$T/pr"); valid "restarts missing file" "$J"
eq "restarts: missing file -> last null" "$(jqv "$J" '.last')" null
eq "restarts: missing file -> zero counts" "$(jqv "$J" '[.counts_7d[]]|add')" 0
: > "$T/fx/boot_empty"
J=$(rs "$T/fx/boot_empty" $NOW "$T/pr"); eq "restarts: empty file -> last null" "$(jqv "$J" '.last')" null
{ i=0; while [ $i -lt 60 ]; do rowj $((100 + i)) null null restart; i=$((i + 1)); done; } > "$T/fx/boot_many"
J=$(rs "$T/fx/boot_many" 1000 "$T/pr2"); valid "restarts unsynced" "$J"
eq "restarts: unsynced -> clock_ok false" "$(jqv "$J" .clock_ok)" false
eq "restarts: unsynced counts the last 50 rows" "$(jqv "$J" .counts_7d.restart)" 50
eq "restarts: unsynced last row" "$(jqv "$J" .last.boot_ts)" 159
J=$(rs "$T/fx/boot_mixed" $NOW "$T/pr2")
eq "restarts: young uptime, no marker -> clock_ok false" "$(jqv "$J" .clock_ok)" false
: > "$T/mark"
J=$(rs "$T/fx/boot_mixed" $NOW "$T/pr2" "$T/mark")
eq "restarts: sync marker -> clock_ok true" "$(jqv "$J" .clock_ok)" true
J=$(rs "$T/fx/boot_mixed" 5000 "$T/pr"); eq "restarts: 1970 date -> clock_ok false" "$(jqv "$J" .clock_ok)" false
export QM_BOOT_LOG="$T/fx/boot_mixed" QM_NOW=$NOW QM_PROC="$T/pr" QM_CLOCK_MARK="$T/nomark" QM_CLOCK_NTP_STATE="$T/nontp"
J=$(runcgi "$S/www/cgi-bin/quecmanager/system/restarts.sh"); valid "restarts.sh" "$J"
eq "restarts.sh CGI: counts" "$(jqv "$J" '.counts_7d.restart')" 2
J=$(REQUEST_METHOD=POST runcgi "$S/www/cgi-bin/quecmanager/system/restarts.sh"); eq "restarts.sh rejects POST" "$(jqv "$J" .error)" method_not_allowed
unset QM_BOOT_LOG QM_NOW QM_PROC QM_CLOCK_MARK QM_CLOCK_NTP_STATE

# ============================================================================
# 3. storage_lib (df parsing, required clamp) + storage.sh
# ============================================================================
dfrow() {  # dfrow <avail-kb>   (BusyBox df -P layout)
    printf 'Filesystem           1024-blocks    Used Available Capacity Mounted on\nubi0:overlay            %s   %s     %s  %s%% /overlay\n' 30000 $((30000 - $1)) "$1" 50
}
sl() {  # sl <paths> ; prints "free required ok"
    (
        QM_STORAGE_PATHS="$1"; export QM_STORAGE_PATHS
        unset _STORAGE_LIB_LOADED
        . "$T/lib/storage_lib.sh"
        sl_install_check
        printf '%s %s %s' "$SL_FREE_KB" "$SL_REQUIRED_KB" "$SL_OK"
    )
}
mkdir -p "$T/ov" "$T/ud"
: > "$T/fx/uci.txt"
dfrow 12000 > "$T/fx/df/ov"; dfrow 5000 > "$T/fx/df/ud"
eq "storage: ok above default" "$(sl "$T/ov $T/ud")" "12000 10752 1"
dfrow 9000 > "$T/fx/df/ov"
eq "storage: refuse below default" "$(sl "$T/ov $T/ud")" "9000 10752 0"
dfrow 10752 > "$T/fx/df/ov"
eq "storage: exactly the requirement is ok" "$(sl "$T/ov $T/ud")" "10752 10752 1"
dfrow 10751 > "$T/fx/df/ov"
eq "storage: one KB short is refused" "$(sl "$T/ov $T/ud")" "10751 10752 0"
rm -f "$T/fx/df/ov"
eq "storage: first path missing -> next candidate" "$(sl "$T/nope $T/ud")" "5000 10752 0"
mkdir -p "$T/ov"
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nubifs 100 50 - 50%% /x\n' > "$T/fx/df/ov"
eq "storage: non-numeric Available skipped" "$(sl "$T/ov $T/ud")" "5000 10752 0"
rm -f "$T/fx/df/ov" "$T/fx/df/ud"
eq "storage: nothing readable -> unknown (fail open)" "$(sl "$T/ov $T/ud")" " 10752 "
dfrow 12000 > "$T/fx/df/ov"
for pair in "unset:10752" "4096:4096" "100:2048" "2048:2048" "999999:65536" "65536:65536" "abc:10752" "08192:8192" "-5:10752" "empty:10752"; do
    v="${pair%%:*}"; want="${pair#*:}"
    case "$v" in
        unset) : > "$T/fx/uci.txt" ;;
        empty) echo "quecmanager.update.min_free_kb=" > "$T/fx/uci.txt" ;;
        *) echo "quecmanager.update.min_free_kb=$v" > "$T/fx/uci.txt" ;;
    esac
    got=$(sl "$T/ov")
    got="${got#* }"; got="${got%% *}"
    eq "storage: min_free_kb=$v -> required $want" "$got" "$want"
done
echo "quecmanager.update.min_free_kb=20000" > "$T/fx/uci.txt"
eq "storage: UCI override can refuse" "$(sl "$T/ov")" "12000 20000 0"
: > "$T/fx/uci.txt"

# storage.sh CGI: /usrdata df drives `storage`, the headroom block drives `install`
dfrow 12000 > "$T/fx/df/usrdata"
export QM_STORAGE_PATHS="$T/ov"
J=$(runcgi "$S/www/cgi-bin/quecmanager/system/storage.sh"); valid "storage.sh" "$J"
eq "storage.sh: storage block kept" "$(jqv "$J" .storage.available_kb)" 12000
eq "storage.sh: install.free_kb" "$(jqv "$J" .install.free_kb)" 12000
eq "storage.sh: install.required_kb" "$(jqv "$J" .install.required_kb)" 10752
eq "storage.sh: install.ok true" "$(jqv "$J" .install.ok)" true
dfrow 8000 > "$T/fx/df/ov"
J=$(runcgi "$S/www/cgi-bin/quecmanager/system/storage.sh")
eq "storage.sh: install.ok false when short" "$(jqv "$J" .install.ok)" false
eq "storage.sh: install.free_kb when short" "$(jqv "$J" .install.free_kb)" 8000
rm -f "$T/fx/df/ov" "$T/fx/df/usrdata"
J=$(runcgi "$S/www/cgi-bin/quecmanager/system/storage.sh"); valid "storage.sh unreadable" "$J"
eq "storage.sh: unreadable df -> storage null" "$(jqv "$J" .storage)" null
eq "storage.sh: unreadable df -> free_kb null" "$(jqv "$J" .install.free_kb)" null
eq "storage.sh: unreadable df -> ok (fails open)" "$(jqv "$J" .install.ok)" true
unset QM_STORAGE_PATHS

# ============================================================================
# 4. qmanager_update preflight guard (script copy rewritten onto scratch paths)
# ============================================================================
cat > "$T/lib/safe_tmp.sh" <<'SHIM'
qm_run_dir() { mkdir -p "$QM_TEST_RUN"; }
qm_root_dir() { mkdir -p "$1"; }
qm_atomic_write() { cat > "$1"; }
SHIM
mkdir -p "$T/run" "$T/etc"
sed -e "s#/usr/lib/qmanager#$T/lib#g" -e "s#/var/run/qmanager/update#$T/run/update#g" \
    -e "s#/var/run/qmanager#$T/run#g" -e "s#/tmp/qmanager_#$T/qm_#g" \
    -e "s#/etc/qmanager#$T/etc#g" "$S/usr/bin/qmanager_update" > "$T/update.sh"
export QM_TEST_RUN="$T/run"
upd() { sh "$T/update.sh" "${1:-install}" "https://example.invalid/x.tar.gz" v9.9.9 100 >/dev/null 2>&1; echo $?; }
: > "$T/fx/uci.txt"
dfrow 4000 > "$T/fx/df/ov"; export QM_STORAGE_PATHS="$T/ov"
eq "update preflight: refuses when short (exit 1)" "$(upd)" 1
eq "update preflight: status error code" "$(jq -r .error "$T/qm_update.json")" ota_insufficient_space
eq "update preflight: status state" "$(jq -r .status "$T/qm_update.json")" error
case "$(jq -r .message "$T/qm_update.json")" in *4000*10752*) ok ;; *) bad "update preflight: message names free and needed" "$(jq -r .message "$T/qm_update.json")" "..4000..10752.." ;; esac
rm -f "$T/qm_update.json"
dfrow 20000 > "$T/fx/df/ov"
upd >/dev/null
if [ "$(jq -r .error "$T/qm_update.json" 2>/dev/null)" != ota_insufficient_space ]; then ok; else bad "update preflight: passes with enough space" "refused" "not refused"; fi
if grep -q 'Storage headroom ok (20000 KB free' "$T/qm_update.log" 2>/dev/null; then ok; else bad "update preflight: logs the headroom" "$(head -3 "$T/qm_update.log" 2>/dev/null)" "Storage headroom ok"; fi
rm -f "$T/qm_update.json"
echo "quecmanager.update.min_free_kb=30000" > "$T/fx/uci.txt"
eq "update preflight: UCI raises the bar (exit 1)" "$(upd)" 1
eq "update preflight: UCI bar -> code" "$(jq -r .error "$T/qm_update.json")" ota_insufficient_space
rm -f "$T/fx/df/ov" "$T/qm_update.json"; : > "$T/fx/uci.txt"
upd >/dev/null
if [ "$(jq -r .error "$T/qm_update.json" 2>/dev/null)" != ota_insufficient_space ]; then ok; else bad "update preflight: unreadable df fails open" "refused" "not refused"; fi
for m in download install_staged rollback; do
    dfrow 4000 > "$T/fx/df/ov"; rm -f "$T/qm_update.json"
    upd "$m" >/dev/null
    eq "update preflight: mode $m refused" "$(jq -r .error "$T/qm_update.json" 2>/dev/null)" ota_insufficient_space
done
unset QM_STORAGE_PATHS QM_TEST_RUN

# ============================================================================
# 5. install.sh check_install_space (function extracted from the real file)
# ============================================================================
sed -n '/^check_install_space() {/,/^}/p' "$S/install.sh" > "$T/cis.sh"
if [ -s "$T/cis.sh" ]; then ok; else bad "install.sh: check_install_space present" "missing" "function"; fi
cis() {  # cis <force-space> -> output of the function (die prints DIE and exits 1)
    (
        warn() { printf 'WARN %s\n' "$1"; }
        error() { printf 'ERR %s\n' "$1"; }
        info() { printf 'INFO %s\n' "$1"; }
        die() { printf 'DIE %s\n' "$1"; exit 1; }
        DO_FORCE_SPACE="$1"
        . "$T/cis.sh"
        check_install_space
    ) 2>&1
}
dfrow 4000 > "$T/fx/df/ov"; export QM_STORAGE_PATHS="$T/ov"; : > "$T/fx/uci.txt"
case "$(cis 0)" in *"DIE Installation needs 10752 KB free (have 4000 KB)"*) ok ;; *) bad "install.sh: refuses when short" "$(cis 0)" "DIE ... 10752 ... 4000" ;; esac
case "$(cis 1)" in *"--force-space"*) ok ;; *) bad "install.sh: --force-space skips" "$(cis 1)" "WARN Skipping" ;; esac
case "$(cis 1)" in *DIE*) bad "install.sh: --force-space does not die" "$(cis 1)" "no DIE" ;; *) ok ;; esac
dfrow 12000 > "$T/fx/df/ov"
case "$(cis 0)" in *"INFO Free storage ok (12000 KB free, 10752 KB needed)"*) ok ;; *) bad "install.sh: ok when enough" "$(cis 0)" "INFO Free storage ok" ;; esac
echo "quecmanager.update.min_free_kb=1" > "$T/fx/uci.txt"
case "$(cis 0)" in *"2048 KB needed"*) ok ;; *) bad "install.sh: clamps a tiny override to 2048" "$(cis 0)" "2048 KB needed" ;; esac
rm -f "$T/fx/df/ov"; : > "$T/fx/uci.txt"
case "$(cis 0)" in *"WARN Could not read free storage"*) ok ;; *) bad "install.sh: unreadable df warns and continues" "$(cis 0)" "WARN Could not read" ;; esac
unset QM_STORAGE_PATHS

echo ""
echo "services-test: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
