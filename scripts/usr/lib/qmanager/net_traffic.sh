#!/bin/sh
# =============================================================================
# net_traffic.sh - default-route interface + live WAN rate (dashboard v4, C1)
# =============================================================================
# Sourced by qmanager_poller and data_used.sh. Builtins only: no fork per call.
#
#   nt_default_iface   _NT_IF = the interface of the first UP default route in
#                      /proc/net/route (destination 0.0.0.0 AND mask 0.0.0.0),
#                      "" when there is none. A VPN's 0.0.0.0/1 + 128.0.0.0/1
#                      pair has a non-zero mask and is not a default route.
#   nt_tick            once per poller cycle: sample that interface's byte
#                      counters and publish the rate in the tr_* globals.
#
# WHY ONE INTERFACE: on this board the default route is rmnet_mhi0.1 and its
# parent rmnet_mhi0 carries the SAME bytes. Summing interfaces double counts, so
# the rate is the default-route interface alone.
#
# Rate = (counter now - counter before) * 8 / (uptime now - uptime before). The
# interval comes from /proc/uptime in centiseconds, never from the nominal cycle
# period (a cycle can overrun, and a scan early-return still reaches nt_tick).
#
# Published globals (JSON tokens, composed by qmanager_poller):
#   tr_iface      name, "" while unknown
#   tr_rx_bps     download, integer bits/s, or null
#   tr_tx_bps     upload, integer bits/s, or null
#   tr_interval   seconds the rate was measured over, one decimal, or null
#   tr_ts         epoch of the sample, or null
#
# Skips (nothing is added or guessed):
#   first sample / interface changed / no default route   baseline, rates null
#   a counter went backwards (data call restart, SSR)     re-baseline, rates null
#   under 0.5 s since the baseline                        keep the last rates,
#                                                         the baseline stays put
# Counters are 64-bit on this board (aarch64 sysfs); no 32-bit wrap is invented.
# =============================================================================

[ -n "${_QM_NET_TRAFFIC_LOADED:-}" ] && return 0
_QM_NET_TRAFFIC_LOADED=1

# Overridable for tools/net-traffic-test.
: "${NT_ROUTE_FILE:=/proc/net/route}"
: "${NT_SYS_DIR:=/sys/class/net}"
: "${NT_UPTIME_FILE:=/proc/uptime}"
# Minimum measurement window, centiseconds (0.5 s).
: "${NT_MIN_CS:=50}"

_NT_IF=""
_NT_PREV_IF=""
_NT_PREV_RX=0
_NT_PREV_TX=0
_NT_PREV_CS=0
_NT_UPCS=0

tr_iface=""
tr_rx_bps=null
tr_tx_bps=null
tr_interval=null
tr_ts=null

# nt_default_iface: _NT_IF = default-route interface, or "".
nt_default_iface() {
    local _nd_if
    local _nd_dst
    local _nd_gw
    local _nd_fl
    local _nd_ref
    local _nd_use
    local _nd_met
    local _nd_mask
    local _nd_rest
    _NT_IF=""
    {
        while read -r _nd_if _nd_dst _nd_gw _nd_fl _nd_ref _nd_use _nd_met _nd_mask _nd_rest; do
            [ "$_nd_dst" = "00000000" ] || continue
            [ "$_nd_mask" = "00000000" ] || continue
            # RTF_UP is bit 0: the last hex digit of the flags is odd.
            case "$_nd_fl" in
                *[13579BbDdFf]) ;;
                *) continue ;;
            esac
            case "$_nd_if" in
                ''|*[!A-Za-z0-9_.-]*) continue ;;
            esac
            _NT_IF="$_nd_if"
            break
        done < "$NT_ROUTE_FILE"
    } 2>/dev/null
}

