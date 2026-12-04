#!/bin/sh
# lan_block.sh — block chosen LAN devices (by MAC) from the internet.
#
# Sourced by: /usr/bin/qmanager_lan_block (CLI, fw3 include),
#             network/lan_clients.sh (CGI).
#
# SCOPE: internet only. A blocked device keeps its DHCP lease, can still use
# the router's own services (DNS, the web UI, SSH) and can still reach other
# LAN devices: LAN-to-LAN traffic is bridged and never enters iptables here
# (no br_netfilter: /proc/sys/net/bridge is absent, measured 2026-12-04).
#
# WHAT IT TOUCHES — IPv4 filter table only:
#   * a private chain QMANAGER_LAN_BLOCK: per blocked MAC, a TCP reset (instant
#     failure in browsers and apps) and an ICMP admin-prohibited reject for
#     everything else;
#   * a FORWARD jump `-i <lan>`: everything the device routes out;
#   * an INPUT jump `-i <lan> -m conntrack --ctstate DNAT`: connections the nat
#     table REDIRECTed to the router itself. The Video Optimizer's tpws engine
#     redirects LAN HTTP/HTTPS to a local proxy that then fetches from the
#     internet, so without this a blocked device would still reach every
#     hostlisted site. Matching on DNAT state (not tpws's port) holds whatever
#     port or rule order tpws uses; direct, non-redirected router access passes.
#   Both jumps must sit ABOVE their chain's RELATED,ESTABLISHED accept, or open
#   connections would survive the block; `sync` treats "below" as drift.
#   * a fw3 script include (firewall.qm_lan_block) that re-runs `sync` on every
#     firewall start/reload (fw3 flushes FORWARD/INPUT), which also makes the
#     block survive a reboot. Present only while at least one MAC is blocked.
#
# The list lives in uci: quecmanager.lan_block.mac (a list, lower-case).
#
# NOT covered: IPv6 (this unit has no IPv6 default route); traffic a device
# sends into the ipsec0 tunnel, whose fw ACCEPT is inserted above everything by
# another include (known-issues 50).
#
# Revert by hand:
#   uci -q delete quecmanager.lan_block; uci commit quecmanager
#   iptables -D FORWARD -i br-lan -j QMANAGER_LAN_BLOCK
#   iptables -D INPUT -i br-lan -m conntrack --ctstate DNAT -j QMANAGER_LAN_BLOCK
#   iptables -F QMANAGER_LAN_BLOCK; iptables -X QMANAGER_LAN_BLOCK
#   uci -q delete firewall.qm_lan_block; uci commit firewall

[ -n "$_LAN_BLOCK_LOADED" ] && return 0
_LAN_BLOCK_LOADED=1

LAN_BLOCK_CHAIN="QMANAGER_LAN_BLOCK"
LAN_BLOCK_INCLUDE="qm_lan_block"
LAN_BLOCK_INCLUDE_PATH="/usr/lib/qmanager/lan_block.fwinclude"
LAN_BLOCK_MAX=64
: "${LAN_BLOCK_IPT:=iptables}"
: "${LAN_BLOCK_UCI:=uci}"

# lan_block_lan_device — the LAN bridge (same rule as force_tcp_lan_device).
lan_block_lan_device() {
    local d
    d=$($LAN_BLOCK_UCI -q get network.lan.device 2>/dev/null)
    if [ -z "$d" ]; then
        if [ -e /sys/class/net/br-lan ]; then
            d="br-lan"
        else
            d=$($LAN_BLOCK_UCI -q get network.lan.ifname 2>/dev/null)
            set -- $d
            d="${1:-}"
        fi
    fi
    printf '%s' "${d:-br-lan}"
}

# lan_block_norm_mac <mac> — print the MAC lower-case with ':' separators, or
# fail. Accepts aa:bb:cc:dd:ee:ff or aa-bb-...; refuses all-zero, broadcast
# and multicast (bit 0 of the first octet) addresses.
lan_block_norm_mac() {
    local m
    m=$(printf '%s' "$1" | tr 'ABCDEF-' 'abcdef:')
    case "$m" in
        [0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]:[0-9a-f][0-9a-f]) ;;
        *) return 1 ;;
    esac
    [ "$m" = "00:00:00:00:00:00" ] && return 1
    case "${m%%:*}" in
        ?[13579bdf]) return 1 ;;
    esac
    printf '%s' "$m"
}

