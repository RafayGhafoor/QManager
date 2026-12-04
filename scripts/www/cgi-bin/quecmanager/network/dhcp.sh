#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
# =============================================================================
# dhcp.sh -- CGI Endpoint: LAN DHCP server settings (IPv4)
# =============================================================================
# GET  -> {success, enabled, start, limit, leasetime, lan_ip, prefix,
#          range_first, range_last, max_end, busy,
#          reservations: [{mac, ip, name}]}
# POST <- {enabled: bool, start: int, limit: int, leasetime: "2h"}
#      <- {action: "reserve", mac, ip, name?}   fixed address for one device
#      <- {action: "unreserve", mac}
#
# Reads/writes dhcp.lan.{ignore,start,limit,leasetime} and `host` sections
# (dhcp_hosts.sh) through uci, then reloads dnsmasq (a ~1 s gap in DNS and
# DHCP; nothing else restarts). Every POST answers with the full GET state.
#
# BUSY GUARD: net-health's DNS failover keeps its dnsmasq servers as an
# UNCOMMITTED dhcp delta (runtime only, by design). `uci commit dhcp` here would
# persist that delta, so a save is refused while `uci changes dhcp` is not empty.
#
# Endpoint: GET/POST /cgi-bin/quecmanager/network/dhcp.sh
# Install location: /www/cgi-bin/quecmanager/network/dhcp.sh
# =============================================================================

qlog_init "cgi_dhcp"
cgi_headers
cgi_handle_options

. /usr/lib/qmanager/dhcp_hosts.sh 2>/dev/null || {
    cgi_error "internal_error" "dhcp hosts library missing"
    exit 0
}
. /usr/lib/qmanager/lan_block.sh 2>/dev/null

# prefix_of <netmask> -> popcount (dotted quad), or empty when malformed
prefix_of() {
    printf '%s' "$1" | awk -F. '
        NF != 4 { exit 1 }
        {
            p = 0; seen0 = 0
            for (i = 1; i <= 4; i++) {
                o = $i + 0
                if ($i !~ /^[0-9]+$/ || o > 255) exit 1
                for (b = 128; b >= 1; b = int(b / 2)) {
                    if (o >= b) { if (seen0) exit 1; p++; o -= b } else seen0 = 1
                }
            }
            print p
        }'
}

# ip_add <a.b.c.d> <prefix> <offset> -> network address + offset, dotted
ip_add() {
    printf '%s %s %s' "$1" "$2" "$3" | awk '{
        split($1, o, ".")
        n = ((o[1] * 256 + o[2]) * 256 + o[3]) * 256 + o[4]
        size = 2 ^ (32 - $2)
        n = n - (n % size) + $3
        printf "%d.%d.%d.%d", int(n / 16777216) % 256, int(n / 65536) % 256, int(n / 256) % 256, n % 256
    }'
}

# lease_minutes <2h|30m|1d|120> -> minutes, or empty when malformed
lease_minutes() {
    case "$1" in
        *[!0-9mhd]*|'') return 1 ;;
        *m) v=${1%m}; mul=1 ;;
        *h) v=${1%h}; mul=60 ;;
        *d) v=${1%d}; mul=1440 ;;
        *) v=$1; mul=0 ;;   # bare number: dnsmasq reads seconds
    esac
    case "$v" in ''|*[!0-9]*) return 1 ;; esac
    if [ "$mul" = "0" ]; then echo $((v / 60)); else echo $((v * mul)); fi
}

# ip_offset <ip> <lan ip> <prefix> -> host offset of ip inside the LAN subnet;
# rc 1 when ip is malformed or outside the subnet
ip_offset() {
    printf '%s %s %s' "$1" "$2" "$3" | awk '{
        if (split($1, a, ".") != 4 || split($2, b, ".") != 4) exit 1
        for (i = 1; i <= 4; i++) if (a[i] !~ /^[0-9]+$/ || a[i] > 255) exit 1
        x = ((a[1] * 256 + a[2]) * 256 + a[3]) * 256 + a[4]
        y = ((b[1] * 256 + b[2]) * 256 + b[3]) * 256 + b[4]
        size = 2 ^ (32 - $3)
        if (x - x % size != y - y % size) exit 1
        printf "%d\n", x % size
    }'
}

