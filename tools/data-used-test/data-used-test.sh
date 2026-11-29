#!/bin/sh
# data-used-test.sh — dev-only test of scripts/usr/lib/qmanager/data_used.sh
# under the device's BusyBox sh. Fakes sysfs, boot_id and the state dirs in a
# scratch dir; never touches the live poller's files.
#   usage: sh data-used-test.sh /path/to/data_used.sh [/path/to/net_traffic.sh]
# The first block of cases forces DU_IFACE=rmnet_ipa0 (the explicit override);
# the second block (default-route auto-detect) clears it and fakes /proc/net/route.
LIB="${1:?path to data_used.sh}"
QM_LIB_DIR="${2:+$(dirname "$2")}"
[ -n "$QM_LIB_DIR" ] || QM_LIB_DIR="$(dirname "$LIB")"
export QM_LIB_DIR
T="${TMPDIR:-/tmp}/du_test.$$"
rm -rf "$T"
mkdir -p "$T/sys/rmnet_ipa0/statistics" "$T/run" "$T/state"
trap 'rm -rf "$T"' EXIT

qlog_info() { :; }
qlog_warn() { :; }
DU_SYS_DIR="$T/sys"
DU_IFACE=rmnet_ipa0
NT_ROUTE_FILE="$T/route"
NT_SYS_DIR="$T/sys"
DU_BOOT_ID_FILE="$T/boot_id"
DU_STATE_DIR="$T/state"
DU_RUN_DIR="$T/run"
DU_QMI_ENV="$T/run/qmi.env"
DU_UPTIME_FILE="$T/uptime"
DU_SAMPLE_EVERY=1
DU_FLUSH_EVERY=1
_NOW=1792420000

fails=0
setc() { echo "$1" > "$T/sys/rmnet_ipa0/statistics/rx_bytes"; echo "$2" > "$T/sys/rmnet_ipa0/statistics/tx_bytes"; }
val() { jq -r ".$1" "$T/$2/data_used.json"; }
echo "1000.42 1800.00" > "$T/uptime"
# wds <state> <ok> <rx> <tx> <mono> [noend]: write a broker qmi.env.
wds() {
    {
        echo "qmi_mono='$5'"
        echo "qmi_state='$1'"
        echo "qmi_ssr_count='0'"
        echo "qmi_registered='1'"
        echo "qmi_lte_rsrp='-95'"
        echo "qmi_wds_ok='$2'"
        echo "qmi_wds_rx_bytes='$3'"
        echo "qmi_wds_tx_bytes='$4'"
        echo "qmi_wds_mux='1'"
        [ "$6" = "noend" ] || echo "qm_sidecar_end='1'"
    } > "$T/run/qmi.env"
}
check() { # name expected actual
    if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: want $2 got $3"; fails=$((fails + 1)); fi
}
# Run a fresh poller "process": a subshell that loads the lib, inits, ticks N.
run() { # ticks
    (
        unset _QM_DATA_USED_LOADED
        . "$LIB"
        du_init
        i=0
        while [ "$i" -lt "$1" ]; do du_tick; i=$((i + 1)); done
        du_flush
    )
}

