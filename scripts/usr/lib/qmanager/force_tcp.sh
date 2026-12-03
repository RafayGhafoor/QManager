#!/bin/sh
# force_tcp.sh — "Force TCP for video": reject LAN clients' QUIC (UDP/443) so
# browsers and apps fall back to HTTP/2 over TCP.
#
# Sourced by: /usr/bin/qmanager_force_tcp (CLI, fw3 include, net-health),
#             video_optimizer.sh (CGI).
#
# WHY (suncomm-x75 known-issues 49): the greenpacket unit on the same carrier
# recorded that QUIC degraded Facebook and YouTube *stream* playback while HTTP/2
# was reliable, and fixed it by rejecting forwarded UDP/443
# (greenpacket-o5a/quic-policy.md, deploy/gp-quic-policy.sh). Chrome, Android and
# the FB/YT apps all fall back to TCP when QUIC is refused.
#
# WHAT IT TOUCHES — IPv4 filter table only:
#   * a private chain QMANAGER_FORCE_TCP holding one REJECT rule (its counters
#     are the "rejected" figures the page shows);
#   * one FORWARD jump, inserted at position 1, scoped to the LAN bridge and
#     UDP destination port 443. It must stay ABOVE fw3's RELATED,ESTABLISHED
#     accept, or an established QUIC flow keeps being accepted and the switch only
#     affects new flows; `sync` treats "below it" as drift and re-inserts.
#   * a fw3 script include (firewall.qm_force_tcp) that re-runs `sync` on every
#     firewall start/reload, which is also what makes it survive a reboot. It is
#     added when the switch is turned on and deleted when it is turned off.
# REJECT, not DROP: a dropped QUIC handshake makes the client wait for its own
# QUIC timeout before falling back (a visible stall); an ICMP port-unreachable
# makes the fallback immediate.
#
# NOT covered: IPv6. This unit has no IPv6 default route (measured 2026-12-03:
# `ip -6 route | grep default` empty; smartdns force-AAAA-SOA), so no QUIC can
# leave over IPv6. Add an ip6tables twin if that ever changes.
#
# Revert by hand:
#   uci set quecmanager.video_optimizer.force_tcp=0; uci commit quecmanager
#   iptables -D FORWARD -i br-lan -p udp --dport 443 -j QMANAGER_FORCE_TCP
#   iptables -F QMANAGER_FORCE_TCP; iptables -X QMANAGER_FORCE_TCP
#   uci -q delete firewall.qm_force_tcp; uci commit firewall

[ -n "$_FORCE_TCP_LOADED" ] && return 0
_FORCE_TCP_LOADED=1

FORCE_TCP_CHAIN="QMANAGER_FORCE_TCP"
FORCE_TCP_INCLUDE="qm_force_tcp"
FORCE_TCP_INCLUDE_PATH="/usr/lib/qmanager/force_tcp.fwinclude"
: "${FORCE_TCP_IPT:=iptables}"
: "${FORCE_TCP_UCI:=uci}"

# force_tcp_lan_device — the LAN bridge, same rule as dpi_lan_device: the bridge
# wins whenever it exists (network.lan.ifname is the bridge MEMBER here, and a
# rule scoped to it would match nothing at FORWARD).
force_tcp_lan_device() {
    local d
    d=$($FORCE_TCP_UCI -q get network.lan.device 2>/dev/null)
    if [ -z "$d" ]; then
        if [ -e /sys/class/net/br-lan ]; then
            d="br-lan"
        else
            d=$($FORCE_TCP_UCI -q get network.lan.ifname 2>/dev/null)
            set -- $d
            d="${1:-}"
        fi
    fi
    printf '%s' "${d:-br-lan}"
}

# force_tcp_enabled — the operator's switch. Unset means OFF.
force_tcp_enabled() {
    [ "$($FORCE_TCP_UCI -q get quecmanager.video_optimizer.force_tcp 2>/dev/null)" = "1" ]
}

# force_tcp_jump_args — the FORWARD jump, as one argv tail (no leading -A/-I/-D).
_force_tcp_jump() {
    $FORCE_TCP_IPT "$1" FORWARD -i "$(force_tcp_lan_device)" -p udp --dport 443 \
        -j "$FORCE_TCP_CHAIN"
}

# _force_tcp_ordered — the jump sits ABOVE fw3's RELATED,ESTABLISHED accept.
# That, not "rule 1", is the invariant: other includes on this box insert their
# own rules at the top after ours (measured: `-i br-lan -o ipsec0 -j ACCEPT`
# landed above it on a firewall reload), which is harmless as long as an
# established QUIC flow cannot reach the accept first.
_force_tcp_ordered() {
    $FORCE_TCP_IPT -S FORWARD 2>/dev/null | awk -v c="-j $FORCE_TCP_CHAIN" '
        index($0, c) && !j { j = NR }
        /RELATED,ESTABLISHED/ && !e { e = NR }
        END { exit !(j && (!e || j < e)) }'
}

