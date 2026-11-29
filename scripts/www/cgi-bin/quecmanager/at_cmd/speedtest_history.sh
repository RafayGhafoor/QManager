#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
# =============================================================================
# speedtest_history.sh — CGI Endpoint: speed test archive + schedule
# =============================================================================
# GET  -> {"success":true,
#          "rows":[{ts,trigger,dl_bps,ul_bps,ping_ms,jitter_ms,server,bytes_dl,bytes_ul,snap},...],   (newest last)
#          "schedule":{"enabled":bool,"interval_h":2|4|6|12|24,"next_ts":N|null}}
# POST {"action":"set_schedule","enabled":bool,"interval_h":2|4|6|12|24}
#        -> {"success":true,"schedule":{...}}
#      {"action":"clear_history"}
#        -> {"success":true}
#
# Archive: /usrdata/qmanager/speedtest_history.jsonl (flash; one row per completed
# test, written by the supervisor). Schedule: UCI quecmanager.speedtest.schedule_enabled /
# schedule_interval_h (default OFF) plus an hourly cron line for
# qmanager_speedtest_sched. Contract: docs/features/speedtest.md.
#
# Endpoint: GET/POST /cgi-bin/quecmanager/at_cmd/speedtest_history.sh
# Install location: /www/cgi-bin/quecmanager/at_cmd/speedtest_history.sh
# =============================================================================

qlog_init "cgi_speedtest_history"
cgi_headers
cgi_handle_options

if [ -f /usr/lib/qmanager/speedtest_lib.sh ]; then
    . /usr/lib/qmanager/speedtest_lib.sh
else
    cgi_error "internal_error" "Speedtest library missing"
    exit 0
fi

case "$REQUEST_METHOD" in
    GET)
        printf '{"success":true,"rows":%s,"schedule":%s}\n' "$(st_hist_json)" "$(st_sched_json)"
        ;;
    POST)
        cgi_read_post
        ACTION=$(printf '%s' "$POST_DATA" | jq -r '.action // empty' 2>/dev/null)
        case "$ACTION" in
            set_schedule)
                ENABLED=$(printf '%s' "$POST_DATA" | jq -r 'if (.enabled | type) == "boolean" then (.enabled | tostring) else empty end' 2>/dev/null)
                HOURS=$(printf '%s' "$POST_DATA" | jq -r '.interval_h // empty' 2>/dev/null)
                case "$ENABLED" in
                    true|false) ;;
                    *) cgi_error "invalid_value" "enabled must be true or false"; exit 0 ;;
                esac
                case "$HOURS" in
                    2|4|6|12|24) ;;
                    *) cgi_error "invalid_value" "interval_h must be 2, 4, 6, 12 or 24"; exit 0 ;;
                esac
                uci -q get quecmanager.speedtest >/dev/null 2>&1 || uci set quecmanager.speedtest=speedtest
                if [ "$ENABLED" = "true" ]; then
                    uci set quecmanager.speedtest.schedule_enabled=1
                else
                    uci set quecmanager.speedtest.schedule_enabled=0
                fi
                uci set quecmanager.speedtest.schedule_interval_h="$HOURS"
                uci commit quecmanager
                if [ "$ENABLED" = "true" ]; then st_cron_set 1; else st_cron_set 0; fi
                qlog_info "Speedtest schedule: enabled=$ENABLED interval=${HOURS}h"
                printf '{"success":true,"schedule":%s}\n' "$(st_sched_json)"
                ;;
            clear_history)
                st_hist_clear
                cgi_success
                ;;
            *)
                cgi_error "invalid_action" "Unknown action"
                ;;
        esac
        ;;
    *)
        cgi_method_not_allowed
        ;;
esac
exit 0
