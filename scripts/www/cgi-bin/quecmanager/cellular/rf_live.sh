#!/bin/sh
. /usr/lib/qmanager/cgi_base.sh
[ -f /usr/lib/qmanager/safe_tmp.sh ] && . /usr/lib/qmanager/safe_tmp.sh
# =============================================================================
# rf_live.sh - CGI Endpoint: Live RF metrics (lease + latest snapshot)
# =============================================================================
# POST            renews the 10 s lease and starts the sampler (qmanager_rf_live)
#                 when it is not running. The page renews every 4 s while visible.
# POST ?stop=1    drops the lease: the sampler exits within a second. Sent when the
#                 page is removed; the 10 s expiry stays as the backstop.
# GET             the latest snapshot the sampler published, verbatim, or
#                 {"success":true,"available":false} before the first sample.
#
# Runtime files (root-only /var/run/qmanager, 0700):
#   rf_live.lease   one line: /proc/uptime integer seconds (the stamp)
#   rf_live.pid     the sampler's pid
# Snapshot: /tmp/qmanager_rf_live.json, read only through qm_trusted_file (a
# regular, root-owned, non-symlink file) because /tmp is world-writable.
#
# Endpoint: GET|POST /cgi-bin/quecmanager/cellular/rf_live.sh
# Install location: /www/cgi-bin/quecmanager/cellular/rf_live.sh
# See docs/features/rf-live.md.
# =============================================================================

qlog_init "cgi_rf_live"
cgi_headers
cgi_handle_options

RF_BIN="${QM_RF_LIVE_BIN:-/usr/bin/qmanager_rf_live}"
RF_OUT="${QM_RF_LIVE_OUT:-/tmp/qmanager_rf_live.json}"

if ! type qm_run_dir >/dev/null 2>&1; then
    cgi_error "internal_error" "safe tmp library unavailable"
    exit 0
fi

case "$REQUEST_METHOD" in
    GET)
        if qm_trusted_file "$RF_OUT"; then
            cat "$RF_OUT"
        else
            printf '%s\n' '{"success":true,"available":false}'
        fi
        exit 0
        ;;
    POST) ;;
    *) cgi_method_not_allowed ;;
esac

lease_failed() {
    qlog_warn "rf lease failed: $1"
    cgi_error "lease_failed" "$1"
    exit 0
}

RUN=$(qm_run_dir) || lease_failed "run dir unavailable"

case "$QUERY_STRING" in
    *stop=1*)
        rm -f "$RUN/rf_live.lease"
        printf '%s\n' '{"success":true,"running":false}'
        exit 0
        ;;
esac

[ -x "$RF_BIN" ] || { printf '%s\n' '{"success":true,"available":false}'; exit 0; }

up=""
read -r up _rest < /proc/uptime
up="${up%%.*}"
case "$up" in
    ''|*[!0-9]*) lease_failed "uptime unreadable" ;;
esac

tmp="$RUN/rf_live.lease.$$"
printf '%s\n' "$up" > "$tmp" 2>/dev/null || { rm -f "$tmp"; lease_failed "stamp write failed"; }
mv -f "$tmp" "$RUN/rf_live.lease" 2>/dev/null || { rm -f "$tmp"; lease_failed "stamp rename failed"; }

# Start the sampler when none is alive. The sampler's own flock is the real
# singleton, so two POSTs racing here at worst start a second process that exits
# at once. Detached with a subshell, no setsid (pure POSIX, as speedtest_start.sh).
if ! qm_read_pid "$RUN/rf_live.pid" qmanager_rf_live >/dev/null; then
    ( "$RF_BIN" </dev/null >/dev/null 2>&1 & )
    qlog_info "rf_live sampler started"
fi

printf '%s\n' '{"success":true,"available":true,"running":true,"renew_s":4,"ttl_s":10}'
