#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
# =============================================================================
# dhcp.sh -- CGI Endpoint: LAN DHCP server settings (IPv4)
# =============================================================================
# GET  -> {success, enabled, start, limit, leasetime, lan_ip, prefix,
#          range_first, range_last, max_end, busy}
# POST <- {enabled: bool, start: int, limit: int, leasetime: "2h"}
#
# Reads/writes dhcp.lan.{ignore,start,limit,leasetime} through uci, then
# reloads dnsmasq (a ~1 s gap in DNS and DHCP; nothing else restarts).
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
        '{success: true, enabled: $enabled, start: $start, limit: $limit,
          leasetime: $leasetime, lan_ip: $lan_ip, prefix: $prefix,
          range_first: $range_first, range_last: $range_last,
          max_end: $max_end, busy: $busy}'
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
if ! uci -q commit dhcp; then
    uci -q revert dhcp
    cgi_error "save_failed" "could not save the DHCP settings"
    exit 0
fi
qlog_info "dhcp: enabled=$n_enabled start=$n_start limit=$n_limit leasetime=$n_lease"
/etc/init.d/dnsmasq reload >/dev/null 2>&1

read_state
emit_state
exit 0