echo "b-1" > "$T/boot_id"
# 1. fresh install: baseline only
setc 5000 700
run 0
check "fresh baseline rx" 0 "$(val rx_bytes state)"
check "fresh since" 1792420000 "$(val since state)"
# 2. normal deltas within the same boot (poller restart)
setc 6000 900
run 1
check "delta rx" 1000 "$(val rx_bytes state)"
check "delta tx" 200 "$(val tx_bytes state)"
check "mirror rx" 1000 "$(val rx_bytes run)"
# 3. netdev restarted (PDN drop): counter below prev -> add cur
setc 300 50
run 1
check "restart rx" 1300 "$(val rx_bytes state)"
check "restart tx" 250 "$(val tx_bytes state)"
check "restart count" 1 "$(val iface_resets state)"
# 4. reboot: new boot_id, counter (since boot) above prev -> still add cur
echo "b-2" > "$T/boot_id"
setc 9000 1000
run 0
check "reboot rx" 10300 "$(val rx_bytes state)"
check "reboot tx" 1250 "$(val tx_bytes state)"
# 5. netdev absent: state kept, iface_present false
rm -f "$T/sys/rmnet_ipa0/statistics/rx_bytes"
run 1
check "absent rx kept" 10300 "$(val rx_bytes state)"
check "absent flag" false "$(val iface_present run)"
# 6. garbage read: skipped
echo "abc" > "$T/sys/rmnet_ipa0/statistics/rx_bytes"
run 1
check "garbage rx kept" 10300 "$(val rx_bytes state)"
# 7. back with growth
setc 9500 1100
run 1
check "back rx" 10800 "$(val rx_bytes state)"
# since is the first-sample time and survives restarts and reboots
_NOW=1792430000
run 1
check "since kept" 1792420000 "$(val since state)"
check "updated moves" 1792430000 "$(val updated state)"
# 8. 1970 clock: a fresh baseline (no state file) stores since as 0
rm -f "$T/state/data_used.json"
_NOW=5
run 0
check "1970 since" 0 "$(val since state)"
check "1970 updated" 0 "$(val updated state)"
# 9. corrupt state file: start from zero
echo '{"schema":1,"rx_bytes":"x"}' > "$T/state/data_used.json"
_NOW=1792440000
setc 10000 2000
run 0
check "corrupt rx" 0 "$(val rx_bytes state)"
check "corrupt baseline" 10000 "$(val prev_rx state)"
# 10. large values (64-bit)
setc 9000000000000 2000
run 1
check "64-bit rx" 8999999990000 "$(val rx_bytes state)"
# 11. flush cadence: sample every 1, flush every 3 -> file lags the mirror
DU_FLUSH_EVERY=3
setc 9000000000100 2000
( unset _QM_DATA_USED_LOADED; . "$LIB"; du_init; setc 9000000000200 2000; du_tick; \
  echo "$(jq -r .rx_bytes "$T/run/data_used.json") $(jq -r .rx_bytes "$T/state/data_used.json")" > "$T/r" )
check "flush lag" "8999999990200 8999999990100" "$(cat "$T/r")"

