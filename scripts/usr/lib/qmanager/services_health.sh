#!/bin/sh
# =============================================================================
# services_health.sh - health of optional services that EXIST on this box
# =============================================================================
# Backs system/services.sh. Generic on purpose: a service is listed only when
# its init script / binary exists, so the same code serves any QManager install
# (nanoproxy and prx-tunnel are unit-specific add-ons; most boxes list only
# smartdns, the Video Optimizer redirect engine and the data call).
#
# Everything is read from procfs and one `ubus call service list` per procd
# service: no netstat/ss, no jq, no per-process forks. A full run is two awk
# scans of /proc/net/{tcp,tcp6,udp,udp6}, one awk scan of /proc/*/cmdline, one
# awk over /proc/net/route, two ubus calls and five `uci -q get`.
#
# States: ok | down | off | unknown
#   ok       the service runs AND its listener / connection is observed
#   down     it should be up (installed, enabled) but is not
#   off      installed but switched off by the operator (smartdns, video optimizer)
#   unknown  the evidence itself is unreadable (procfs table missing)
#
# Port hex values are computed with printf '%04X' from the decimal port, never
# typed by hand (18080 is 46A0, not 469C).
#
# Overridable for tests (default in brackets):
#   QM_INITD [/etc/init.d]  QM_TPWS_BIN [/usr/bin/tpws]  QM_PROC [/proc]
#   QM_NANOPROXY_PORT [18080]  QM_TPWS_PORT [12443]  QM_SMARTDNS_PORT [5353]
#   QM_NET_HEALTH_JSON [/var/run/qmanager/net_health.json]
#   `ubus` and `uci` are looked up on PATH.
#
# Output: svh_json prints {"success":true,"services":[{"id":..,"state":..,"detail":..}]}
# =============================================================================

[ -n "$_SERVICES_HEALTH_LOADED" ] && return 0
_SERVICES_HEALTH_LOADED=1

# svh_hex_port DECIMAL -> 4-digit upper-case hex (what /proc/net/* prints)
svh_hex_port() {
    printf '%04X' "$1" 2>/dev/null
}