# _nt_upcs: _NT_UPCS = /proc/uptime in centiseconds, 0 when unreadable.
_nt_upcs() {
    local _nu_u
    local _nu_rest
    local _nu_i
    local _nu_f
    _nu_u=""
    _NT_UPCS=0
    { read -r _nu_u _nu_rest < "$NT_UPTIME_FILE"; } 2>/dev/null
    _nu_i="${_nu_u%%.*}"
    _nu_f="${_nu_u#*.}"
    [ "$_nu_f" = "$_nu_u" ] && _nu_f=0
    # Two fraction digits, leading zero stripped so ash never reads "08" as octal.
    _nu_f="${_nu_f%"${_nu_f#??}"}"
    _nu_f="${_nu_f#0}"
    case "$_nu_i" in ''|*[!0-9]*|0?*|???????????*) return 0 ;; esac
    case "$_nu_f" in ''|*[!0-9]*) _nu_f=0 ;; esac
    _NT_UPCS=$((_nu_i * 100 + _nu_f))
}

# _nt_rebase: forget the rates (all null) and keep the counters as the new baseline.
_nt_rebase() {
    _NT_PREV_RX="$1"
    _NT_PREV_TX="$2"
    _NT_PREV_CS="$3"
    tr_rx_bps=null
    tr_tx_bps=null
    tr_interval=null
}

# nt_tick: one sample, once per poller cycle.
nt_tick() {
    local _nt_rx
    local _nt_tx
    local _nt_dcs
    local _nt_s
    local _nt_d
    nt_default_iface
    _nt_upcs
    if [ -z "$_NT_IF" ] || [ "$_NT_UPCS" -le 0 ]; then
        # No WAN route (or no clock to measure against): nothing to report.
        tr_iface=""
        tr_rx_bps=null
        tr_tx_bps=null
        tr_interval=null
        tr_ts=null
        _NT_PREV_IF=""
        return 0
    fi
    _nt_rx=""
    _nt_tx=""
    { read -r _nt_rx < "$NT_SYS_DIR/$_NT_IF/statistics/rx_bytes"; } 2>/dev/null
    { read -r _nt_tx < "$NT_SYS_DIR/$_NT_IF/statistics/tx_bytes"; } 2>/dev/null
    # Digits only, no leading zero (ash reads 08 as bad octal), <= 18 digits.
    case "$_nt_rx" in ''|*[!0-9]*|0?*|???????????????????*) _NT_PREV_IF=""; tr_iface="$_NT_IF"; tr_rx_bps=null; tr_tx_bps=null; tr_interval=null; return 0 ;; esac
    case "$_nt_tx" in ''|*[!0-9]*|0?*|???????????????????*) _NT_PREV_IF=""; tr_iface="$_NT_IF"; tr_rx_bps=null; tr_tx_bps=null; tr_interval=null; return 0 ;; esac

    tr_iface="$_NT_IF"
    case "${_NOW:-}" in ''|*[!0-9]*) tr_ts=null ;; *) tr_ts="$_NOW" ;; esac

    if [ "$_NT_IF" != "$_NT_PREV_IF" ]; then
        # First sample, or the default route moved: a counter of another
        # interface is not comparable.
        _NT_PREV_IF="$_NT_IF"
        _nt_rebase "$_nt_rx" "$_nt_tx" "$_NT_UPCS"
        return 0
    fi

    if [ "$_nt_rx" -lt "$_NT_PREV_RX" ] || [ "$_nt_tx" -lt "$_NT_PREV_TX" ] \
        || [ "$_NT_UPCS" -lt "$_NT_PREV_CS" ]; then
        _nt_rebase "$_nt_rx" "$_nt_tx" "$_NT_UPCS"
        return 0
    fi

    _nt_dcs=$((_NT_UPCS - _NT_PREV_CS))
    # Too soon: keep the last published rates and let the window grow.
    [ "$_nt_dcs" -ge "$NT_MIN_CS" ] || return 0

    tr_rx_bps=$(( (_nt_rx - _NT_PREV_RX) * 800 / _nt_dcs ))
    tr_tx_bps=$(( (_nt_tx - _NT_PREV_TX) * 800 / _nt_dcs ))
    _nt_s=$((_nt_dcs / 100))
    _nt_d=$(( (_nt_dcs % 100) / 10 ))
    tr_interval="${_nt_s}.${_nt_d}"
    _NT_PREV_RX="$_nt_rx"
    _NT_PREV_TX="$_nt_tx"
    _NT_PREV_CS="$_NT_UPCS"
    return 0
}