# --- WDS source (broker qmi.env) ---
DU_FLUSH_EVERY=1
# 12. fresh baseline on the netdev, then a fresh WDS sample: switch re-baselines
rm -f "$T/state/data_used.json"
run 1
check "pre-wds baseline rx" 0 "$(val rx_bytes state)"
check "pre-wds source" netdev "$(val source state)"
wds up 1 5000 600 995
run 1
check "switch to wds source" wds "$(val source run)"
check "switch to wds no delta rx" 0 "$(val rx_bytes state)"
check "switch to wds no delta tx" 0 "$(val tx_bytes state)"
check "switch to wds prev" 5000 "$(val prev_rx state)"
check "switch not in iface_resets" 0 "$(val iface_resets state)"
check "wds present" true "$(val iface_present run)"
# 13. WDS delta while the netdev moves too: only WDS counts
wds up 1 7000 700 998
setc 9000000099999 9999
run 1
check "wds delta rx" 2000 "$(val rx_bytes state)"
check "wds delta tx" 100 "$(val tx_bytes state)"
# 14. stale sidecar (age 100 s > 30): netdev fallback, re-baseline
wds up 1 7500 750 900
run 1
check "stale -> netdev" netdev "$(val source state)"
check "stale no delta rx" 2000 "$(val rx_bytes state)"
check "stale prev = netdev" 9000000099999 "$(val prev_rx state)"
# 15. netdev -> wds again: re-baseline, then deltas resume
wds up 1 8000 800 1000
run 1
check "back to wds" wds "$(val source state)"
check "back to wds no delta" 2000 "$(val rx_bytes state)"
wds up 1 8500 820 1000
run 1
check "wds delta again rx" 2500 "$(val rx_bytes state)"
check "wds delta again tx" 120 "$(val tx_bytes state)"
# 16. qmi_wds_ok=0 -> netdev
wds up 0 '' '' 1000
run 1
check "wds_ok=0 -> netdev" netdev "$(val source state)"
check "wds_ok=0 no delta" 2500 "$(val rx_bytes state)"
# 17. other unusable sidecars stay on the netdev (prev is netdev: no switch)
setc 9000000100099 10009
wds up 1 9000 900 1000 noend
run 1
check "no end marker -> netdev" netdev "$(val source state)"
check "netdev delta counts" 2600 "$(val rx_bytes state)"
wds up 1 '' 900 1000
run 1
check "empty rx -> netdev" netdev "$(val source state)"
wds down 1 9000 900 1000
run 1
check "state down -> netdev" netdev "$(val source state)"
wds up 1 9000 900 1001
run 1
check "future mono -> netdev" netdev "$(val source state)"
wds up 1 09000 900 1000
run 1
check "leading zero -> netdev" netdev "$(val source state)"
wds up 1 9000 900 1000
echo "qmi_x='a b'" >> "$T/run/qmi.env"
run 1
check "bad line -> netdev" netdev "$(val source state)"
rm -f "$T/uptime"
wds up 1 9000 900 1000
run 1
check "no uptime -> netdev" netdev "$(val source state)"
echo "1000.42 1800.00" > "$T/uptime"
rm -f "$T/run/qmi.env"
run 1
check "no sidecar -> netdev" netdev "$(val source state)"
check "fallbacks rx kept" 2600 "$(val rx_bytes state)"
# 18. WDS counter drop (new data call / SSR): the cur < prev path
wds up 1 8000 800 1000
run 1
check "wds again" wds "$(val source state)"
wds up 1 8400 850 1000
run 1
check "wds pre-drop rx" 3000 "$(val rx_bytes state)"
wds up 1 300 10 1000
run 1
check "wds drop rx" 3300 "$(val rx_bytes state)"
check "wds drop tx" 190 "$(val tx_bytes state)"
check "wds drop resets" 1 "$(val iface_resets state)"
check "wds drop source" wds "$(val source state)"
# 19. reboot on WDS: new boot_id adds cur (bytes of the new call)
echo "b-3" > "$T/boot_id"
wds up 1 4000 400 20
echo "25.10 40.00" > "$T/uptime"
run 0
check "wds reboot rx" 7300 "$(val rx_bytes state)"
check "wds reboot tx" 590 "$(val tx_bytes state)"
echo "1000.42 1800.00" > "$T/uptime"
# 20. old state without "source" loads as netdev
OLD='{"schema":1,"rx_bytes":500,"tx_bytes":50,"since":1792420000,"updated":1792420000,"iface":"rmnet_ipa0","iface_present":true,"iface_resets":0,"boot_id":"b-3","prev_rx":1000,"prev_tx":100}'
echo "$OLD" > "$T/state/data_used.json"
rm -f "$T/run/qmi.env"
setc 1200 130
run 0
check "old state loads rx" 700 "$(val rx_bytes state)"
check "old state loads tx" 80 "$(val tx_bytes state)"
check "old state source" netdev "$(val source state)"
echo "$OLD" > "$T/state/data_used.json"
wds up 1 999999 99999 1000
run 0
check "old state + wds no delta" 500 "$(val rx_bytes state)"
check "old state + wds source" wds "$(val source state)"
check "cgi source expr" wds "$(jq -r 'if .source == "wds" then "wds" else "netdev" end' "$T/run/data_used.json")"
check "cgi source default" netdev "$(echo "$OLD" | jq -r 'if .source == "wds" then "wds" else "netdev" end')"