# ip_held_by_other <ip> <mac> -> rc 0 when another device holds ip right now
# (a DHCP lease or a complete ARP entry)
ip_held_by_other() {
    local lf
    lf=$(uci -q get dhcp.@dnsmasq[0].leasefile); lf=${lf:-/tmp/dhcp.leases}
    awk -v ip="$1" -v mac="$2" '$3 == ip && tolower($2) != mac { f = 1 } END { exit !f }' "$lf" 2>/dev/null && return 0
    awk -v ip="$1" -v mac="$2" 'NR > 1 && $1 == ip && $3 == "0x2" && tolower($4) != mac { f = 1 } END { exit !f }' /proc/net/arp 2>/dev/null
}

reservations_json() {
    dh_list | awk '
        BEGIN { printf "[" }
        { gsub(/["\\]/, "", $3); if (NR > 1) printf ","
          printf "{\"mac\":\"%s\",\"ip\":\"%s\",\"name\":\"%s\"}", $1, $2, ($3 == "-" ? "" : $3) }
        END { printf "]" }'
}

# commit_and_reload <log line> -> commits dhcp and reloads dnsmasq; exits with
# save_failed (after reverting) when the commit fails
commit_and_reload() {
    if ! uci -q commit dhcp; then
        uci -q revert dhcp
        cgi_error "save_failed" "could not save the DHCP settings"
        exit 0
    fi
    qlog_info "dhcp: $1"
    /etc/init.d/dnsmasq reload >/dev/null 2>&1
}

read_state() {
    IGNORE=$(uci -q get dhcp.lan.ignore)
    START=$(uci -q get dhcp.lan.start); START=${START:-100}
    LIMIT=$(uci -q get dhcp.lan.limit); LIMIT=${LIMIT:-150}
    LEASE=$(uci -q get dhcp.lan.leasetime); LEASE=${LEASE:-12h}
    LAN_IP=$(uci -q get network.lan.ipaddr)
    LAN_MASK=$(uci -q get network.lan.netmask)
    PREFIX=$(prefix_of "$LAN_MASK")
    [ "$IGNORE" = "1" ] && ENABLED=false || ENABLED=true
    [ -n "$(uci -q changes dhcp)" ] && BUSY=true || BUSY=false
}

emit_state() {
    local first
    local last
    local max_end=0
    first=""
    last=""
    if [ -n "$LAN_IP" ] && [ -n "$PREFIX" ]; then
        max_end=$(( (1 << (32 - PREFIX)) - 2 ))
        first=$(ip_add "$LAN_IP" "$PREFIX" "$START")
        last=$(ip_add "$LAN_IP" "$PREFIX" $((START + LIMIT - 1)))
    fi
    jq -n \
        --argjson enabled "$ENABLED" \
        --argjson start "$START" \
        --argjson limit "$LIMIT" \
        --arg leasetime "$LEASE" \
        --arg lan_ip "$LAN_IP" \
        --argjson prefix "${PREFIX:-0}" \
        --arg range_first "$first" \
        --arg range_last "$last" \
        --argjson max_end "$max_end" \
        --argjson busy "$BUSY" \
        --argjson reservations "$(reservations_json)" \
        '{success: true, enabled: $enabled, start: $start, limit: $limit,
          leasetime: $leasetime, lan_ip: $lan_ip, prefix: $prefix,
          range_first: $range_first, range_last: $range_last,
          max_end: $max_end, busy: $busy, reservations: $reservations}'
}

if [ "$REQUEST_METHOD" = "GET" ]; then
    read_state
    emit_state
    exit 0
fi

if [ "$REQUEST_METHOD" != "POST" ]; then
    cgi_method_not_allowed
fi

cgi_read_post
read_state

if [ "$BUSY" = "true" ]; then
    cgi_error "dhcp_busy" "DNS failover is active; try again when it ends"
    exit 0
fi
if [ -z "$PREFIX" ] || [ -z "$LAN_IP" ]; then
    cgi_error "lan_read_failed" "LAN address or netmask unreadable"
    exit 0
fi

action=$(printf '%s' "$POST_DATA" | jq -r 'if (.action|type) == "string" then .action else "" end' 2>/dev/null)

if [ "$action" = "reserve" ] || [ "$action" = "unreserve" ]; then
    raw_mac=$(printf '%s' "$POST_DATA" | jq -r 'if (.mac|type) == "string" then .mac else "" end' 2>/dev/null)
    mac=$(lan_block_norm_mac "$raw_mac" 2>/dev/null) || {
        cgi_error "invalid_mac" "not a usable device MAC address"
        exit 0
    }
    if [ "$action" = "unreserve" ]; then
        dh_unreserve "$mac"
        rc=$?
        case "$rc" in
            0) commit_and_reload "unreserve $mac" ;;
            7) ;;   # nothing reserved: answer with the state, change nothing
            5) cgi_error "reserve_shared" "this reservation also covers other devices"; exit 0 ;;
            *) uci -q revert dhcp; cgi_error "save_failed" "could not remove the reservation"; exit 0 ;;
        esac
        read_state
        emit_state
        exit 0
    fi
    r_ip=$(printf '%s' "$POST_DATA" | jq -r 'if (.ip|type) == "string" then .ip else "" end' 2>/dev/null)
    r_name=$(printf '%s' "$POST_DATA" | jq -r 'if (.name|type) == "string" then .name else "" end' 2>/dev/null)
    off=$(ip_offset "$r_ip" "$LAN_IP" "$PREFIX") || {
        cgi_error "reserve_ip_invalid" "the address must be inside the LAN subnet"
        exit 0
    }
    if [ "$off" -lt 1 ] || [ "$off" -gt $(( (1 << (32 - PREFIX)) - 2 )) ]; then
        cgi_error "reserve_ip_invalid" "the address must be inside the LAN subnet"
        exit 0
    fi
    if [ "$r_ip" = "$LAN_IP" ]; then
        cgi_error "reserve_ip_router" "that address belongs to the router"
        exit 0
    fi
    if ip_held_by_other "$r_ip" "$mac"; then
        cgi_error "reserve_ip_in_use" "another device is using that address"
        exit 0
    fi
    dh_reserve "$mac" "$r_ip" "$r_name"
    rc=$?
    case "$rc" in
        0) commit_and_reload "reserve $mac $r_ip ${r_name:--}" ;;
        4) uci -q revert dhcp; cgi_error "reserve_ip_taken" "that address is reserved for another device"; exit 0 ;;
        5) uci -q revert dhcp; cgi_error "reserve_shared" "this reservation also covers other devices"; exit 0 ;;
        6) uci -q revert dhcp; cgi_error "reserve_name_invalid" "names may use letters, digits and hyphens"; exit 0 ;;
        *) uci -q revert dhcp; cgi_error "save_failed" "could not save the reservation"; exit 0 ;;
    esac
    read_state
    emit_state
    exit 0
