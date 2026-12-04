#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
# =============================================================================
# lan_clients.sh -- CGI Endpoint: LAN devices + internet block list
# =============================================================================
# GET  -> {success, now, block_active, devices: [{mac, ip, hostname, online,
#          lease_expires, blocked, self, reserved_ip, vendor, private_mac}]}
#   Merged from the DHCP lease file (names, expiry), the LAN ARP table (online,
#   static-IP devices), DHCP host sections (reservations and their names) and
#   the block list (so a blocked device that is offline can still be
#   unblocked). Deduped by MAC.
#   `vendor` comes from the prefix cache qmanager_mac_vendor fills; a prefix not
#   cached yet starts that worker in the background and reads null until the
#   next poll. `private_mac` = a randomised (locally administered) MAC, which
#   has no vendor and is never looked up.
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
VENDOR_CACHE=/usrdata/qmanager/mac_vendors.tsv
VENDOR_REQ=/tmp/qmanager_mac_vendor.req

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
        # host sections only (a `domain` section also has name/ip); a value
        # keeps its dots, and a mac option may list several MACs
        uci -q show dhcp 2>/dev/null | awk -F'[.=]' -v q="'" '
            NF == 3 && $3 == "host" { h[$2] = 1; next }
            $3 == "mac" || $3 == "name" || $3 == "ip" {
                v = $0; sub(/^[^=]*=/, "", v); gsub(q, "", v)
                if ($3 == "mac") m[$2] = tolower(v); else if ($3 == "name") n[$2] = v; else a[$2] = v
            }
            END {
                for (k in m) {
                    if (!(k in h)) continue
                    c = split(m[k], mm, " ")
                    for (i = 1; i <= c; i++)
                        print "H", mm[i], (a[k] == "" ? "-" : a[k]), (n[k] == "" ? "-" : n[k])
                }
            }'
        lan_block_list | awk '{ print "B", $1 }'
    } | awk -v now="$now" -v self="$self" -v active="$active" \
            -v vc="$VENDOR_CACHE" -v vreq="$VENDOR_REQ.$$" '
        function esc(s) {
            gsub(/\\/, "\\\\", s); gsub(/"/, "\\\"", s)
            gsub(/[[:cntrl:]]/, "", s)
            return s
        }
        BEGIN {
            while ((getline l < vc) > 0) {
                split(l, p, "\t"); vend[p[1]] = (p[2] == "-" ? "" : p[2]); known[p[1]] = 1
            }
        }
        function priv(mac) { return substr(mac, 2, 1) ~ /[26ae]/ }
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
        # a name set on the reservation was chosen by the operator: it wins
        $1 == "H" {
            seen($2)
            if ($3 != "-") res[$2] = $3
            if ($4 != "-") host[$2] = $4
        }
        $1 == "B" { seen($2); blk[$2] = 1 }
        END {
            printf "{\"success\":true,\"now\":%d,\"block_active\":%s,\"devices\":[", now, active
            for (i = 1; i <= n; i++) {
                m = order[i]
                oui = substr(m, 1, 8)
                p = priv(m)
                if (!p) {
                    print ((oui in known) ? "P " : "M ") oui > vreq
                    if (!(oui in known)) want = 1
                }
                if (ip[m] == "" && (m in res)) ip[m] = res[m]
                if (i > 1) printf ","
                printf "{\"mac\":\"%s\",\"ip\":\"%s\",\"hostname\":\"%s\",\"online\":%s,\"lease_expires\":%s,\"blocked\":%s,\"self\":%s,\"reserved_ip\":%s,\"vendor\":%s,\"private_mac\":%s}", \
                    m, esc(ip[m]), esc(host[m]), \
                    (m in on) ? "true" : "false", \
                    (lexp[m] ~ /^[0-9]+$/ && lexp[m] > 0) ? lexp[m] : "null", \
                    (m in blk) ? "true" : "false", \
                    (m == self) ? "true" : "false", \
                    (m in res) ? "\"" esc(res[m]) "\"" : "null", \
                    (!p && vend[oui] != "") ? "\"" esc(vend[oui]) "\"" : "null", \
                    p ? "true" : "false"
            }
            printf "]}\n"
            close(vreq)
            if (want) print "want" > (vreq ".want")
        }'
    # A prefix the cache has never seen: resolve it in the background, outside
    # this request. The worker is a flock singleton, so overlapping polls are fine.
    if [ -e "$VENDOR_REQ.$$.want" ]; then
        mv -f "$VENDOR_REQ.$$" "$VENDOR_REQ" 2>/dev/null
        ( /usr/bin/qmanager_mac_vendor "$VENDOR_REQ" & ) </dev/null >/dev/null 2>&1
    fi
    rm -f "$VENDOR_REQ.$$" "$VENDOR_REQ.$$.want"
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
