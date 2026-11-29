#!/bin/sh
# =============================================================================
# restarts_summary.sh - last restart + 7-day counts from boot_log.jsonl
# =============================================================================
# Backs system/restarts.sh. The poller appends one row per boot (see
# boot_log_try in qmanager_poller; schema also read by history_agg.sh):
#   {"boot_ts":1795692860,"last_alive_ts":1795692800,"down_sec":60,"cause":"restart"}
# causes: power_loss | restart | planned | unknown (anything else counts as unknown).
#
# The 7-day window is relative to NOW, so it is only meaningful once the wall
# clock is trusted. The gate mirrors qmanager_poller's clock_trusted(): the ntp
# hotplug marker, the stock dnsmasq "time is valid" file, or uptime >= 1800 s,
# AND a date past 2024-01-01. Until then the counts cover the LAST 50 ROWS by
# order and "clock_ok" is false.
#
# Overridable for tests: QM_BOOT_LOG, QM_NOW, QM_PROC, QM_CLOCK_MARK,
# QM_CLOCK_NTP_STATE.
#
# rs_json prints:
#   {"success":true,"last":{...}|null,"counts_7d":{"power_loss":n,"restart":n,
#    "planned":n,"unknown":n},"uptime_s":N,"clock_ok":bool}
# One awk pass over the file (plus `tail` only on the unsynced-clock path).
# =============================================================================

[ -n "$_RESTARTS_SUMMARY_LOADED" ] && return 0
_RESTARTS_SUMMARY_LOADED=1

RS_SANE_EPOCH=1704067200
RS_WINDOW_S=604800
RS_UNSYNCED_ROWS=50

rs_json() {
    local log
    local now
    local up
    local trusted
    local clock_ok
    local cutoff
    local out
    local last
    local c_pl
    local c_re
    local c_pn
    local c_un

    log="${QM_BOOT_LOG:-/usrdata/qmanager/boot_log.jsonl}"
    now="${QM_NOW:-$(date +%s)}"
    case "$now" in ''|*[!0-9]*) now=0 ;; esac
    up=0
    if [ -r "${QM_PROC:-/proc}/uptime" ]; then
        up=$(awk '{ printf "%d", $1 + 0; exit }' "${QM_PROC:-/proc}/uptime" 2>/dev/null)
    fi
    case "$up" in ''|*[!0-9]*) up=0 ;; esac

    trusted=0
    [ -f "${QM_CLOCK_MARK:-/tmp/qmanager_clock_synced}" ] && trusted=1
    [ -f "${QM_CLOCK_NTP_STATE:-/var/state/dnsmasqsec}" ] && trusted=1
    [ "$up" -ge 1800 ] && trusted=1
    clock_ok=false
    cutoff=0
    if [ "$trusted" = "1" ] && [ "$now" -gt "$RS_SANE_EPOCH" ]; then
        clock_ok=true
        cutoff=$(( now - RS_WINDOW_S ))
    fi

    out=""
    if [ -f "$log" ]; then
        if [ "$clock_ok" = "true" ]; then
            out=$(awk -v cut="$cutoff" "$RS_AWK" "$log" 2>/dev/null)
        else
            out=$(tail -n "$RS_UNSYNCED_ROWS" "$log" 2>/dev/null | awk -v cut=0 "$RS_AWK" 2>/dev/null)
        fi
    fi
    # awk prints: "<pl> <re> <pn> <un>" then the last row JSON (or "null")
    c_pl=0; c_re=0; c_pn=0; c_un=0
    last=null
    if [ -n "$out" ]; then
        set -- $(printf '%s\n' "$out" | sed -n '1p')
        c_pl="${1:-0}"; c_re="${2:-0}"; c_pn="${3:-0}"; c_un="${4:-0}"
        last=$(printf '%s\n' "$out" | sed -n '2p')
        [ -n "$last" ] || last=null
    fi
    printf '{"success":true,"last":%s,"counts_7d":{"power_loss":%s,"restart":%s,"planned":%s,"unknown":%s},"uptime_s":%s,"clock_ok":%s}\n' \
        "$last" "$c_pl" "$c_re" "$c_pn" "$c_un" "$up" "$clock_ok"
}

# Row parse: same field walk as history_agg.sh ha_restarts_json (strip braces and
# quotes, split on commas). BusyBox awk: no space between a function name and "(".
RS_AWK='
function nn(v) { return (v ~ /^[0-9]+$/) ? v : "null" }
{
    p = $0
    if (substr(p, 1, 1) != "{" || substr(p, length(p)) != "}") next
    gsub(/[{}"]/, "", p)
    n = split(p ",E", f, ",") - 1
    bt = ""; la = ""; ds = ""; ca = ""
    for (i = 1; i <= n; i++) {
        x = index(f[i], ":")
        if (x < 2) continue
        k = substr(f[i], 1, x - 1); v = substr(f[i], x + 1)
        if (k == "boot_ts") bt = v
        else if (k == "last_alive_ts") la = v
        else if (k == "down_sec") ds = v
        else if (k == "cause") ca = v
    }
    if (bt !~ /^[0-9]+$/) next
    if (ca != "power_loss" && ca != "restart" && ca != "planned") ca = "unknown"
    last = sprintf("{\"boot_ts\":%s,\"last_alive_ts\":%s,\"down_sec\":%s,\"cause\":\"%s\"}", bt, nn(la), nn(ds), ca)
    seen = 1
    if (bt + 0 >= cut + 0) c[ca]++
}
END {
    if (!seen) exit
    printf "%d %d %d %d\n%s\n", c["power_loss"], c["restart"], c["planned"], c["unknown"], last
}'