# =============================================================================
# Default-route auto-detect (DU_IFACE empty), fake /proc/net/route
# =============================================================================
DU_IFACE=""
mkdir -p "$T/sys/rmnet_mhi0.1/statistics" "$T/sys/rmnet_mhi0/statistics" "$T/sys/br-lan/statistics"
TAB=$(printf '\t')
route() { printf 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n%s\t00000000\t01A5CE0A\t0003\t0\t0\t0\t00000000\t0\t0\t0\n' "$1" > "$T/route"; }
setif() { echo "$2" > "$T/sys/$1/statistics/rx_bytes"; echo "$3" > "$T/sys/$1/statistics/tx_bytes"; }
rm -f "$T/state/data_used.json" "$T/run/qmi.env"
echo "b-9" > "$T/boot_id"
_NOW=1792500000
# 21. the measured board: rmnet_ipa0 absent, default route on rmnet_mhi0.1, parent
#     rmnet_mhi0 carries the same bytes and must not be summed
rm -f "$T/sys/rmnet_ipa0/statistics/rx_bytes" "$T/sys/rmnet_ipa0/statistics/tx_bytes"
route rmnet_mhi0.1
setif rmnet_mhi0.1 1000 100
setif rmnet_mhi0 1000 100
run 0
check "auto: baseline" 0 "$(val rx_bytes state)"
check "auto: present" true "$(val iface_present run)"
check "auto: iface recorded" rmnet_mhi0.1 "$(val iface state)"
setif rmnet_mhi0.1 1600 140
setif rmnet_mhi0 1600 140
run 1
check "auto: delta rx (not doubled)" 600 "$(val rx_bytes state)"
check "auto: delta tx" 40 "$(val tx_bytes state)"
check "auto: source netdev" netdev "$(val source state)"
# 22. interface change: re-baseline, nothing added, no reset counted
route br-lan
setif br-lan 5000000 5000000
run 1
check "iface change: no delta rx" 600 "$(val rx_bytes state)"
check "iface change: no reset" 0 "$(val iface_resets state)"
check "iface change: iface" br-lan "$(val iface state)"
check "iface change: prev" 5000000 "$(val prev_rx state)"
setif br-lan 5000900 5000050
run 1
check "after change: deltas resume rx" 1500 "$(val rx_bytes state)"
check "after change: deltas resume tx" 90 "$(val tx_bytes state)"
# 23. same interface comes back after a data-call restart: counter restarted at 0
route rmnet_mhi0.1
setif rmnet_mhi0.1 300 30
run 1
check "back on mhi: re-baseline (other iface)" 1500 "$(val rx_bytes state)"
setif rmnet_mhi0.1 100 10
run 1
check "counter backwards: restart adds cur" 1600 "$(val rx_bytes state)"
check "counter backwards: reset counted" 1 "$(val iface_resets state)"
# 24. no default route: state kept, iface_present false
: > "$T/route"
run 1
check "no route: totals kept" 1600 "$(val rx_bytes state)"
check "no route: not present" false "$(val iface_present run)"
# 25. override wins over the route
route rmnet_mhi0.1
DU_IFACE=br-lan
setif br-lan 5001000 5000060
run 1
check "override: uses the forced iface" br-lan "$(val iface state)"
DU_IFACE=""
# 26. a pre-fix state file (iface rmnet_ipa0, stuck at 0) re-baselines on upgrade
OLD='{"schema":1,"rx_bytes":0,"tx_bytes":0,"since":1792400000,"updated":1792400000,"iface":"rmnet_ipa0","source":"netdev","iface_present":false,"iface_resets":0,"boot_id":"b-9","prev_rx":0,"prev_tx":0}'
echo "$OLD" > "$T/state/data_used.json"
setif rmnet_mhi0.1 7777777 777777
run 0
check "pre-fix file: nothing added" 0 "$(val rx_bytes state)"
check "pre-fix file: now on the route iface" rmnet_mhi0.1 "$(val iface state)"
setif rmnet_mhi0.1 7778777 777877
run 1
check "pre-fix file: counts from here" 1000 "$(val rx_bytes state)"
# 27. 64-bit counters on the auto path
rm -f "$T/state/data_used.json"
setif rmnet_mhi0.1 9000000000000 1
run 0
setif rmnet_mhi0.1 9000000012345 1
run 1
check "auto: 64-bit delta" 12345 "$(val rx_bytes state)"
# 28. corrupt iface field in the state file -> start fresh (counts nothing wrong)
echo '{"schema":1,"rx_bytes":5,"tx_bytes":5,"since":1,"iface":"a b;c","prev_rx":1,"prev_tx":1}' > "$T/state/data_used.json"
run 0
check "corrupt iface: restarted from zero" 0 "$(val rx_bytes state)"

# =============================================================================
# Daily buckets (router-local date), clock gate, rollover, 400-day cap
# =============================================================================
DU_IFACE=rmnet_ipa0
setc() { echo "$1" > "$T/sys/rmnet_ipa0/statistics/rx_bytes"; echo "$2" > "$T/sys/rmnet_ipa0/statistics/tx_bytes"; }
dj() { jq -r ".$1" "$T/state/data_used.json"; }
daily() { cat "$T/state/data_used_daily.txt" 2>/dev/null; }
rm -f "$T/state/data_used.json" "$T/state/data_used_daily.txt" "$T/run/qmi.env"
echo "b-20" > "$T/boot_id"
DU_TZ_OFFSET=0
# 29. an unsynced clock buckets nothing, but the total still counts
clock_trusted() { return 1; }
_NOW=1795953600
setc 1000 100
run 0
setc 1500 150
run 0
check "gate: total still counts" 500 "$(dj rx_bytes)"
check "gate: no day opened" "" "$(dj day)"
unset -f clock_trusted
# 30. trusted: bytes go to today's bucket (UTC+0 -> 2026-11-29)
setc 2000 200
run 0
check "bucket: day" 2026-11-29 "$(dj day)"
check "bucket: first sample after the gate adds its delta" 500 "$(dj day_rx)"
setc 2300 260
_NOW=1795953660
run 0
check "bucket: accumulates rx" 800 "$(dj day_rx)"
check "bucket: accumulates tx" 110 "$(dj day_tx)"
check "bucket: total unchanged semantics" 1300 "$(dj rx_bytes)"
check "bucket: mirror carries the day" 2026-11-29 "$(jq -r .day "$T/run/data_used.json")"
check "bucket: nothing closed yet" "" "$(daily)"
# 31. the bucket survives a poller restart (state file)
setc 2400 270
run 0
check "bucket: restart continues" 900 "$(dj day_rx)"
# 32. local date: UTC+5 moves 20:00 UTC to 01:00 of the next day
rm -f "$T/state/data_used.json" "$T/state/data_used_daily.txt"
DU_TZ_OFFSET=18000
_NOW=1795982400
setc 100 10
run 0
check "tz: local date is the next day" 2026-11-30 "$(dj day)"
DU_TZ_OFFSET=-28800
rm -f "$T/state/data_used.json"
setc 100 10
run 0
check "tz: negative offset is the same day" 2026-11-29 "$(dj day)"
DU_TZ_OFFSET=0
# 33. rollover: the closed day is appended, the new day starts with the new bytes
rm -f "$T/state/data_used.json" "$T/state/data_used_daily.txt"
setc 1000 100
_NOW=1795953600
run 0
setc 1400 130
_NOW=1795996740
run 0
check "rollover: still on the first day" 2026-11-29 "$(dj day)"
setc 1900 140
_NOW=1795996860
run 0
check "rollover: new day" 2026-11-30 "$(dj day)"
check "rollover: new day carries only its own bytes rx" 500 "$(dj day_rx)"
check "rollover: new day tx" 10 "$(dj day_tx)"
check "rollover: closed line" "2026-11-29 400 30" "$(daily)"
check "rollover: one line" 1 "$(daily | wc -l | tr -d ' ')"
# 34. a date that goes backwards (clock stepped back) never closes the open day
setc 2000 150
_NOW=1795953600
run 0
check "backwards clock: day kept" 2026-11-30 "$(dj day)"
check "backwards clock: still one closed line" 1 "$(daily | wc -l | tr -d ' ')"
check "backwards clock: bytes still counted" 600 "$(dj day_rx)"
# 35. two days later (poller was off): the open day closes, gap days absent
setc 2100 160
_NOW=1796126400
run 0
check "gap: new day" 2026-12-01 "$(dj day)"
check "gap: closed lines" "2026-11-29 400 30
2026-11-30 600 20" "$(daily)"
# 36. closing the same date twice keeps the larger figures (crash replay)
echo '{"schema":1,"rx_bytes":9,"tx_bytes":9,"since":1,"updated":1,"iface":"rmnet_ipa0","source":"netdev","iface_present":true,"iface_resets":0,"boot_id":"b-20","prev_rx":2100,"prev_tx":160,"day":"2026-11-30","day_rx":10,"day_tx":5}' > "$T/state/data_used.json"
setc 2100 160
_NOW=1796126400
run 0
check "replay: larger rx kept" "2026-11-30 600 20" "$(daily | grep '^2026-11-30')"
check "replay: other lines intact" 1 "$(daily | grep -c '^2026-11-29')"
# 37. 400-day cap: 400 stored lines + 1 close = 400, the oldest falls off
rm -f "$T/state/data_used.json"
i=0; : > "$T/state/data_used_daily.txt"
while [ "$i" -lt 400 ]; do
    d=$((i + 1))
    printf '2025-%02d-%02d %s 1\n' $(( d / 28 % 12 + 1 )) $(( d % 28 + 1 )) "$d" >> "$T/state/data_used_daily.txt"
    i=$((i + 1))
done
# those dates are not unique/ordered; the cap is a line count, which is the point
setc 5000 50
_NOW=1795953600
run 0
setc 5100 60
_NOW=1795953660
run 0
setc 5200 70
_NOW=1796126400
run 0
check "cap: still 400 lines" 400 "$(daily | wc -l | tr -d ' ')"
check "cap: oldest dropped" 0 "$(daily | grep -c ' 1 1$')"
check "cap: newest is the closed day" "2026-11-29 100 10" "$(daily | tail -n 1)"
# 38. 1970 clock: no bucket even with a trusted-looking poller
rm -f "$T/state/data_used.json" "$T/state/data_used_daily.txt"
_NOW=5
setc 10 1
run 0
setc 20 2
run 0
check "1970: no day" "" "$(dj day)"
# 39. corrupt day fields drop the bucket only, never the totals
echo '{"schema":1,"rx_bytes":777,"tx_bytes":7,"since":1,"updated":1,"iface":"rmnet_ipa0","source":"netdev","iface_present":true,"iface_resets":0,"boot_id":"b-20","prev_rx":20,"prev_tx":2,"day":"garbage","day_rx":"x","day_tx":3}' > "$T/state/data_used.json"
_NOW=1795953600
setc 20 2
run 0
check "corrupt day: totals kept" 777 "$(dj rx_bytes)"
check "corrupt day: bucket restarted" 2026-11-29 "$(dj day)"
check "corrupt day: bucket empty" 0 "$(dj day_rx)"
# 40. the daily file is not written per sample: only the rollover touches it
rm -f "$T/state/data_used.json" "$T/state/data_used_daily.txt"
setc 100 1
_NOW=1795953600
run 0
n=0; k=0
while [ "$k" -lt 5 ]; do
    setc $((200 + k)) 1
    _NOW=$((1795953600 + 30 * (k + 1)))
    run 0
    [ -f "$T/state/data_used_daily.txt" ] && n=1
    k=$((k + 1))
done
check "daily file untouched inside one day" 0 "$n"

echo "fails=$fails"
[ "$fails" -eq 0 ]
