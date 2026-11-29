#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
# =============================================================================
# restarts.sh - CGI Endpoint: last restart + 7-day restart counts (GET)
# =============================================================================
# Summarises /usrdata/qmanager/boot_log.jsonl (one row per boot, written by the
# poller). Logic in restarts_summary.sh; see docs/features/services-health.md.
#
# GET -> {"success":true,"last":{"boot_ts":..,"last_alive_ts":..,"down_sec":..,
#         "cause":"power_loss|restart|planned|unknown"}|null,
#         "counts_7d":{"power_loss":n,"restart":n,"planned":n,"unknown":n},
#         "uptime_s":N,"clock_ok":bool}
#         clock_ok:false = the wall clock is not trusted yet, the counts then
#         cover the last 50 rows instead of 7 days.
#
# Endpoint: GET /cgi-bin/quecmanager/system/restarts.sh
# Install location: /www/cgi-bin/quecmanager/system/restarts.sh
# =============================================================================

[ -f /usr/lib/qmanager/restarts_summary.sh ] && . /usr/lib/qmanager/restarts_summary.sh

qlog_init "cgi_restarts"
cgi_headers
cgi_handle_options

if [ "$REQUEST_METHOD" != "GET" ]; then
    cgi_method_not_allowed
    exit 0
fi

if type rs_json >/dev/null 2>&1; then
    rs_json
else
    qlog_warn "restarts_summary.sh missing"
    printf '{"success":true,"last":null,"counts_7d":{"power_loss":0,"restart":0,"planned":0,"unknown":0},"uptime_s":0,"clock_ok":false}\n'
fi