# svh_procd_info NAME
# Sets SVH_RUNNING (1|0), SVH_HOST and SVH_PORT (ssh target parsed from the
# instance command line: the argv element containing '@', and the number after
# -p). Parses the raw `ubus call service list` text, which is a stable
# blobmsg dump, instead of jsonfilter wildcards: both pretty and compact forms
# work and nothing depends on a jsonfilter feature level.
svh_procd_info() {
    local out
    SVH_RUNNING=0
    SVH_HOST=""
    SVH_PORT=""
    out=$(ubus call service list "{\"name\":\"$1\"}" 2>/dev/null | awk '
        { s = s $0 " " }
        END {
            running = (s ~ /"running": *true/) ? 1 : 0
            host = ""; port = ""
            i = index(s, "\"command\"")
            if (i) {
                t = substr(s, i)
                j = index(t, "["); k = index(t, "]")
                if (j && k > j) {
                    t = substr(t, j + 1, k - j - 1)
                    prev = ""
                    while (match(t, /"[^"]*"/)) {
                        a = substr(t, RSTART + 1, RLENGTH - 2)
                        t = substr(t, RSTART + RLENGTH)
                        if (host == "" && index(a, "@") > 0) {
                            host = a
                            sub(/^.*@/, "", host)
                            gsub(/[^A-Za-z0-9._:-]/, "", host)
                        }
                        if (prev == "-p" && a ~ /^[0-9]+$/) port = a
                        prev = a
                    }
                }
            }
            printf "%d %s %s", running, (host == "" ? "-" : host), (port == "" ? "-" : port)
        }')
    set -- $out
    [ "${1:-0}" = "1" ] && SVH_RUNNING=1
    [ -n "${2:-}" ] && [ "$2" != "-" ] && SVH_HOST="$2"
    [ -n "${3:-}" ] && [ "$3" != "-" ] && SVH_PORT="$3"
    return 0
}

# svh_tcp_scan NANO_HEX TPWS_HEX RPORT_HEX HOST
# Sets SVH_TCP_NANO / SVH_TCP_TPWS / SVH_TCP_TUN (1|0) from one awk pass over
# tcp and tcp6, or SVH_TCP_OK=0 when neither table is readable.
#   NANO  LISTEN (0A, or 8A as tpws shows on some kernels) on loopback/wildcard
#         at NANO_HEX
#   TPWS  LISTEN on any address at TPWS_HEX
#   TUN   ESTABLISHED (01) with remote port RPORT_HEX, and, when HOST is a
#         dotted IPv4, a remote address equal to it (a hostname cannot be
#         compared to a socket address without a lookup, so any connection to
#         that port counts)
svh_tcp_scan() {
    local f
    local files
    local out
    files=""
    for f in "${QM_PROC:-/proc}/net/tcp" "${QM_PROC:-/proc}/net/tcp6"; do
        [ -r "$f" ] && files="$files $f"
    done
    SVH_TCP_OK=0
    SVH_TCP_NANO=0
    SVH_TCP_TPWS=0
    SVH_TCP_TUN=0
    [ -n "$files" ] || return 0
    # shellcheck disable=SC2086
    out=$(awk -v lp="$1" -v tp="$2" -v rp="$3" -v host="$4" '
        function loop(a) {
            return a == "0100007F" || a == "00000000" ||
                   a == "00000000000000000000000000000000" ||
                   a == "00000000000000000000000001000000" ||
                   a == "0000000000000000FFFF00000100007F"
        }
        BEGIN {
            ra = ""
            if (host ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) {
                split(host, q, ".")
                ra = sprintf("%02X%02X%02X%02X", q[4], q[3], q[2], q[1])
            }
        }
        $1 ~ /:$/ {
            i = index($2, ":"); la = substr($2, 1, i - 1); lport = substr($2, i + 1)
            j = index($3, ":"); rad = substr($3, 1, j - 1); rport = substr($3, j + 1)
            st = $4
            if ((st == "0A" || st == "8A") && lport == lp && loop(la)) nano = 1
            if ((st == "0A" || st == "8A") && lport == tp) tpws = 1
            if (st == "01" && rp != "" && rport == rp) {
                if (length(rad) == 32 && substr(rad, 1, 24) == "0000000000000000FFFF0000") rad = substr(rad, 25)
                if (ra == "" || rad == ra) tun = 1
            }
        }
        END { printf "%d %d %d", nano + 0, tpws + 0, tun + 0 }' $files 2>/dev/null)
    set -- $out
    [ -n "${3:-}" ] || return 0
    SVH_TCP_OK=1
    SVH_TCP_NANO="$1"
    SVH_TCP_TPWS="$2"
    SVH_TCP_TUN="$3"
    return 0
}

# svh_udp_listen PORT_HEX -> 0 when a UDP socket is bound (state 07) to it.
# Sets SVH_UDP_OK=0 when neither udp table is readable.
svh_udp_listen() {
    local f
    local files
    files=""
    for f in "${QM_PROC:-/proc}/net/udp" "${QM_PROC:-/proc}/net/udp6"; do
        [ -r "$f" ] && files="$files $f"
    done
    SVH_UDP_OK=0
    [ -n "$files" ] || return 1
    SVH_UDP_OK=1
    # shellcheck disable=SC2086
    awk -v p="$1" '
        $1 ~ /:$/ && $4 == "07" {
            i = index($2, ":")
            if (substr($2, i + 1) == p) f = 1
        }
        END { exit (f ? 0 : 1) }' $files 2>/dev/null
}

# svh_cm_running -> 0 when a quectel-CM process exists. argv elements are split
# onto lines (NUL -> newline) and matched whole, so a process that merely
# MENTIONS the name in a longer argument (this scan's own awk program, a
# `grep quectel-CM`) does not count.
svh_cm_running() {
    cat "${QM_PROC:-/proc}"/[0-9]*/cmdline 2>/dev/null | tr '\0' '\n' | awk '
        $0 ~ "(^|/)quectel-CM$" { f = 1 }
        END { exit (f ? 0 : 1) }'
}

# svh_default_iface -> prints the default-route interface, rc 1 when none.
# /proc/net/route: Destination 00000000 with RTF_UP (flags bit 0, i.e. an odd
# last hex digit) and a zero mask.
svh_default_iface() {
    local r
    r="${QM_PROC:-/proc}/net/route"
    [ -r "$r" ] || return 1
    awk '
        NR > 1 && $2 == "00000000" && $8 == "00000000" {
            d = substr($4, length($4))
            if (d ~ /[13579BDFbdf]/) { print $1; f = 1; exit }
        }
        END { exit (f ? 0 : 1) }' "$r" 2>/dev/null
}

# svh_nh_state -> SVH_NH_STATE (ok|down|unknown) and SVH_NH_DETAIL from
# net_health's one-line state JSON; freshness is its "mono" against
# /proc/uptime (both seconds since boot), so no date/stat fork is needed.
svh_nh_state() {
    local line
    local up
    local m
    SVH_NH_STATE=down
    SVH_NH_DETAIL=""
    line=""
    up=""
    read -r line 2>/dev/null < "${QM_NET_HEALTH_JSON:-/var/run/qmanager/net_health.json}"
    read -r up m 2>/dev/null < "${QM_PROC:-/proc}/uptime"
    up="${up%%.*}"
    case "$up" in ''|*[!0-9]*) SVH_NH_STATE=unknown; return 0 ;; esac
    m="${line#*\"mono\":}"
    [ "$m" = "$line" ] && return 0
    m="${m%%[,\}]*}"
    case "$m" in ''|*[!0-9]*) return 0 ;; esac
    [ $((up - m)) -lt 180 ] || return 0
    SVH_NH_STATE=ok
    case "$line" in
        *'"failover":1'*) SVH_NH_DETAIL=failover ;;
        *'"dry_run":1'*) SVH_NH_DETAIL=dry_run ;;
    esac
    return 0
}

