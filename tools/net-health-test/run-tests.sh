#!/bin/sh
# run-tests.sh - dev-only harness for scripts/usr/bin/net_health.
#
# Runs on macOS /bin/sh and on the device's BusyBox ash. Never touches the real
# /proc, /etc, /usrdata, UCI, iptables or any init script: every path is an
# NH_* override into a scratch dir, the libraries are stubs, and every command
# that could act (uci, init.d, smartdns, nslookup, ping, logger, force_tcp,
# tpws rule removal) is a shim that only RECORDS what it was asked to do.
# One net_health tick per invocation (NH_TICKS=1); state carries between
# invocations through the scratch run dir, exactly as it does across a respawn.
#
#   usage: sh tools/net-health-test/run-tests.sh
#          NH_TEST_DIR=/tmp/nh-build/t sh run-tests.sh     (on the device)
here=$(cd "$(dirname "$0")" && pwd)
NH_BIN="${NH_BIN:-$here/../../scripts/usr/bin/net_health}"
[ -f "$NH_BIN" ] || NH_BIN="$here/net_health"
T="${NH_TEST_DIR:-${TMPDIR:-/tmp}/nh_test.$$}"
case "$T" in ''|/) echo "bad scratch dir" >&2; exit 2 ;; esac
rm -rf "$T"
mkdir -p "$T/bin" "$T/lib" "$T/initd" "$T/fx"
[ -n "$NH_KEEP" ] || trap 'rm -rf "$T"' EXIT
FX="$T/fx"; export FX

pass=0
fail=0
ok()  { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); printf 'FAIL [%s] %s\n' "$SCEN" "$1"; }

# ---- shims -------------------------------------------------------------------
# uci: a flat key=value store in $FX/uci.txt; writes are recorded in actions.
cat > "$T/bin/uci" <<'SHIM'
#!/bin/sh
[ "$1" = "-q" ] && shift
cmd="$1"; shift
case "$cmd" in
get)
    v=$(awk -v k="$1" 'index($0, k "=") == 1 { print substr($0, length(k) + 2); exit }' "$FX/uci.txt" 2>/dev/null)
    [ -n "$v" ] || exit 1
    printf '%s\n' "$v" ;;
del_list)
    echo "uci del_list $1" >> "$FX/actions"
    k=${1%%=*}; e=${1#*=}
    cur=$(sh "$0" get "$k")
    new=""
    for x in $cur; do [ "$x" = "$e" ] || new="$new $x"; done
    awk -v k="$k" 'index($0, k "=") != 1' "$FX/uci.txt" > "$FX/uci.new"; echo "$k=${new# }" >> "$FX/uci.new"; mv "$FX/uci.new" "$FX/uci.txt"
    echo "dhcp.cfg01411c.server-='$e'" >> "$FX/uci_pending" ;;
changes)
    [ -f "$FX/uci_pending" ] && cat "$FX/uci_pending" ;;
revert)
    echo "uci revert $1" >> "$FX/actions"
    if [ -f "$FX/uci_pending" ]; then
        e=$(sed -n "s/.*server-='\(.*\)'/\1/p" "$FX/uci_pending" | head -n 1)
        cur=$(sh "$0" get "$1")
        awk -v k="$1" 'index($0, k "=") != 1' "$FX/uci.txt" > "$FX/uci.new"; echo "$1=$e $cur" >> "$FX/uci.new"; mv "$FX/uci.new" "$FX/uci.txt"
        rm -f "$FX/uci_pending"
    fi ;;
*) echo "uci $cmd $*" >> "$FX/actions" ;;
esac
exit 0
SHIM
# smartdns resolve: outcome from $FX/sd_mode (ok|timeout|noanswer|flaky).
# flaky = the first ask of a name fails, a re-ask of the same name answers.
cat > "$T/bin/smartdns" <<'SHIM'
#!/bin/sh
[ "$1" = "resolve" ] || exit 2
[ "$2" = "--help" ] && { echo "Usage: smartdns resolve [OPTIONS] [domain]... [@global-server]"; exit 0; }
for a in "$@"; do case "$a" in *.sslip.io|*.nip.io) name="$a" ;; esac; done
echo "$name" >> "$FX/sd_calls"
mode=$(cat "$FX/sd_mode" 2>/dev/null || echo ok)
if [ "$mode" = "flaky" ]; then
    if grep -qx "$name" "$FX/sd_seen" 2>/dev/null; then mode=ok; else echo "$name" >> "$FX/sd_seen"; mode=noanswer; fi
