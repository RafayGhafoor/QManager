#!/bin/sh
# lib.sh - sandbox + assertions for the speed test harness (dash / BusyBox ash safe).
# Builds a throwaway copy of the speed test scripts with their absolute paths
# rewritten into $T, fakes `speedtest`, `flock`, `jsonfilter`, `uci`, `crontab`
# via PATH shims, and never touches anything outside $T. Run: sh run.sh
#
#   ST_SH   shell the scripts run under (default dash; the device is BusyBox ash)

ST_HERE="${ST_HERE:-$(cd "$(dirname "$0")" && pwd)}"
ST_ROOT="$ST_HERE/../.."
ST_TEST_SH="${ST_SH:-dash}"
ST_PASS=0
ST_FAIL=0
ST_NAME="${ST_NAME:-test}"

T=$(mktemp -d "${TMPDIR:-/tmp}/sttest.XXXXXX") || exit 2
export T
trap 'st_cleanup' EXIT

st_cleanup() {
    # stop anything the test left running inside the sandbox
    for _p in "$T"/run/speedtest/pid "$T"/run/speedtest/child; do
        [ -f "$_p" ] && kill -KILL "$(cat "$_p" 2>/dev/null)" 2>/dev/null
    done
    pkill -f "$T/" 2>/dev/null
    rm -rf "$T"
}

mkdir -p "$T/lib" "$T/bin" "$T/shim" "$T/run" "$T/usrdata"
for f in "$ST_HERE"/shim/*; do cp "$f" "$T/shim/"; done
_sub="s|/usr/lib/qmanager|$T/lib|g; s|/usr/bin/qmanager_speedtest|$T/bin/qmanager_speedtest|g; s|/etc/profile|$T/profile|g; s|^#!/bin/sh|#!/usr/bin/env $ST_TEST_SH|"
for f in safe_tmp.sh speedtest_lib.sh schedule_guard.sh cgi_base.sh; do
    sed "$_sub" "$ST_ROOT/scripts/usr/lib/qmanager/$f" > "$T/lib/$f"
done
for f in qmanager_speedtest_run qmanager_speedtest_sched; do
    sed "$_sub" "$ST_ROOT/scripts/usr/bin/$f" > "$T/bin/$f"
    chmod +x "$T/bin/$f"
done
# not root in the sandbox: ownership checks pass for any non-symlink; run dir is $T/run
cat >> "$T/lib/safe_tmp.sh" <<EOT
qm_owned_by_root() { [ -L "\$1" ] && return 1; [ -e "\$1" ]; }
QM_RUN_DIR="$T/run"
EOT
: > "$T/profile"
mkdir -p "$T/cgi"
for f in speedtest_start.sh speedtest_status.sh speedtest_history.sh speedtest_check.sh; do
    sed "$_sub" "$ST_ROOT/scripts/www/cgi-bin/quecmanager/at_cmd/$f" > "$T/cgi/$f"
done

export PATH="$T/shim:$PATH"
export ST_TEST_UCI="$T/uci.db"
export ST_TEST_CRON="$T/cron.db"
export ST_HISTORY_FILE="$T/usrdata/speedtest_history.jsonl"
export ST_STATUS_JSON="$T/status.json"
export ST_ROUTE_FILE="$T/route"
export FAKE_ST_DELAY="${FAKE_ST_DELAY:-0.05}"
cp "$ST_HERE/fixtures/status.json" "$T/status.json"
# a default route, up (flags 0003)
printf 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\n' > "$T/route"
printf 'rmnet0\t00000000\t0100000A\t0003\t0\t0\t0\t00000000\n' >> "$T/route"

# st_source - load the sandboxed libs into the test shell (call after exporting ST_* tunables)
st_source() {
    . "$T/lib/safe_tmp.sh"
    . "$T/lib/speedtest_lib.sh"
    st_dir || { echo "sandbox: st_dir failed"; exit 2; }
}

# st_reload - re-read the libs after changing ST_* tunables
st_reload() {
    _ST_LIB_LOADED=""
    . "$T/lib/speedtest_lib.sh"
    st_dir || { echo "sandbox: st_dir failed"; exit 2; }
}

# wait_done <seconds> - until the run's pid file is gone (the run has been finalized)
wait_done() {
    _w=0
    _lim=$(($1 * 10))
    while [ -f "$ST_DIR/pid" ] && [ "$_w" -lt "$_lim" ]; do sleep 0.1; _w=$((_w + 1)); done
    [ ! -f "$ST_DIR/pid" ]
}

st_ok() { ST_PASS=$((ST_PASS + 1)); }
st_bad() {
    ST_FAIL=$((ST_FAIL + 1))
    printf 'FAIL %s: %s\n' "$ST_NAME" "$1"
    [ -n "${2:-}" ] && printf '       got : %s\n' "$2"
    [ -n "${3:-}" ] && printf '       want: %s\n' "$3"
}
eq() { if [ "$2" = "$3" ]; then st_ok; else st_bad "$1" "$2" "$3"; fi; }
yes() { _y="$1"; shift; if "$@" >/dev/null 2>&1; then st_ok; else st_bad "$_y"; fi; }
no() { _n="$1"; shift; if "$@" >/dev/null 2>&1; then st_bad "$_n (should have failed)"; else st_ok; fi; }
st_done() {
    printf '%s: %s passed, %s failed\n' "$ST_NAME" "$ST_PASS" "$ST_FAIL"
    [ "$ST_FAIL" -eq 0 ]
}
