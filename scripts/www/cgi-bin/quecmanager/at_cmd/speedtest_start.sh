#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
# =============================================================================
# speedtest_start.sh — CGI Endpoint: Start Speedtest
# =============================================================================
# Starts one Ookla run through the shared start path (speedtest_lib.sh
# `st_start`, the same one the scheduled job uses). Singleton: only ONE speedtest
# may run at a time. Run state lives in the root-only run dir, not /tmp.
#
# Endpoint: POST /cgi-bin/quecmanager/at_cmd/speedtest_start.sh
# Body:     {"server_id": 1234}   (optional, numeric)
# Response: {"success": true, "pid": 1234}
#       or: {"success": false, "error": "already_running|not_installed|start_failed", "detail": "..."}
#
# Install location: /www/cgi-bin/quecmanager/at_cmd/speedtest_start.sh
# =============================================================================

qlog_init "cgi_speedtest"
cgi_headers
cgi_handle_options

if [ "$REQUEST_METHOD" != "POST" ]; then
    cgi_error "method_not_allowed" "Use POST"
    exit 0
fi

# Optional server_id from the POST body (Ookla ids are plain integers).
cgi_read_post
SERVER_ID=""
if [ -n "$POST_DATA" ]; then
    SERVER_ID=$(printf '%s' "$POST_DATA" | jq -r '.server_id // empty' 2>/dev/null)
fi
case "$SERVER_ID" in
    ''|*[!0-9]*) SERVER_ID="" ;;
esac

if [ -f /usr/lib/qmanager/speedtest_lib.sh ]; then
    . /usr/lib/qmanager/speedtest_lib.sh
else
    cgi_error "start_failed" "Speedtest library missing"
    exit 0
fi

out=$(st_start manual "$SERVER_ID")
case "$out" in
    "OK "*)
        printf '{"success":true,"pid":%s}\n' "${out#OK }"
        ;;
    "ERR "*)
        rest="${out#ERR }"
        code="${rest%%|*}"
        detail="${rest#*|}"
        [ "$code" = "$rest" ] && detail=""
        jq -n --arg e "$code" --arg d "$detail" '{success: false, error: $e, detail: $d}'
        ;;
    *)
        cgi_error "start_failed" "Cannot start speedtest"
        ;;
esac
exit 0