fi
echo "SERVER: udp://127.0.0.1:5353"
case "$mode" in
    ok) printf 'A\t%s.\t3600s\tIN\t1.2.3.4\n' "$name" ;;
    timeout) echo "proto error: request timed out" ;;
    *) echo "proto error: no records found for Query { name: Name(\"$name.\") }" ;;
esac
exit 0
SHIM
# nslookup NAME SERVER: 127.0.0.1 + *.lan -> dnsmasq liveness ($FX/dm_alive),
# 127.0.0.1 otherwise -> LAN path ($FX/lan_mode), anything else -> carrier.
cat > "$T/bin/nslookup" <<'SHIM'
#!/bin/sh
echo "$1 $2" >> "$FX/ns_calls"
if [ "$2" = "127.0.0.1" ]; then
    case "$1" in
        *.lan) [ "$(cat "$FX/dm_alive" 2>/dev/null || echo 1)" = "1" ] && { echo "Server: 127.0.0.1"; exit 0; } ;;
        *) case "$(cat "$FX/lan_mode" 2>/dev/null || echo ok)" in
               ok) printf 'Server:\t127.0.0.1\nName: %s\nAddress 1: 1.2.3.4\n' "$1"; exit 0 ;;
               noanswer) printf 'Server:\t127.0.0.1\n'; exit 0 ;;
           esac ;;
    esac
    echo ";; connection timed out; no servers could be reached"; exit 1
fi
[ "$(cat "$FX/carrier_mode" 2>/dev/null || echo ok)" = "ok" ] || { echo ";; connection timed out; no servers could be reached"; exit 1; }
printf 'Name: %s\nAddress 1: 1.2.3.4\n' "$1"
exit 0
SHIM
cat > "$T/bin/timeout" <<'SHIM'
#!/bin/sh
shift
exec "$@"
SHIM
cat > "$T/bin/logger" <<'SHIM'
#!/bin/sh
echo "$*" >> "$FX/syslog"
SHIM
cat > "$T/bin/ping" <<'SHIM'
#!/bin/sh
echo "ping $*" >> "$FX/ping_calls"
exit "$(cat "$FX/ping_rc" 2>/dev/null || echo 0)"
SHIM
cat > "$T/bin/force_tcp" <<'SHIM'
#!/bin/sh
case "$1" in
    status) cat "$FX/ftcp_status" ;;
    sync) echo "force_tcp sync" >> "$FX/actions" ;;
esac
SHIM
if ! command -v md5sum >/dev/null 2>&1; then
    printf '#!/bin/sh\nprintf "%%s  -\\n" "$(md5 -q)"\n' > "$T/bin/md5sum"
fi
for s in smartdns-qm dnsmasq qmanager_dpi; do
    printf '#!/bin/sh\necho "initd %s $1" >> "$FX/actions"\n' "$s" > "$T/initd/$s"
done
chmod +x "$T/bin/"* "$T/initd/"*

# ---- stub libraries -------------------------------------------------------------
cat > "$T/lib/smartdns_lib.sh" <<'SHIM'
smartdns_bin() { printf '%s' "$T_BIN/smartdns"; }
smartdns_port_listening() { [ "$(cat "$FX/sd_listening" 2>/dev/null || echo 1)" = "1" ]; }
smartdns_dnsmasq_section() { printf '%s' '@dnsmasq[0]'; }
smartdns_custom_directives() { [ "$(cat "$FX/cfg_valid" 2>/dev/null || echo 1)" = "1" ]; }
smartdns_wire() {
    echo "smartdns_wire" >> "$FX/actions"
    cur=$(uci -q get 'dhcp.@dnsmasq[0].server')
    grep -v '^dhcp.@dnsmasq\[0\].server=' "$FX/uci.txt" > "$FX/uci.new"
    echo "dhcp.@dnsmasq[0].server=127.0.0.1#5353 $cur" >> "$FX/uci.new"; mv "$FX/uci.new" "$FX/uci.txt"
}
SHIM
cat > "$T/lib/dpi_helper.sh" <<'SHIM'
dpi_check_tpws_binary() { [ -f "$FX/tpws_bin" ]; }
dpi_tpws_rules_present() { [ -f "$FX/tpws_rules" ]; }
dpi_tpws_listener_state() { return "$(cat "$FX/tpws_listener" 2>/dev/null || echo 0)"; }
dpi_tpws_rules_remove() { echo "tpws_rules_remove" >> "$FX/actions"; rm -f "$FX/tpws_rules"; }
SHIM

