#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
# =============================================================================
# speedtest_status.sh — CGI Endpoint: Speedtest Status / Progress
# =============================================================================
# Polled every 500 ms while a test runs, on a CPU Ookla is saturating, so it
# forks as little as possible and runs NO jq. One of:
#   idle     — nothing running, no cached verdict
#   running  — {"phase":"initializing|ping|download|upload","progress":<NDJSON line>|null}
#   complete — {"result":{...}}   (kept until the next start)
#   error    — {"error":"speedtest_failed|timeout","detail":"..."}   (kept until the next start)
#
# The verdict is written by the supervisor (qmanager_speedtest_run) when Ookla
# exits. This CGI only harvests a run whose supervisor died without finalizing,
# under the same lock, so exactly one poller does. See speedtest_lib.sh.
#
# Endpoint: GET /cgi-bin/quecmanager/at_cmd/speedtest_status.sh
# Install location: /www/cgi-bin/quecmanager/at_cmd/speedtest_status.sh
# =============================================================================

qlog_init "cgi_speedtest_status"
cgi_headers
cgi_handle_options

if [ -f /usr/lib/qmanager/speedtest_lib.sh ]; then
    . /usr/lib/qmanager/speedtest_lib.sh
    st_status
else
    printf '{"status":"idle"}\n'
fi
exit 0
