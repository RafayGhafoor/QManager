#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
# =============================================================================
# data_used.sh — CGI Endpoint: Data Used counter, daily totals, monthly quota
# =============================================================================
# Serves the RAM mirror the poller's data_used.sh lib rewrites every 30 s
# (docs/features/data-used.md). The counter is read-only here; the poller is its
# only writer. The only thing this CGI writes is the quota (UCI).
#
# GET → {"success":true,"available":true,"rx_bytes":N,"tx_bytes":N,
#        "since":EPOCH|0,"updated":EPOCH|0,"iface_present":BOOL,
#        "source":"wds"|"netdev","stale":BOOL,
#        "daily":[["YYYY-MM-DD",rx,tx],...],
#        "quota":{"monthly_gb":null|NUMBER,"reset_day":1..28}}
#       {"success":true,"available":false,"daily":[...],"quota":{...}} before the
#       poller's first sample.
# rx = download, tx = upload. since/updated are 0 while the clock reads 1970.
# source = the counter of the last sample: the modem's QMI WDS counter, or the
# default-route interface fallback (also for mirrors written before the field).
# stale = the mirror has not been rewritten for STALE_SECONDS (poller stopped).
# daily = router-local-date totals, oldest first, at most 400, the open day last
# (closed days from the daily file + today from the mirror). Days with no bytes
# are absent; days counted while the clock was unsynced are absent too.
# quota = UCI quecmanager.data_used.{monthly_gb,reset_day}; unset = null / 1.
#
# POST {"action":"set_quota","monthly_gb":NUMBER|null,"reset_day":1..28}
#   monthly_gb: positive number <= 100000, or null to clear the quota.
#   reset_day : integer 1..28 (day of the month the billing cycle restarts).
#   A key left out is left unchanged. Errors: missing_action, unknown_action,
#   invalid_monthly_gb, invalid_reset_day, nothing_to_set, save_failed.
#
# Endpoint: GET/POST /cgi-bin/quecmanager/network/data_used.sh
# Install location: /www/cgi-bin/quecmanager/network/data_used.sh
# =============================================================================

qlog_init "cgi_data_used"
cgi_headers
cgi_handle_options

# Overridable for tools/data-used-test/cgi-test.sh.
MIRROR="${QM_DU_MIRROR:-/var/run/qmanager/data_used.json}"
DAILY_FILE="${QM_DU_DAILY:-/usrdata/qmanager/data_used_daily.txt}"
STALE_SECONDS=90
MAX_DAYS=400
UCI_SEC="quecmanager.data_used"

# quota_json: {"monthly_gb":null|N,"reset_day":1..28} from UCI. A hand-edited,
# out-of-range value reads as the default rather than reaching the UI.
quota_json() {
    local _mg
    local _rd
    _mg=$(uci -q get "$UCI_SEC.monthly_gb" 2>/dev/null)
    _rd=$(uci -q get "$UCI_SEC.reset_day" 2>/dev/null)
    case "$_mg" in
        ''|*[!0-9.]*|.*|*.|*.*.*) _mg=null ;;
        *) awk -v v="$_mg" 'BEGIN { exit !(v + 0 > 0 && v + 0 <= 100000) }' || _mg=null ;;
    esac
    case "$_rd" in
        [1-9]|1[0-9]|2[0-8]) ;;
        *) _rd=1 ;;
    esac
    printf '{"monthly_gb":%s,"reset_day":%s}' "$_mg" "$_rd"
}

# daily_rows: validated "YYYY-MM-DD rx tx" lines of the closed days (<= MAX_DAYS).
# awk, not jq regex: this board's jq has no oniguruma.
daily_rows() {
    [ -f "$DAILY_FILE" ] || return 0
    awk 'NF == 3 && $1 ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]$/ &&
         $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ { print $1, $2, $3 }' "$DAILY_FILE" 2>/dev/null \
        | tail -n "$MAX_DAYS"
}

