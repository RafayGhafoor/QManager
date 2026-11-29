#!/bin/sh
# net-traffic-test.sh - dev-only test of scripts/usr/lib/qmanager/net_traffic.sh
# (default-route detection and the live rate). Fake /proc/net/route, sysfs and
# /proc/uptime in a scratch dir; touches nothing else.
#   usage: sh net-traffic-test.sh /path/to/net_traffic.sh
LIB="${1:?path to net_traffic.sh}"
T="${TMPDIR:-/tmp}/nt_test.$$"
rm -rf "$T"
mkdir -p "$T/sys/rmnet_mhi0.1/statistics" "$T/sys/rmnet_mhi0/statistics" "$T/sys/br-lan/statistics"
trap 'rm -rf "$T"' EXIT

NT_ROUTE_FILE="$T/route"
NT_SYS_DIR="$T/sys"
NT_UPTIME_FILE="$T/uptime"
_NOW=1795800000
fails=0
check() { # name expected actual
    if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: want '$2' got '$3'"; fails=$((fails + 1)); fi
}
TAB=$(printf '\t')
hdr="Iface${TAB}Destination${TAB}Gateway${TAB}Flags${TAB}RefCnt${TAB}Use${TAB}Metric${TAB}Mask${TAB}MTU${TAB}Window${TAB}IRTT"
route() { # iface dest gw flags metric mask
    printf '%s\t%s\t%s\t%s\t0\t0\t%s\t%s\t0\t0\t0\n' "$1" "$2" "$3" "$4" "$5" "$6"
}
ctr() { # iface rx tx
    echo "$2" > "$T/sys/$1/statistics/rx_bytes"
    echo "$3" > "$T/sys/$1/statistics/tx_bytes"
}
up() { echo "$1 0.00" > "$T/uptime"; }
fresh() { unset _QM_NET_TRAFFIC_LOADED; . "$LIB"; }

fresh

# --- default-route detection ---------------------------------------------------
# The measured board: default on rmnet_mhi0.1, LAN and a link-local route.
{
    echo "$hdr"
    route rmnet_mhi0.1 00000000 01A5CE0A 0003 0 00000000
    route br-lan 0058A8C0 00000000 0001 0 00FFFFFF
    route rmnet_mhi0.1 00A5CE0A 00000000 0001 0 00FFFFFF
} > "$T/route"
nt_default_iface
check "default route iface" rmnet_mhi0.1 "$_NT_IF"

# first match wins
{
    echo "$hdr"
    route rmnet_mhi0.1 00000000 01A5CE0A 0003 0 00000000
    route eth1 00000000 0100A8C0 0003 10 00000000
} > "$T/route"
nt_default_iface
check "first default wins" rmnet_mhi0.1 "$_NT_IF"

# a route that is not UP is skipped (flags 0002 = gateway only)
{
    echo "$hdr"
    route eth1 00000000 0100A8C0 0002 0 00000000
    route rmnet_mhi0.1 00000000 01A5CE0A 0003 5 00000000
} > "$T/route"
nt_default_iface
check "down route skipped" rmnet_mhi0.1 "$_NT_IF"

# VPN-style half routes are not a default route (non-zero mask)
{
    echo "$hdr"
    route tun0 00000000 0100000A 0003 0 00000080
    route rmnet_mhi0.1 00000000 01A5CE0A 0003 5 00000000
} > "$T/route"
nt_default_iface
check "0/1 route skipped" rmnet_mhi0.1 "$_NT_IF"

# no default route
{
    echo "$hdr"
    route br-lan 0058A8C0 00000000 0001 0 00FFFFFF
} > "$T/route"
nt_default_iface
check "no default route" "" "$_NT_IF"

# hostile interface name is refused
{
    echo "$hdr"
    route 'a;b' 00000000 01A5CE0A 0003 0 00000000
} > "$T/route"
nt_default_iface
check "bad iface name" "" "$_NT_IF"

# missing / empty route file
rm -f "$T/route"
nt_default_iface
check "missing route file" "" "$_NT_IF"
: > "$T/route"
nt_default_iface
check "empty route file" "" "$_NT_IF"

# --- rate ------------------------------------------------------------------------
{
    echo "$hdr"
    route rmnet_mhi0.1 00000000 01A5CE0A 0003 0 00000000
} > "$T/route"
ctr rmnet_mhi0.1 1000000 200000
ctr rmnet_mhi0 1000000 200000
up 1000
nt_tick
check "first sample iface" rmnet_mhi0.1 "$tr_iface"
check "first sample rx null" null "$tr_rx_bps"
check "first sample tx null" null "$tr_tx_bps"
check "first sample interval null" null "$tr_interval"
check "first sample ts" 1795800000 "$tr_ts"