# force_tcp_active — the jump is in place above the ESTABLISHED accept AND the
# chain holds its REJECT.
force_tcp_active() {
    _force_tcp_jump -C >/dev/null 2>&1 || return 1
    _force_tcp_ordered || return 1
    $FORCE_TCP_IPT -C "$FORCE_TCP_CHAIN" -j REJECT --reject-with icmp-port-unreachable \
        >/dev/null 2>&1
}

# force_tcp_apply — build the chain first, then the jump, so a failure part way
# leaves an inert chain rather than a half-built policy. Idempotent.
force_tcp_apply() {
    command -v "$FORCE_TCP_IPT" >/dev/null 2>&1 || return 1
    if ! $FORCE_TCP_IPT -N "$FORCE_TCP_CHAIN" 2>/dev/null; then
        $FORCE_TCP_IPT -F "$FORCE_TCP_CHAIN" 2>/dev/null || return 1
    fi
    $FORCE_TCP_IPT -A "$FORCE_TCP_CHAIN" -j REJECT --reject-with icmp-port-unreachable \
        || return 1
    # Remove every copy first (a duplicate jump would double the counters and
    # outlive a single -D), then insert exactly one at the top.
    local i=0
    while [ "$i" -lt 8 ] && _force_tcp_jump -D >/dev/null 2>&1; do i=$((i + 1)); done
    $FORCE_TCP_IPT -I FORWARD 1 -i "$(force_tcp_lan_device)" -p udp --dport 443 \
        -j "$FORCE_TCP_CHAIN" || return 1
    return 0
}

# force_tcp_remove — jump first (that is what stops the rejecting), then the
# chain. Every step may fail: "already gone" is the desired end state.
force_tcp_remove() {
    command -v "$FORCE_TCP_IPT" >/dev/null 2>&1 || return 0
    local i=0
    while [ "$i" -lt 8 ] && _force_tcp_jump -D >/dev/null 2>&1; do i=$((i + 1)); done
    # A jump left behind under an older LAN device name still references the
    # chain and would make -X fail; sweep any remaining FORWARD jump to it.
    $FORCE_TCP_IPT -S FORWARD 2>/dev/null | grep -- "-j $FORCE_TCP_CHAIN\$" | \
        sed 's/^-A /-D /' | while read -r rule; do
            # shellcheck disable=SC2086
            $FORCE_TCP_IPT $rule 2>/dev/null
        done
    $FORCE_TCP_IPT -F "$FORCE_TCP_CHAIN" 2>/dev/null
    $FORCE_TCP_IPT -X "$FORCE_TCP_CHAIN" 2>/dev/null
    return 0
}

# force_tcp_include_set on|off — the fw3 include that re-applies the policy on
# firewall start/reload (and therefore at boot). Writes /etc/config/firewall
# through uci only; never reloads the firewall itself.
force_tcp_include_set() {
    case "$1" in
        on)
            if [ "$($FORCE_TCP_UCI -q get firewall.$FORCE_TCP_INCLUDE.path 2>/dev/null)" != "$FORCE_TCP_INCLUDE_PATH" ]; then
                $FORCE_TCP_UCI -q set firewall.$FORCE_TCP_INCLUDE=include
                $FORCE_TCP_UCI -q set firewall.$FORCE_TCP_INCLUDE.type='script'
                $FORCE_TCP_UCI -q set firewall.$FORCE_TCP_INCLUDE.path="$FORCE_TCP_INCLUDE_PATH"
                $FORCE_TCP_UCI -q set firewall.$FORCE_TCP_INCLUDE.family='ipv4'
                $FORCE_TCP_UCI -q set firewall.$FORCE_TCP_INCLUDE.reload='1'
                $FORCE_TCP_UCI -q commit firewall
            fi
            ;;
        off)
            if [ -n "$($FORCE_TCP_UCI -q get firewall.$FORCE_TCP_INCLUDE 2>/dev/null)" ]; then
                $FORCE_TCP_UCI -q delete firewall.$FORCE_TCP_INCLUDE
                $FORCE_TCP_UCI -q commit firewall
            fi
            ;;
    esac
}

# force_tcp_sync — make the kernel match the switch. rc 0 when they match after.
force_tcp_sync() {
    if force_tcp_enabled; then
        force_tcp_active || force_tcp_apply || return 1
        force_tcp_active
    else
        force_tcp_remove
        ! force_tcp_active
    fi
}

# force_tcp_counters — "<packets> <bytes>" rejected since the chain was built.
force_tcp_counters() {
    $FORCE_TCP_IPT -L "$FORCE_TCP_CHAIN" -vnx 2>/dev/null | \
        awk '$3 == "REJECT" { p += $1; b += $2 } END { print p + 0, b + 0 }'
}