# lan_block_list — the blocked MACs, one per line, normalised, de-duplicated.
lan_block_list() {
    local m n
    for m in $($LAN_BLOCK_UCI -q get quecmanager.lan_block.mac 2>/dev/null); do
        n=$(lan_block_norm_mac "$m") && printf '%s\n' "$n"
    done | awk '!seen[$0]++'
}

_lan_block_fwd() {
    $LAN_BLOCK_IPT "$1" FORWARD -i "$(lan_block_lan_device)" -j "$LAN_BLOCK_CHAIN"
}
_lan_block_in() {
    $LAN_BLOCK_IPT "$1" INPUT -i "$(lan_block_lan_device)" -m conntrack --ctstate DNAT \
        -j "$LAN_BLOCK_CHAIN"
}
_lan_block_fwd_ins() {
    $LAN_BLOCK_IPT -I FORWARD 1 -i "$(lan_block_lan_device)" -j "$LAN_BLOCK_CHAIN"
}
_lan_block_in_ins() {
    $LAN_BLOCK_IPT -I INPUT 1 -i "$(lan_block_lan_device)" -m conntrack --ctstate DNAT \
        -j "$LAN_BLOCK_CHAIN"
}

# _lan_block_ordered <chain> — our jump comes before the chain's first
# RELATED,ESTABLISHED accept.
_lan_block_ordered() {
    $LAN_BLOCK_IPT -S "$1" 2>/dev/null | awk -v c="-j $LAN_BLOCK_CHAIN" '
        index($0, c) && !j { j = NR }
        /RELATED,ESTABLISHED/ && !e { e = NR }
        END { exit !(j && (!e || j < e)) }'
}

# _lan_block_rules_match — the chain holds exactly two rules per listed MAC.
_lan_block_rules_match() {
    local m
    local have
    local n=0
    for m in $(lan_block_list); do
        $LAN_BLOCK_IPT -C "$LAN_BLOCK_CHAIN" -p tcp -m mac --mac-source "$m" \
            -j REJECT --reject-with tcp-reset >/dev/null 2>&1 || return 1
        $LAN_BLOCK_IPT -C "$LAN_BLOCK_CHAIN" -m mac --mac-source "$m" \
            -j REJECT --reject-with icmp-admin-prohibited >/dev/null 2>&1 || return 1
        n=$((n + 2))
    done
    have=$($LAN_BLOCK_IPT -S "$LAN_BLOCK_CHAIN" 2>/dev/null | grep -c -- '^-A ')
    [ "$have" = "$n" ]
}

# lan_block_active — both jumps in place and ordered, chain matches the list.
lan_block_active() {
    _lan_block_fwd -C >/dev/null 2>&1 || return 1
    _lan_block_in -C >/dev/null 2>&1 || return 1
    _lan_block_ordered FORWARD || return 1
    _lan_block_ordered INPUT || return 1
    _lan_block_rules_match
}

# lan_block_present — any jump or the chain exists.
lan_block_present() {
    _lan_block_fwd -C >/dev/null 2>&1 && return 0
    _lan_block_in -C >/dev/null 2>&1 && return 0
    $LAN_BLOCK_IPT -S "$LAN_BLOCK_CHAIN" >/dev/null 2>&1
}

# lan_block_apply — rebuild the chain from the list, then (re)place the jumps
# at the top. The chain is filled before any jump exists, so a failure part
# way leaves an inert chain, never a half policy. Idempotent.
lan_block_apply() {
    local m i
    command -v "$LAN_BLOCK_IPT" >/dev/null 2>&1 || return 1
    if ! $LAN_BLOCK_IPT -N "$LAN_BLOCK_CHAIN" 2>/dev/null; then
        $LAN_BLOCK_IPT -F "$LAN_BLOCK_CHAIN" 2>/dev/null || return 1
    fi
    for m in $(lan_block_list); do
        $LAN_BLOCK_IPT -A "$LAN_BLOCK_CHAIN" -p tcp -m mac --mac-source "$m" \
            -j REJECT --reject-with tcp-reset || return 1
        $LAN_BLOCK_IPT -A "$LAN_BLOCK_CHAIN" -m mac --mac-source "$m" \
            -j REJECT --reject-with icmp-admin-prohibited || return 1
    done
    # One copy of each jump, at the top (a duplicate would outlive a single -D).
    i=0
    while [ "$i" -lt 8 ] && _lan_block_fwd -D >/dev/null 2>&1; do i=$((i + 1)); done
    i=0
    while [ "$i" -lt 8 ] && _lan_block_in -D >/dev/null 2>&1; do i=$((i + 1)); done
    _lan_block_fwd_ins || return 1
    _lan_block_in_ins || return 1
    return 0
}