fi

n_enabled=$(printf '%s' "$POST_DATA" | jq -r 'if .enabled == true then "1" elif .enabled == false then "0" else "" end' 2>/dev/null)
n_start=$(printf '%s' "$POST_DATA" | jq -r 'if (.start|type) == "number" then (.start|floor|tostring) else "" end' 2>/dev/null)
n_limit=$(printf '%s' "$POST_DATA" | jq -r 'if (.limit|type) == "number" then (.limit|floor|tostring) else "" end' 2>/dev/null)
n_lease=$(printf '%s' "$POST_DATA" | jq -r 'if (.leasetime|type) == "string" then .leasetime else "" end' 2>/dev/null)

if [ -z "$n_enabled" ] || [ -z "$n_start" ] || [ -z "$n_limit" ] || [ -z "$n_lease" ]; then
    cgi_error "invalid_request" "enabled, start, limit and leasetime are required"
    exit 0
fi
case "$n_start$n_limit" in
    *[!0-9]*) cgi_error "dhcp_invalid_pool" "start and limit must be positive integers"; exit 0 ;;
esac
MAX_END=$(( (1 << (32 - PREFIX)) - 2 ))
if [ "$n_start" -lt 1 ] || [ "$n_limit" -lt 1 ] || [ $((n_start + n_limit - 1)) -gt "$MAX_END" ]; then
    cgi_error "dhcp_invalid_pool" "the pool must fit inside the LAN subnet (offsets 1-$MAX_END)"
    exit 0
fi
mins=$(lease_minutes "$n_lease")
if [ -z "$mins" ] || [ "$mins" -lt 2 ] || [ "$mins" -gt 10080 ]; then
    cgi_error "dhcp_invalid_leasetime" "lease time must be between 2m and 7d"
    exit 0
fi

new_ignore=0
[ "$n_enabled" = "0" ] && new_ignore=1
old_ignore=${IGNORE:-0}
if [ "$old_ignore" = "$new_ignore" ] && [ "$START" = "$n_start" ] && \
   [ "$LIMIT" = "$n_limit" ] && [ "$LEASE" = "$n_lease" ]; then
    read_state
    emit_state
    exit 0
fi

uci -q set dhcp.lan.ignore="$new_ignore"
uci -q set dhcp.lan.start="$n_start"
uci -q set dhcp.lan.limit="$n_limit"
uci -q set dhcp.lan.leasetime="$n_lease"
commit_and_reload "enabled=$n_enabled start=$n_start limit=$n_limit leasetime=$n_lease"

read_state
emit_state
exit 0
