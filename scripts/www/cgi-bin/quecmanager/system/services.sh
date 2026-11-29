#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
# =============================================================================
# services.sh - CGI Endpoint: health of optional services (GET)
# =============================================================================
# Reports ok | down | off | unknown for the services that EXIST on this box
# (nanoproxy, prx_tunnel, smartdns, video_optimizer) plus the data call
# (always). All logic is in services_health.sh; see docs/features/services-health.md.
#
# GET -> {"success":true,"services":[{"id":"nanoproxy","state":"ok","detail":"18080"},...]}
#
# Cost: procfs + two ubus calls + four uci reads, no jq (it is a dashboard poll,
# every 30 s). A missing lib degrades to an empty list, never a 500.
#
# Endpoint: GET /cgi-bin/quecmanager/system/services.sh
# Install location: /www/cgi-bin/quecmanager/system/services.sh
# =============================================================================

[ -f /usr/lib/qmanager/services_health.sh ] && . /usr/lib/qmanager/services_health.sh

qlog_init "cgi_services"
cgi_headers
cgi_handle_options

if [ "$REQUEST_METHOD" != "GET" ]; then
    cgi_method_not_allowed
    exit 0
fi

if type svh_json >/dev/null 2>&1; then
    svh_json
else
    qlog_warn "services_health.sh missing"
    printf '{"success":true,"services":[]}\n'
fi
