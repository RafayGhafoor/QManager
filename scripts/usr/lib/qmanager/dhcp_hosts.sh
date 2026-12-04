#!/bin/sh
# =============================================================================
# dhcp_hosts.sh -- DHCP address reservations (OpenWrt `config host` in dhcp)
# =============================================================================
# A reservation is a `host` section with one MAC and an IPv4 `ip`; dnsmasq turns
# it into `--dhcp-host=<mac>,<ip>[,<name>]`. These helpers only STAGE uci
# changes: the caller owns the busy guard, `uci commit dhcp` and the dnsmasq
# reload (network/dhcp.sh).
#
# Sections written by LuCI or by hand are respected: one that carries several
# MACs is never edited or deleted here (rc 5), because changing it would also
# change the other devices it covers.
#
# DH_UCI overrides the uci command (tests run it as `uci -c <dir>`).
# =============================================================================

DH_UCI=${DH_UCI:-uci}

# dh_hosts -> names of every host section
dh_hosts() {
    $DH_UCI -q show dhcp 2>/dev/null | sed -n 's/^dhcp\.\([^.=]*\)=host$/\1/p'
}

# dh_macs_of <section> -> its MACs, lowercase, one per line
dh_macs_of() {
    $DH_UCI -q get "dhcp.$1.mac" 2>/dev/null | tr 'A-F' 'a-f' | tr ' ' '\n' | grep -v '^$'
}

# dh_section_for <mac> -> the host section carrying this MAC (rc 1 when none)
dh_section_for() {
    local s
    for s in $(dh_hosts); do
        if dh_macs_of "$s" | grep -qx "$1"; then
            echo "$s"
            return 0
        fi
    done
    return 1
}

# dh_list -> "mac ip name" per reserved MAC ("-" for no name); sections without
# an ip (name-only host entries) are not reservations and are skipped
dh_list() {
    local s
    local ip
    local name
    local m
    for s in $(dh_hosts); do
        ip=$($DH_UCI -q get "dhcp.$s.ip")
        [ -n "$ip" ] || continue
        name=$($DH_UCI -q get "dhcp.$s.name")
        for m in $(dh_macs_of "$s"); do
            printf '%s %s %s\n' "$m" "$ip" "${name:--}"
        done
    done
}

# dh_ip_owner <ip> -> the MACs already reserved at this ip
dh_ip_owner() {
    dh_list | awk -v ip="$1" '$2 == ip { print $1 }'
}

# dh_valid_name <name> -> rc 0 for a usable DHCP hostname (empty is allowed)
dh_valid_name() {
    [ -z "$1" ] && return 0
    [ ${#1} -le 63 ] || return 1
    case "$1" in
        -*|*-) return 1 ;;
        *[!A-Za-z0-9-]*) return 1 ;;
    esac
    return 0
}

# dh_reserve <mac> <ip> [name]
#   rc 0 staged, 4 ip reserved for another MAC, 5 the MAC's section is shared,
#   6 invalid name
dh_reserve() {
    local mac
    local ip
    local name
    local s
    local n
    mac=$1
    ip=$2
    name=$3
    dh_valid_name "$name" || return 6
    if dh_ip_owner "$ip" | grep -vqx "$mac"; then
        return 4
    fi
    if s=$(dh_section_for "$mac"); then
        n=$(dh_macs_of "$s" | wc -l)
        [ "$n" -le 1 ] || return 5
    else
        s=$($DH_UCI add dhcp host) || return 1
        $DH_UCI set "dhcp.$s.mac=$mac" || return 1
    fi
    $DH_UCI set "dhcp.$s.ip=$ip" || return 1
    if [ -n "$name" ]; then
        $DH_UCI set "dhcp.$s.name=$name" || return 1
    else
        $DH_UCI -q delete "dhcp.$s.name"
    fi
    return 0
}

# dh_unreserve <mac> -> rc 0 staged (or nothing to remove: rc 7), 5 shared section
dh_unreserve() {
    local s
    local n
    s=$(dh_section_for "$1") || return 7
    n=$(dh_macs_of "$s" | wc -l)
    [ "$n" -le 1 ] || return 5
    $DH_UCI delete "dhcp.$s"
}