# lan_block_remove — jumps first (that is what stops the blocking), then the
# chain. "Already gone" is success.
lan_block_remove() {
    local i c rule
    command -v "$LAN_BLOCK_IPT" >/dev/null 2>&1 || return 0
    i=0
    while [ "$i" -lt 8 ] && _lan_block_fwd -D >/dev/null 2>&1; do i=$((i + 1)); done
    i=0
    while [ "$i" -lt 8 ] && _lan_block_in -D >/dev/null 2>&1; do i=$((i + 1)); done
    # Any jump left under an older LAN device name would make -X fail.
    for c in FORWARD INPUT; do
        $LAN_BLOCK_IPT -S "$c" 2>/dev/null | grep -- "-j $LAN_BLOCK_CHAIN\$" | \
            sed 's/^-A /-D /' | while read -r rule; do
                # shellcheck disable=SC2086
                $LAN_BLOCK_IPT $rule 2>/dev/null
            done
    done
    $LAN_BLOCK_IPT -F "$LAN_BLOCK_CHAIN" 2>/dev/null
    $LAN_BLOCK_IPT -X "$LAN_BLOCK_CHAIN" 2>/dev/null
    return 0
}

# lan_block_include_set on|off — the fw3 include (uci only; never reloads fw).
lan_block_include_set() {
    case "$1" in
        on)
            if [ "$($LAN_BLOCK_UCI -q get firewall.$LAN_BLOCK_INCLUDE.path 2>/dev/null)" != "$LAN_BLOCK_INCLUDE_PATH" ]; then
                $LAN_BLOCK_UCI -q set firewall.$LAN_BLOCK_INCLUDE=include
                $LAN_BLOCK_UCI -q set firewall.$LAN_BLOCK_INCLUDE.type='script'
                $LAN_BLOCK_UCI -q set firewall.$LAN_BLOCK_INCLUDE.path="$LAN_BLOCK_INCLUDE_PATH"
                $LAN_BLOCK_UCI -q set firewall.$LAN_BLOCK_INCLUDE.family='ipv4'
                $LAN_BLOCK_UCI -q set firewall.$LAN_BLOCK_INCLUDE.reload='1'
                $LAN_BLOCK_UCI -q commit firewall
            fi
            ;;
        off)
            if [ -n "$($LAN_BLOCK_UCI -q get firewall.$LAN_BLOCK_INCLUDE 2>/dev/null)" ]; then
                $LAN_BLOCK_UCI -q delete firewall.$LAN_BLOCK_INCLUDE
                $LAN_BLOCK_UCI -q commit firewall
            fi
            ;;
    esac
}

# lan_block_sync — make the kernel match the list. rc 0 when they match after.
lan_block_sync() {
    if [ -n "$(lan_block_list)" ]; then
        lan_block_active || lan_block_apply || return 1
        lan_block_active
    else
        lan_block_remove
        ! lan_block_present
    fi
}

# lan_block_set_list <mac...> — persist exactly these MACs (already normalised).
lan_block_set_list() {
    local m
    $LAN_BLOCK_UCI -q get quecmanager.lan_block >/dev/null 2>&1 || \
        $LAN_BLOCK_UCI -q set quecmanager.lan_block=lan_block
    $LAN_BLOCK_UCI -q delete quecmanager.lan_block.mac
    for m in "$@"; do
        $LAN_BLOCK_UCI -q add_list quecmanager.lan_block.mac="$m"
    done
    $LAN_BLOCK_UCI -q commit quecmanager
}

# lan_block_add <mac> / lan_block_del <mac> — edit the list, the include and
# the kernel together. rc 0 = kernel matches the new list; 2 = bad MAC;
# 3 = list full.
lan_block_add() {
    local m cur
    m=$(lan_block_norm_mac "$1") || return 2
    cur=$(lan_block_list)
    if ! printf '%s\n' "$cur" | grep -qx "$m"; then
        [ "$(printf '%s\n' "$cur" | grep -c .)" -ge "$LAN_BLOCK_MAX" ] && return 3
        # shellcheck disable=SC2086
        lan_block_set_list $cur "$m"
    fi
    lan_block_include_set on
    lan_block_sync
}

lan_block_del() {
    local m rest
    m=$(lan_block_norm_mac "$1") || return 2
    rest=$(lan_block_list | grep -vx "$m")
    # shellcheck disable=SC2086
    lan_block_set_list $rest
    [ -z "$rest" ] && lan_block_include_set off
    lan_block_sync
}
