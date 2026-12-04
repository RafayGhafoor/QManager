#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
# =============================================================================
# lan_clients.sh -- CGI Endpoint: LAN devices + internet block list
# =============================================================================
# GET  -> {success, now, block_active, devices: [{mac, ip, hostname, online,
#          lease_expires, blocked, self}]}
#   Merged from the DHCP lease file (names, expiry), the LAN ARP table (online,
#   static-IP devices), static host entries (names) and the block list (so a
#   blocked device that is offline can still be unblocked). Deduped by MAC.
#   `online` = a complete ARP entry on the LAN bridge (it can lag a device
#   leaving by a few minutes). `self` = the device this request came from.
# POST <- {action: "block"|"unblock", mac: "aa:bb:cc:dd:ee:ff"}
#   Internet-only block via qmanager_lan_block (see lan_block.sh). Refuses the
#   requesting device (block_self) and the router's own MACs (block_router).
#
# Endpoint: GET/POST /cgi-bin/quecmanager/network/lan_clients.sh
# Install location: /www/cgi-bin/quecmanager/network/lan_clients.sh
# =============================================================================

qlog_init "cgi_lan_clients"
cgi_headers
cgi_handle_options

LAN_BLOCK_LIB="/usr/lib/qmanager/lan_block.sh"
. "$LAN_BLOCK_LIB" 2>/dev/null || {
    cgi_error "internal_error" "lan block library missing"
    exit 0
}
LAN_DEV=$(lan_block_lan_device)

lease_file() {
    local f
    f=$(uci -q get dhcp.@dnsmasq[0].leasefile)
    printf '%s' "${f:-/tmp/dhcp.leases}"
}

# requester_mac -> MAC of REMOTE_ADDR on the LAN, or empty (e.g. via Tailscale)
requester_mac() {
    [ -n "$REMOTE_ADDR" ] || return 0
    awk -v ip="$REMOTE_ADDR" -v dev="$LAN_DEV" \
        '$1 == ip && $6 == dev && $4 != "00:00:00:00:00:00" { print tolower($4); exit }' \
        /proc/net/arp 2>/dev/null
}

# router_macs -> the router's own interface MACs, one per line
router_macs() {
    local f
    for f in /sys/class/net/*/address; do
        [ -r "$f" ] && tr 'A-F' 'a-f' < "$f"
    done | grep -v '^00:00:00:00:00:00$'
}

emit_devices() {
    local now
    local self
    local active
    now=$(date +%s)
    self=$(requester_mac)
    if [ -n "$(lan_block_list)" ]; then
        lan_block_active && active=true || active=false
    else
        active=false
    fi
    {
        # tagged records: L lease, A arp, H static host, B blocked
        awk '{ print "L", tolower($2), $3, $4, $1 }' "$(lease_file)" 2>/dev/null
        awk -v dev="$LAN_DEV" 'NR > 1 && $6 == dev && $4 != "00:00:00:00:00:00" {
            print "A", tolower($4), $1, ($3 == "0x2" ? "1" : "0") }' /proc/net/arp 2>/dev/null
        uci -q show dhcp 2>/dev/null | awk -F'[.=]' -v q="'" '
            $3 == "mac"  { gsub(q, "", $4); m[$2] = tolower($4) }
            $3 == "name" { gsub(q, "", $4); n[$2] = $4 }
            END { for (k in m) if (n[k] != "") print "H", m[k], n[k] }'
        lan_block_list | awk '{ print "B", $1 }'
    } | awk -v now="$now" -v self="$self" -v active="$active" '
        function esc(s) {
            gsub(/\\/, "\\\\", s); gsub(/"/, "\\\"", s)
            gsub(/[[:cntrl:]]/, "", s)
            return s
        }
        function seen(mac) {
            if (!(mac in idx)) { idx[mac] = ++n; order[n] = mac }
        }
        $2 !~ /^[0-9a-f][0-9a-f](:[0-9a-f][0-9a-f])(:[0-9a-f][0-9a-f])(:[0-9a-f][0-9a-f])(:[0-9a-f][0-9a-f])(:[0-9a-f][0-9a-f])$/ { next }
        $1 == "L" {
            seen($2); ip[$2] = $3
            if ($4 != "*" && $4 != "") host[$2] = $4
            lexp[$2] = $5
        }
        $1 == "A" {
            seen($2)
            if (!($2 in ip) || ip[$2] == "") ip[$2] = $3
            if ($4 == "1") on[$2] = 1
        }
        $1 == "H" { seen($2); if (!($2 in host)) host[$2] = $3 }
        $1 == "B" { seen($2); blk[$2] = 1 }
        END {
            printf "{\"success\":true,\"now\":%d,\"block_active\":%s,\"devices\":[", now, active
            for (i = 1; i <= n; i++) {
                m = order[i]
                if (i > 1) printf ","
                printf "{\"mac\":\"%s\",\"ip\":\"%s\",\"hostname\":\"%s\",\"online\":%s,\"lease_expires\":%s,\"blocked\":%s,\"self\":%s}", \
                    m, esc(ip[m]), esc(host[m]), \
                    (m in on) ? "true" : "false", \
                    (lexp[m] ~ /^[0-9]+$/ && lexp[m] > 0) ? lexp[m] : "null", \
                    (m in blk) ? "true" : "false", \
                    (m == self) ? "true" : "false"
            }
            printf "]}\n"
        }'
}

if [ "$REQUEST_METHOD" = "GET" ]; then
    emit_devices
    exit 0
fi

if [ "$REQUEST_METHOD" != "POST" ]; then
    cgi_method_not_allowed
fi

cgi_read_post
action=$(printf '%s' "$POST_DATA" | jq -r 'if (.action|type) == "string" then .action else "" end' 2>/dev/null)
raw_mac=$(printf '%s' "$POST_DATA" | jq -r 'if (.mac|type) == "string" then .mac else "" end' 2>/dev/null)

mac=$(lan_block_norm_mac "$raw_mac") || {
    cgi_error "invalid_mac" "not a usable device MAC address"
    exit 0
}

case "$action" in
    block)
        if [ "$mac" = "$(requester_mac)" ]; then
            cgi_error "block_self" "you cannot block the device you are using"
            exit 0
        fi
        if router_macs | grep -qx "$mac"; then
            cgi_error "block_router" "that MAC belongs to the router"
            exit 0
        fi
        /usr/bin/qmanager_lan_block block "$mac" >/dev/null 2>&1
        rc=$?
        ;;
    unblock)
        /usr/bin/qmanager_lan_block unblock "$mac" >/dev/null 2>&1
        rc=$?
        ;;
    *)
        cgi_error "invalid_action" "action must be block or unblock"
        exit 0
        ;;
esac

case "$rc" in
    0) qlog_info "lan_clients: $action $mac" ;;
    2) cgi_error "invalid_mac" "not a usable device MAC address"; exit 0 ;;
    3) cgi_error "block_list_full" "the block list is full"; exit 0 ;;
    *) cgi_error "block_apply_failed" "the firewall did not reach the requested state"; exit 0 ;;
esac

emit_devices
exit 0
