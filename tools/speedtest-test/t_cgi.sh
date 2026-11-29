#!/bin/sh
# t_cgi.sh - the CGIs on top of the lib (envelope, validation, schedule POST).
ST_NAME=cgi
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
st_source
export _SKIP_AUTH=1

# cgi <script> <METHOD> [body] -> response body (headers stripped)
cgi() {
    _s="$1"; _m="$2"; _b="$3"
    if [ -n "$_b" ]; then
        printf '%s' "$_b" | REQUEST_METHOD="$_m" CONTENT_LENGTH="${#_b}" "$ST_TEST_SH" "$T/cgi/$_s" | sed '1,/^$/d'
    else
        REQUEST_METHOD="$_m" "$ST_TEST_SH" "$T/cgi/$_s" </dev/null | sed '1,/^$/d'
    fi
}

eq "check available" "$(cgi speedtest_check.sh GET | jq -r .available)" true
eq "idle status" "$(cgi speedtest_status.sh GET | jq -r .status)" idle

# start (manual) -> status running with a progress line -> complete
out=$(cgi speedtest_start.sh POST '{"server_id":"12; rm -rf /"}')
eq "start ok (non-numeric server id dropped)" "$(printf '%s' "$out" | jq -r .success)" true
eq "pid is numeric" "$(printf '%s' "$out" | jq -r '.pid | type')" number
eq "second start refused" "$(cgi speedtest_start.sh POST '{}' | jq -r .error)" already_running
saw=""
i=0
while [ "$i" -lt 100 ]; do
    r=$(cgi speedtest_status.sh GET)
    [ "$(printf '%s' "$r" | jq -r .status)" = running ] && [ "$(printf '%s' "$r" | jq -r '.progress.type // empty')" = download ] && saw=y
    [ "$(printf '%s' "$r" | jq -r .status)" = complete ] && break
    sleep 0.1; i=$((i + 1))
done
eq "a running poll carried a download progress line" "$saw" y
eq "complete" "$(printf '%s' "$r" | jq -r .status)" complete
eq "complete carries the result" "$(printf '%s' "$r" | jq -r .result.type)" result
eq "status wrong method still JSON (GET ok)" "$(cgi speedtest_start.sh GET | jq -r .error)" method_not_allowed

# history
h=$(cgi speedtest_history.sh GET)
eq "history rows" "$(printf '%s' "$h" | jq -r '.rows | length')" 1
eq "history schedule default off" "$(printf '%s' "$h" | jq -r .schedule.enabled)" false
eq "history default interval" "$(printf '%s' "$h" | jq -r .schedule.interval_h)" 6
eq "history next_ts null while off" "$(printf '%s' "$h" | jq -r .schedule.next_ts)" null
eq "set_schedule rejects a bad interval" "$(cgi speedtest_history.sh POST '{"action":"set_schedule","enabled":true,"interval_h":3}' | jq -r .error)" invalid_value
eq "set_schedule rejects a non-boolean" "$(cgi speedtest_history.sh POST '{"action":"set_schedule","enabled":"yes","interval_h":6}' | jq -r .error)" invalid_value
no "nothing written on rejection" grep -q schedule_enabled "$T/uci.db"
r=$(cgi speedtest_history.sh POST '{"action":"set_schedule","enabled":true,"interval_h":12}')
eq "set_schedule ok" "$(printf '%s' "$r" | jq -r .schedule.interval_h)" 12
eq "set_schedule enabled" "$(printf '%s' "$r" | jq -r .schedule.enabled)" true
eq "uci enabled" "$(uci -q get quecmanager.speedtest.schedule_enabled)" 1
eq "uci interval" "$(uci -q get quecmanager.speedtest.schedule_interval_h)" 12
yes "cron line installed" grep -q "17 \* \* \* \* .*qmanager_speedtest_sched" "$T/cron.db"
cgi speedtest_history.sh POST '{"action":"set_schedule","enabled":false,"interval_h":12}' >/dev/null
eq "uci disabled" "$(uci -q get quecmanager.speedtest.schedule_enabled)" 0
no "cron line removed" grep -q qmanager_speedtest_sched "$T/cron.db"
eq "unknown action" "$(cgi speedtest_history.sh POST '{"action":"x"}' | jq -r .error)" invalid_action
eq "clear_history" "$(cgi speedtest_history.sh POST '{"action":"clear_history"}' | jq -r .success)" true
eq "rows empty after clear" "$(cgi speedtest_history.sh GET | jq -r '.rows | length')" 0
st_done