# _svh_add ID STATE DETAIL -> appends one entry to SVH_ITEMS
_svh_add() {
    local d
    d="$3"
    # Details are host/port/interface words; strip anything else (no fork when clean).
    case "$d" in
        *[!A-Za-z0-9._:@\ -]*) d=$(printf '%s' "$d" | sed 's/[^A-Za-z0-9._:@ -]//g') ;;
    esac
    if [ -n "$SVH_ITEMS" ]; then SVH_ITEMS="$SVH_ITEMS,"; fi
    SVH_ITEMS="${SVH_ITEMS}{\"id\":\"$1\",\"state\":\"$2\",\"detail\":\"$d\"}"
}

svh_json() {
    local initd
    local nano_port
    local tpws_port
    local dns_port
    local nano_hex
    local tpws_hex
    local dns_hex
    local rport
    local rport_hex
    local want_tcp
    local v
    local iface
    local state
    local detail
    local engine
    local masq

    initd="${QM_INITD:-/etc/init.d}"
    nano_port="${QM_NANOPROXY_PORT:-18080}"
    tpws_port="${QM_TPWS_PORT:-12443}"
    dns_port="${QM_SMARTDNS_PORT:-5353}"
    nano_hex=$(svh_hex_port "$nano_port")
    tpws_hex=$(svh_hex_port "$tpws_port")
    dns_hex=$(svh_hex_port "$dns_port")
    SVH_ITEMS=""

    # Procd state first: the tunnel's target host feeds the one tcp scan.
    SVH_NANO_RUN=0
    if [ -e "$initd/nanoproxy" ]; then
        svh_procd_info nanoproxy
        SVH_NANO_RUN="$SVH_RUNNING"
    fi
    SVH_TUN_RUN=0
    SVH_TUN_HOST=""
    rport=22
    if [ -e "$initd/prx-tunnel" ]; then
        svh_procd_info prx-tunnel
        SVH_TUN_RUN="$SVH_RUNNING"
        SVH_TUN_HOST="$SVH_HOST"
        [ -n "$SVH_PORT" ] && rport="$SVH_PORT"
    fi
    rport_hex=$(svh_hex_port "$rport")

    want_tcp=0
    [ -e "$initd/nanoproxy" ] && want_tcp=1
    [ -e "$initd/prx-tunnel" ] && want_tcp=1
    [ -x "${QM_TPWS_BIN:-/usr/bin/tpws}" ] && want_tcp=1
    SVH_TCP_OK=0
    SVH_TCP_NANO=0
    SVH_TCP_TPWS=0
    SVH_TCP_TUN=0
    [ "$want_tcp" = "1" ] && svh_tcp_scan "$nano_hex" "$tpws_hex" "$rport_hex" "$SVH_TUN_HOST"

    # --- nanoproxy: running AND listening on loopback ---
    if [ -e "$initd/nanoproxy" ]; then
        if [ "$SVH_TCP_OK" != "1" ]; then state=unknown
        elif [ "$SVH_NANO_RUN" = "1" ] && [ "$SVH_TCP_NANO" = "1" ]; then state=ok
        else state=down; fi
        _svh_add nanoproxy "$state" "$nano_port"
    fi

    # --- prx-tunnel: running AND an established ssh connection to the target ---
    if [ -e "$initd/prx-tunnel" ]; then
        if [ "$SVH_TCP_OK" != "1" ]; then state=unknown
        elif [ "$SVH_TUN_RUN" = "1" ] && [ "$SVH_TCP_TUN" = "1" ]; then state=ok
        else state=down; fi
        _svh_add prx_tunnel "$state" "$SVH_TUN_HOST"
    fi

    # --- smartdns: UCI switch + UDP listener ---
    if [ -e "$initd/smartdns-qm" ]; then
        v=$(uci -q get quecmanager.smartdns.enabled 2>/dev/null)
        if [ "$v" != "1" ]; then
            state=off
        elif svh_udp_listen "$dns_hex"; then
            state=ok
        elif [ "$SVH_UDP_OK" = "0" ]; then
            state=unknown
        else
            state=down
        fi
        _svh_add smartdns "$state" "$dns_port"
    fi

    # --- Video Optimizer, redirect engine (tpws): off unless enabled with the
    # tpws engine (Masquerade forces nfqws); then the listener is the proof,
    # the same fact dpi_helper.sh's dpi_engine_status() reads. ---
    if [ -x "${QM_TPWS_BIN:-/usr/bin/tpws}" ]; then
        v=$(uci -q get quecmanager.video_optimizer.enabled 2>/dev/null)
        engine=$(uci -q get quecmanager.video_optimizer.engine 2>/dev/null)
        masq=$(uci -q get quecmanager.traffic_masquerade.enabled 2>/dev/null)
        if [ "$v" != "1" ] || [ "$masq" = "1" ] || { [ -n "$engine" ] && [ "$engine" != "tpws" ]; }; then
            state=off
        elif [ "$SVH_TCP_OK" != "1" ]; then
            state=unknown
        elif [ "$SVH_TCP_TPWS" = "1" ]; then
            state=ok
        else
            state=down
        fi
        _svh_add video_optimizer "$state" "tpws"
    fi

    # --- net-health watchdog: its state file must be fresh (< 180 s, it ticks
    # every 60 s). Read with the shell, no fork. detail: failover | dry_run | "". ---
    if [ -e "$initd/net-health" ]; then
        v=$(uci -q get quecmanager.net_health.enabled 2>/dev/null)
        state=down
        detail=""
        if [ "$v" = "0" ]; then
            state=off
        else
            svh_nh_state
            state="$SVH_NH_STATE"
            detail="$SVH_NH_DETAIL"
        fi
        _svh_add net_health "$state" "$detail"
    fi

    # --- data call: quectel-CM present and a default route ---
    iface=$(svh_default_iface)
    if svh_cm_running; then
        if [ -n "$iface" ]; then state=ok; detail="$iface"; else state=down; detail="no_route"; fi
    else
        state=down
        detail="no_cm"
    fi
    _svh_add data_call "$state" "$detail"

    printf '{"success":true,"services":[%s]}\n' "$SVH_ITEMS"
}