# +2.00 s, +250000 B rx (1 000 000 bit/s), +50000 B tx (200 000 bit/s)
ctr rmnet_mhi0.1 1250000 250000
ctr rmnet_mhi0 9999999999 9999999999
up 1002
nt_tick
check "rx_bps" 1000000 "$tr_rx_bps"
check "tx_bps" 200000 "$tr_tx_bps"
check "interval 2.0" 2.0 "$tr_interval"

# the parent interface is never summed: rmnet_mhi0 moved a lot, rate unchanged
ctr rmnet_mhi0.1 1500000 300000
ctr rmnet_mhi0 99999999999 99999999999
up 1004
nt_tick
check "parent not summed rx" 1000000 "$tr_rx_bps"

# dt comes from uptime, not the nominal period: a 15.37 s window
ctr rmnet_mhi0.1 3000000 300000
up 1019.37
nt_tick
# 1 500 000 B * 8 / 15.37 s = 780 741 (integer division)
check "dt from uptime rx" 780741 "$tr_rx_bps"
check "dt from uptime tx" 0 "$tr_tx_bps"
check "dt interval 15.3" 15.3 "$tr_interval"

# window under 0.5 s: keep the last rates, baseline stays
ctr rmnet_mhi0.1 9000000 900000
up 1019.60
nt_tick
check "short window keeps rx" 780741 "$tr_rx_bps"
check "short window keeps interval" 15.3 "$tr_interval"
# the next full window is measured from the ORIGINAL baseline (1019.37, 3000000)
up 1021.37
nt_tick
# 6 000 000 B * 8 / 2.00 s = 24 000 000
check "window grows from baseline" 24000000 "$tr_rx_bps"
check "grown interval" 2.0 "$tr_interval"

# counter went backwards (data call restart): re-baseline, rates null
ctr rmnet_mhi0.1 500 100
up 1023.37
nt_tick
check "backwards rx null" null "$tr_rx_bps"
check "backwards tx null" null "$tr_tx_bps"
check "backwards interval null" null "$tr_interval"
ctr rmnet_mhi0.1 250500 100
up 1025.37
nt_tick
check "after re-baseline rx" 1000000 "$tr_rx_bps"
check "after re-baseline tx" 0 "$tr_tx_bps"

# tx alone going backwards also re-baselines
ctr rmnet_mhi0.1 500500 50
up 1027.37
nt_tick
check "tx backwards null" null "$tr_rx_bps"

# interface change: re-baseline, no cross-interface delta
{
    echo "$hdr"
    route br-lan 00000000 0100A8C0 0003 0 00000000
} > "$T/route"
ctr br-lan 1 1
up 1029.37
nt_tick
check "iface change name" br-lan "$tr_iface"
check "iface change rx null" null "$tr_rx_bps"
ctr br-lan 125001 1
up 1031.37
nt_tick
check "new iface rate" 500000 "$tr_rx_bps"

# no default route: everything unknown
: > "$T/route"
up 1033.37
nt_tick
check "no route iface" "" "$tr_iface"
check "no route rx" null "$tr_rx_bps"
check "no route ts" null "$tr_ts"
# route back on the SAME interface after an outage: must re-baseline, not delta
{
    echo "$hdr"
    route br-lan 00000000 0100A8C0 0003 0 00000000
} > "$T/route"
ctr br-lan 99999999 1
up 1035.37
nt_tick
check "route back rebaselines" null "$tr_rx_bps"

# unreadable counters
echo abc > "$T/sys/br-lan/statistics/rx_bytes"
up 1037.37
nt_tick
check "garbage counter null" null "$tr_rx_bps"
ctr br-lan 100 100
up 1039.37
nt_tick
check "garbage then baseline" null "$tr_rx_bps"

# unreadable uptime: nothing to measure against
rm -f "$T/uptime"
ctr br-lan 1000100 100
nt_tick
check "no uptime rx null" null "$tr_rx_bps"
check "no uptime iface empty" "" "$tr_iface"

# 64-bit counters
{
    echo "$hdr"
    route rmnet_mhi0.1 00000000 01A5CE0A 0003 0 00000000
} > "$T/route"
fresh
ctr rmnet_mhi0.1 9000000000000 9000000000000
up 2000
nt_tick
ctr rmnet_mhi0.1 9000125000000 9000000000000
up 2001
nt_tick
check "64-bit rx_bps" 1000000000 "$tr_rx_bps"

# fork budget: both functions are builtins only (a `$(` or backtick in the code)
n=$(grep -v '^[[:space:]]*#' "$LIB" | grep -c '\$([^(]\|`')
check "no command substitution in lib" 0 "$n"

echo "fails=$fails"
[ "$fails" -eq 0 ]