# -----------------------------------------------------------------------------
# POST
# -----------------------------------------------------------------------------
if [ "$REQUEST_METHOD" = "POST" ]; then
    cgi_read_post

    ACTION=$(printf '%s' "$POST_DATA" | jq -r 'if (type == "object") and (.action | type == "string") then .action else empty end' 2>/dev/null)
    if [ -z "$ACTION" ]; then
        cgi_error "missing_action" "action field is required"
        exit 0
    fi
    if [ "$ACTION" != "set_quota" ]; then
        cgi_error "unknown_action" "Unknown action: $ACTION"
        exit 0
    fi

    HAS_MG=$(printf '%s' "$POST_DATA" | jq -r 'if has("monthly_gb") then "1" else "0" end')
    HAS_RD=$(printf '%s' "$POST_DATA" | jq -r 'if has("reset_day") then "1" else "0" end')
    if [ "$HAS_MG" = "0" ] && [ "$HAS_RD" = "0" ]; then
        cgi_error "nothing_to_set" "monthly_gb or reset_day is required"
        exit 0
    fi

    # --- validate everything before touching UCI -------------------------------
    MG_UCI=""        # "" = clear, else the value to store
    if [ "$HAS_MG" = "1" ]; then
        if printf '%s' "$POST_DATA" | jq -e '.monthly_gb == null' >/dev/null 2>&1; then
            MG_UCI=""
        elif printf '%s' "$POST_DATA" | jq -e '(.monthly_gb | type == "number") and .monthly_gb > 0 and .monthly_gb <= 100000' >/dev/null 2>&1; then
            MG_UCI=$(printf '%s' "$POST_DATA" | jq -r '.monthly_gb')
            # jq prints tiny/huge values with an exponent: not a plain decimal.
            case "$MG_UCI" in
                ''|*[!0-9.]*|.*|*.|*.*.*)
                    cgi_error "invalid_monthly_gb" "monthly_gb must be a positive number up to 100000, or null"
                    exit 0
                    ;;
            esac
        else
            cgi_error "invalid_monthly_gb" "monthly_gb must be a positive number up to 100000, or null"
            exit 0
        fi
    fi
    RD_UCI=""
    if [ "$HAS_RD" = "1" ]; then
        if printf '%s' "$POST_DATA" | jq -e '(.reset_day | type == "number") and .reset_day == (.reset_day | floor) and .reset_day >= 1 and .reset_day <= 28' >/dev/null 2>&1; then
            RD_UCI=$(printf '%s' "$POST_DATA" | jq -r '.reset_day | floor | tostring')
        else
            cgi_error "invalid_reset_day" "reset_day must be an integer from 1 to 28"
            exit 0
        fi
    fi

    # --- persist ---------------------------------------------------------------
    if ! uci -q get "$UCI_SEC" >/dev/null 2>&1; then
        uci set "$UCI_SEC=data_used" || { cgi_error "save_failed" "could not create the quota section"; exit 0; }
    fi
    if [ "$HAS_MG" = "1" ]; then
        if [ -z "$MG_UCI" ]; then
            uci -q delete "$UCI_SEC.monthly_gb" 2>/dev/null
        else
            uci set "$UCI_SEC.monthly_gb=$MG_UCI"
        fi
    fi
    [ "$HAS_RD" = "1" ] && uci set "$UCI_SEC.reset_day=$RD_UCI"
    if ! uci commit quecmanager; then
        cgi_error "save_failed" "could not commit the quota"
        exit 0
    fi
    qlog_info "Data Used quota saved: monthly_gb=${MG_UCI:-unset} reset_day=${RD_UCI:-unchanged}"
    jq -n --argjson q "$(quota_json)" '{success:true, quota:$q}'
    exit 0
fi

if [ "$REQUEST_METHOD" != "GET" ]; then
    cgi_method_not_allowed
    exit 0
fi

# -----------------------------------------------------------------------------
# GET
# -----------------------------------------------------------------------------
ROWS=$(daily_rows)
QUOTA=$(quota_json)

# A missing or unreadable mirror still answers with the stored days and the quota.
SRC=""
stale=false
if [ -f "$MIRROR" ]; then
    # `date -r` rather than `stat -c %Y`: this board's BusyBox has no stat(1), and
    # the old line's "" became mtime=0, which marked the mirror stale on every read.
    mtime=$(date -r "$MIRROR" +%s 2>/dev/null)
    now=$(date +%s)
    case "$mtime" in ''|*[!0-9]*) mtime=0 ;; esac
    stale=false
    [ $((now - mtime)) -gt "$STALE_SECONDS" ] && stale=true
    SRC="$MIRROR"
fi

PROG='
def closed: ($rows | split("\n") | map(select(length > 0) | split(" ") | [.[0], (.[1] | tonumber), (.[2] | tonumber)]));
def today: if ((.day // null) | type == "string" and length == 10)
           then [[.day, (.day_rx // 0), (.day_tx // 0)]] else [] end;
(today) as $t
| (closed | map(select(.[0] != ($t[0][0] // "")))) as $c
| (if $avail then {
    success: true,
    available: true,
    rx_bytes: (.rx_bytes // 0),
    tx_bytes: (.tx_bytes // 0),
    since: (.since // 0),
    updated: (.updated // 0),
    iface_present: (.iface_present // false),
    source: (if .source == "wds" then "wds" else "netdev" end),
    stale: $stale
  } else { success: true, available: false } end)
+ { daily: (($c + $t) | .[-400:]), quota: $quota }'

if [ -n "$SRC" ]; then
    out=$(jq -c --argjson avail true --argjson stale "$stale" --arg rows "$ROWS" \
        --argjson quota "$QUOTA" "$PROG" "$SRC" 2>/dev/null)
    if [ -z "$out" ]; then
        qlog_warn "data_used mirror unreadable"
        out=""
    fi
fi
if [ -z "${out:-}" ]; then
    out=$(printf '{}' | jq -c --argjson avail false --argjson stale false --arg rows "$ROWS" \
        --argjson quota "$QUOTA" "$PROG" 2>/dev/null)
fi
if [ -z "$out" ]; then
    out='{"success":true,"available":false,"daily":[],"quota":{"monthly_gb":null,"reset_day":1}}'
fi
printf '%s\n' "$out"