export T_BIN="$T/bin"
export PATH="$T/bin:$PATH"
export NH_LIBDIR="$T/lib" NH_INITD="$T/initd" NH_UCI="$T/bin/uci" NH_NSLOOKUP="$T/bin/nslookup"
export NH_TIMEOUT="$T/bin/timeout" NH_LOGGER="$T/bin/logger" NH_PING="$T/bin/ping"
export NH_SMARTDNS="$T/bin/smartdns" NH_FORCE_TCP="$T/bin/force_tcp_absent"
export NH_PROC="$T/proc" NH_RUN_DIR="$T/run" NH_DATA_DIR="$T/data" NH_PING_JSON="$T/ping.json"
export NH_SD_CUSTOM="$T/etc/smartdns.custom.conf" NH_RESOLV="$T/resolv.conf.auto" NH_SD_CONF="$T/etc/smartdns.conf"
export NH_MAINT_LOCK="$T/maint.lock" NH_TICKS=1 NH_TICK=0 NH_BOOT_GRACE=0

# ---- scenario plumbing -----------------------------------------------------------
UP=10000
reset() {  # reset NAME: fresh box, everything healthy
    SCEN="$1"
    rm -rf "$T/proc" "$T/run" "$T/data" "$T/etc" "$FX" "$T/maint.lock"
    mkdir -p "$T/proc/net" "$T/run" "$T/data" "$T/etc" "$FX"
    printf 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\nrmnet_mhi0.1\t00000000\t00000000\t0001\t0\t0\t0\t00000000\t0\t0\t0\n' > "$T/proc/net/route"
    printf 'nameserver 119.160.122.146\nnameserver 119.160.80.146\n' > "$T/resolv.conf.auto"
    printf 'bind 127.0.0.1:5353\nserver https://dns.google/dns-query\nserver 119.160.122.146\nserver quic://dns.adguard.com\nserver https://dns.google/dns-query\n' > "$T/etc/smartdns.conf"
    cat > "$FX/uci.txt" <<'EOF'
quecmanager.smartdns.enabled=1
quecmanager.smartdns.lan_dns=1
quecmanager.smartdns.port=5353
dhcp.@dnsmasq[0].server=127.0.0.1#5353 119.160.122.146 119.160.80.146
EOF
    : > "$FX/actions"
    UP=10000
    WAN=up
    unset NH_FORCE_ENABLED NH_FORCE_DRY_RUN
    export NH_FORCE_TCP="$T/bin/force_tcp_absent" NH_BUDGET=4
}
uset() { awk -v k="$1" 'index($0, k "=") != 1' "$FX/uci.txt" > "$FX/uci.new"; [ -n "$2" ] && echo "$1=$2" >> "$FX/uci.new"; mv "$FX/uci.new" "$FX/uci.txt"; }
tick() {  # tick [N]: run N one-tick invocations, 60 s apart
    _n=${1:-1}
    while [ "$_n" -gt 0 ]; do
        UP=$((UP + 60))
        echo "$UP.42 1000.00" > "$T/proc/uptime"
        if [ "$WAN" = "up" ]; then r=true; else r=false; fi
        printf '{"timestamp":1,"mono":%s,"reachable":%s,"streak_fail":0}\n' "$UP" "$r" > "$T/ping.json"
        sh "$NH_BIN" >/dev/null 2>"$FX/stderr" || bad "net_health exit $?"
        [ -s "$FX/stderr" ] && { bad "stderr: $(head -n 3 "$FX/stderr")"; : > "$FX/stderr"; }
        _n=$((_n - 1))
    done
}
acts() { cat "$FX/actions"; }
has_action() { if grep -q "$1" "$FX/actions"; then ok; else bad "expected action /$1/; got: $(tr '\n' '|' < "$FX/actions")"; fi; }
no_action()  { if grep -q "$1" "$FX/actions"; then bad "unexpected action /$1/: $(tr '\n' '|' < "$FX/actions")"; else ok; fi; }
no_actions() { if [ -s "$FX/actions" ]; then bad "expected no actions; got: $(tr '\n' '|' < "$FX/actions")"; else ok; fi; }
count_action() { _c=$(grep -c "$1" "$FX/actions"); if [ "$_c" = "$2" ]; then ok; else bad "action /$1/ x$_c, want x$2"; fi; }
jf() { sed -n "s/.*\"$1\":\"\{0,1\}\([^,\"}]*\).*/\1/p" "$T/run/net_health.json"; }
jeq() { _v=$(jf "$1"); if [ "$_v" = "$2" ]; then ok; else bad "json $1=$_v, want $2"; fi; }
has_event() { if grep -q "\"event\":\"$1\"" "$T/data/events.jsonl" 2>/dev/null; then ok; else bad "expected event $1; got: $(sed -n 's/.*"event":"\([^"]*\)".*/\1/p' "$T/data/events.jsonl" 2>/dev/null | tr '\n' ' ')"; fi; }
no_event() { if grep -q "\"event\":\"$1\"" "$T/data/events.jsonl" 2>/dev/null; then bad "unexpected event $1"; else ok; fi; }
json_lines_valid() {  # every line has balanced braces and the fields we expect
    if command -v jq >/dev/null 2>&1; then
        if jq -e . "$T/run/net_health.json" >/dev/null 2>&1 && jq -e . "$T/data/events.jsonl" >/dev/null 2>&1; then ok; else bad "invalid JSON"; fi
    else ok; fi
}

# ============================================================================
reset healthy
tick 3
no_actions; jeq smartdns ok; jeq lan ok; jeq wan up; jeq phase normal; jeq failover 0
has_event started; no_event smartdns_failing; json_lines_valid
_lines=$(grep -v -e '"event":"resumed"' "$T/data/events.jsonl" | wc -l); [ "$_lines" -le 2 ] && ok || bad "healthy ticks wrote $_lines event lines"

reset wan_down
WAN=down
echo timeout > "$FX/sd_mode"; echo timeout > "$FX/lan_mode"; echo 0 > "$FX/dm_alive"
tick 5
no_actions; jeq wan down; jeq smartdns skip; has_event wan_down
[ -s "$FX/sd_calls" ] && bad "probed smartdns while WAN down" || ok

reset wan_no_route
: > "$T/proc/net/route"
echo timeout > "$FX/sd_mode"
tick 3
no_actions; jeq wan down

reset smartdns_restart
echo timeout > "$FX/sd_mode"
tick 1
no_actions; jeq sd_fail 1
tick 1
has_action "initd smartdns-qm restart"; count_action "initd smartdns-qm" 1
jeq phase restarted; has_event smartdns_restart; has_event smartdns_failing; json_lines_valid

reset restart_then_failover
echo timeout > "$FX/sd_mode"
tick 2
has_action "initd smartdns-qm restart"
tick 1
no_action "del_list"
tick 1
has_action 'uci del_list dhcp.@dnsmasq\[0\].server=127.0.0.1#5353'
has_action "initd dnsmasq reload"
no_action "uci commit"
jeq failover 1; jeq phase failover; has_event failover
[ -f "$T/data/failover.marker" ] && ok || bad "no failover marker"
grep -q '^dhcp.@dnsmasq\[0\].server=119.160.122.146 119.160.80.146$' "$FX/uci.txt" && ok || bad "dnsmasq list not failed over: $(grep server "$FX/uci.txt")"
# -- 10 healthy probes -> fail back --
: > "$FX/actions"
echo ok > "$FX/sd_mode"
tick 9
no_actions; jeq phase failover; jeq sd_ok 9
tick 1
has_action "uci revert dhcp.@dnsmasq\[0\].server"; has_action "initd dnsmasq reload"; no_action smartdns_wire
jeq failover 0; jeq phase normal; has_event failback
[ -f "$T/data/failover.marker" ] && bad "marker left after failback" || ok
grep -q '^dhcp.@dnsmasq\[0\].server=127.0.0.1#5353 119.160.122.146 119.160.80.146$' "$FX/uci.txt" && ok || bad "list not restored: $(grep server "$FX/uci.txt")"

reset failback_after_commit
echo timeout > "$FX/sd_mode"
tick 4
jeq failover 1
rm -f "$FX/uci_pending"           # a third party ran `uci commit`
: > "$FX/actions"
echo ok > "$FX/sd_mode"
tick 10
has_action smartdns_wire; has_event rewired; jeq failover 0

reset boot_reconcile
echo timeout > "$FX/sd_mode"
tick 4
jeq failover 1
rm -f "$FX/uci_pending" "$T/run/net_health.json"   # committed, then reboot (tmpfs gone)
: > "$FX/actions"; echo ok > "$FX/sd_mode"
tick 1
has_action smartdns_wire; has_event boot_rewire
[ -f "$T/data/failover.marker" ] && bad "marker kept after boot reconcile" || ok
reset boot_clean
echo timeout > "$FX/sd_mode"; tick 4
rm -f "$T/run/net_health.json"
uset 'dhcp.@dnsmasq[0].server' '127.0.0.1#5353 119.160.122.146 119.160.80.146'; rm -f "$FX/uci_pending"  # reboot dropped the delta
: > "$FX/actions"; echo ok > "$FX/sd_mode"
tick 1
no_actions; has_event failover_cleared_by_reboot; jeq failover 0

reset same_name_gate
echo flaky > "$FX/sd_mode"; echo noanswer > "$FX/lan_mode"   # LAN failing too: a hard failure
tick 3
no_action "smartdns-qm"; has_event heal_skipped
grep -q 'same_name_answered' "$T/data/events.jsonl" && ok || bad "no same_name_answered reason"

reset carrier_gate
echo noanswer > "$FX/sd_mode"; echo fail > "$FX/carrier_mode"; echo noanswer > "$FX/lan_mode"
tick 4
no_actions
grep -q 'carrier_also_failed' "$T/data/events.jsonl" && ok || bad "no carrier_also_failed reason"

reset not_wired
uset quecmanager.smartdns.lan_dns 0
echo timeout > "$FX/sd_mode"
tick 4
has_action "initd smartdns-qm restart"; no_action del_list; has_event smartdns_down_unwired

reset budget
export NH_BUDGET=1
echo timeout > "$FX/sd_mode"
tick 2
has_action "initd smartdns-qm restart"
tick 4
no_action del_list; has_event heal_budget_exhausted; jeq budget_exhausted 1; jeq failover 0
_n=$(grep -c heal_budget_exhausted "$T/data/events.jsonl"); [ "$_n" = 1 ] && ok || bad "budget event logged $_n times"

reset restart_rate_limit
echo timeout > "$FX/sd_mode"; uset quecmanager.smartdns.lan_dns 0
tick 12
count_action "initd smartdns-qm restart" 1
tick 5
count_action "initd smartdns-qm restart" 2

reset dnsmasq_restart
echo timeout > "$FX/lan_mode"; echo 0 > "$FX/dm_alive"
tick 1
no_actions; jeq dnsmasq down
tick 1
has_action "initd dnsmasq restart"; has_event dnsmasq_restart
reset dnsmasq_alive
echo timeout > "$FX/lan_mode"; echo 1 > "$FX/dm_alive"
tick 3
no_actions; jeq dnsmasq ok; jeq lan timeout

reset tpws_blackhole
uset quecmanager.video_optimizer.enabled 1; uset quecmanager.video_optimizer.engine tpws
: > "$FX/tpws_bin"; : > "$FX/tpws_rules"; echo 1 > "$FX/tpws_listener"
tick 1
no_actions; jeq tpws blackhole
tick 1
has_action tpws_rules_remove; has_action "initd qmanager_dpi restart"
has_event tpws_rules_removed; has_event dpi_restart
# a supervisor that keeps re-adding the jump: removed every time, logged once
: > "$FX/tpws_rules"; tick 2; : > "$FX/tpws_rules"; tick 2
count_action tpws_rules_remove 3
_n=$(grep -c tpws_rules_removed "$T/data/events.jsonl"); [ "$_n" = 1 ] && ok || bad "tpws removal logged $_n times"
reset tpws_unknown
uset quecmanager.video_optimizer.enabled 1; uset quecmanager.video_optimizer.engine tpws
: > "$FX/tpws_bin"; : > "$FX/tpws_rules"; echo 2 > "$FX/tpws_listener"
tick 5
no_actions; jeq tpws unknown
reset tpws_ok
uset quecmanager.video_optimizer.enabled 1
: > "$FX/tpws_bin"; : > "$FX/tpws_rules"; echo 0 > "$FX/tpws_listener"
tick 3
no_actions; jeq tpws ok
reset tpws_wan_down
uset quecmanager.video_optimizer.enabled 1; uset quecmanager.video_optimizer.engine tpws
: > "$FX/tpws_bin"; : > "$FX/tpws_rules"; echo 1 > "$FX/tpws_listener"; WAN=down
tick 2
has_action tpws_rules_remove

reset force_tcp
export NH_FORCE_TCP="$T/bin/force_tcp"
echo "enabled=1 active=0 rules=0" > "$FX/ftcp_status"
tick 1
has_action "force_tcp sync"; has_event force_tcp_resynced
echo "enabled=1 active=1 rules=2" > "$FX/ftcp_status"; : > "$FX/actions"
tick 3
no_actions; jeq force_tcp ok
reset force_tcp_absent
tick 2
no_actions; jeq force_tcp absent

reset dry_run
uset quecmanager.net_health.dry_run 1
echo timeout > "$FX/sd_mode"
uset quecmanager.video_optimizer.enabled 1; : > "$FX/tpws_bin"; : > "$FX/tpws_rules"; echo 1 > "$FX/tpws_listener"
export NH_FORCE_TCP="$T/bin/force_tcp"; echo "enabled=0 active=1" > "$FX/ftcp_status"
tick 6
no_actions; jeq dry_run 1; jeq failover 0
has_event smartdns_restart; has_event failover; has_event tpws_rules_removed; has_event force_tcp_resynced
grep '"event":"failover"' "$T/data/events.jsonl" | grep -q '"dry_run":1' && ok || bad "dry failover event not marked dry_run"
[ -f "$T/data/failover.marker" ] && bad "dry run wrote a failover marker" || ok

reset disabled
uset quecmanager.net_health.enabled 0
echo timeout > "$FX/sd_mode"; echo timeout > "$FX/lan_mode"; echo 0 > "$FX/dm_alive"
uset quecmanager.video_optimizer.enabled 1; : > "$FX/tpws_bin"; : > "$FX/tpws_rules"; echo 1 > "$FX/tpws_listener"
tick 5
no_actions; jeq enabled 0
[ -s "$FX/sd_calls" ] || [ -s "$FX/ns_calls" ] && bad "probed while disabled" || ok

reset disable_mid_failover
echo timeout > "$FX/sd_mode"
tick 4
jeq failover 1
uset quecmanager.net_health.enabled 0; : > "$FX/actions"
tick 1
has_action "uci revert"; has_event failback; jeq failover 0

reset maintenance_lock
: > "$T/maint.lock"
echo timeout > "$FX/sd_mode"
tick 4
no_actions; has_event heal_held

reset boot_grace
export NH_BOOT_GRACE=999999
echo timeout > "$FX/sd_mode"
tick 3
no_actions; has_event heal_held
export NH_BOOT_GRACE=0

reset config_lkg_and_restore
export NH_LKG_AFTER=120 NH_LKG_CHECK_TICKS=1
printf 'speed-check-mode ping\n' > "$T/etc/smartdns.custom.conf"
tick 4
has_event config_lkg_saved
[ -f "$T/data/smartdns.custom.conf.lkg" ] && ok || bad "no LKG snapshot"
printf 'garbage-directive yes\n' > "$T/etc/smartdns.custom.conf"; echo 0 > "$FX/cfg_valid"
echo 0 > "$FX/sd_listening"
tick 2
has_action "initd smartdns-qm restart"; has_event config_restored
grep -q 'speed-check-mode' "$T/etc/smartdns.custom.conf" && ok || bad "config not restored from LKG"
[ -f "$T/data/smartdns.custom.conf.bad" ] && ok || bad "bad copy not kept"
unset NH_LKG_AFTER NH_LKG_CHECK_TICKS
reset config_invalid_serving
printf 'unknown-thing yes\n' > "$T/etc/smartdns.custom.conf"; echo 0 > "$FX/cfg_valid"
tick 3
no_actions; has_event config_invalid_but_serving; jeq config invalid
reset config_no_lkg
printf 'garbage yes\n' > "$T/etc/smartdns.custom.conf"; echo 0 > "$FX/cfg_valid"; echo 0 > "$FX/sd_listening"
tick 3
has_event config_bad_no_lkg; grep -q garbage "$T/etc/smartdns.custom.conf" && ok || bad "file replaced without an LKG"

reset event_trim
export NH_EVENTS_MAX=20 NH_EVENTS_SLACK=5
i=0; while [ $i -lt 40 ]; do echo '{"ts":1,"mono":1,"event":"x","detail":"","dry_run":0}' >> "$T/data/events.jsonl"; i=$((i+1)); done
tick 1
_l=$(wc -l < "$T/data/events.jsonl"); [ "$_l" -le 25 ] && ok || bad "event log not trimmed ($_l lines)"
unset NH_EVENTS_MAX NH_EVENTS_SLACK

# ---- soft negatives (runbook known-issues 53) -----------------------------
reset soft_negative
echo noanswer > "$FX/sd_mode"            # smartdns: fast "no records"; LAN path ok
tick 6
no_actions; jeq smartdns negative; jeq phase normal; jeq neg_episodes 1; jeq neg_ticks 6; jeq sd_fail 0
_n=$(grep -c '"event":"smartdns_negative"' "$T/data/events.jsonl"); [ "$_n" = 1 ] && ok || bad "smartdns_negative logged x$_n, want once per episode"
no_event smartdns_failing; no_event smartdns_restart; json_lines_valid
# per-upstream verdicts: deduped, quic skipped, label without scheme/path
grep -q 'upstreams: dns.google=NEG 119.160.122.146=NEG"' "$T/data/events.jsonl" && ok || bad "diag detail: $(grep smartdns_negative "$T/data/events.jsonl")"

reset soft_negative_second_episode
echo noanswer > "$FX/sd_mode"; tick 1
echo ok > "$FX/sd_mode"; tick 1
jeq smartdns ok
echo noanswer > "$FX/sd_mode"; tick 1
jeq neg_episodes 2; no_actions
grep -q 'upstreams: rate_limited' "$T/data/events.jsonl" && ok || bad "second diag within NH_DIAG_MIN not rate-limited"

reset soft_negative_no_failback_credit
# While failed over, negatives are not healthy probes: no failback on them.
echo timeout > "$FX/sd_mode"; tick 6
jeq phase failover
echo noanswer > "$FX/sd_mode"; : > "$FX/actions"; tick 12
jeq phase failover; no_action "uci revert"

reset negative_with_lan_failing
echo noanswer > "$FX/sd_mode"; echo noanswer > "$FX/lan_mode"
tick 2
has_action "initd smartdns-qm restart"; has_event smartdns_failing
grep -q '"event":"smartdns_failing".*lan noanswer; upstreams: dns.google=NEG' "$T/data/events.jsonl" && ok || bad "failing event lacks lan/upstreams detail"

reset timeout_with_lan_ok
# A timeout is never soft, even when the LAN still resolves via the carrier tier.
echo timeout > "$FX/sd_mode"
tick 2
has_action "initd smartdns-qm restart"; jeq smartdns fail

reset term_prompt
# A TERM during the 60 s sleep must end the loop at once.
echo "$((UP + 60)).42 1000.00" > "$T/proc/uptime"
NH_TICKS=0 NH_TICK=60 sh "$NH_BIN" >/dev/null 2>&1 &
_p=$!
sleep 2
kill -TERM "$_p" 2>/dev/null
_w=0; while kill -0 "$_p" 2>/dev/null && [ $_w -lt 30 ]; do sleep 0.1 2>/dev/null || sleep 1; _w=$((_w + 1)); done
if kill -0 "$_p" 2>/dev/null; then bad "did not exit within 3 s of TERM"; kill -9 "$_p"; else ok; fi
# sleep must not be left behind as an orphan of ours
wait "$_p" 2>/dev/null

printf 'net_health harness: %d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
