#!/bin/sh
# t_sched.sh - schedule decision matrix, the cron worker end to end, cron line management.
ST_NAME=sched
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
st_source

NOW=1795800000
st_now() { echo "$NOW"; }
uci set quecmanager.speedtest.schedule_enabled=1
uci set quecmanager.speedtest.schedule_interval_h=6
reset() { rm -f "$ST_DIR/last_manual" "$ST_DIR/last_scheduled" "$ST_DIR/pid" "$ST_HISTORY_FILE"; }

reset
eq "due: nothing ran yet" "$(st_sched_decide)" run

uci set quecmanager.speedtest.schedule_enabled=0
eq "disabled" "$(st_sched_decide)" "skip disabled"
uci set quecmanager.speedtest.schedule_enabled=1

# interval: 6 h, 10 min slack -> due at 21000 s
echo "$((NOW - 3600))" > "$ST_DIR/last_scheduled"
eq "scheduled 1 h ago: not due" "$(st_sched_decide)" "skip not_due"
echo "$((NOW - 20999))" > "$ST_DIR/last_scheduled"
eq "just under interval-slack: not due" "$(st_sched_decide)" "skip not_due"
echo "$((NOW - 21000))" > "$ST_DIR/last_scheduled"
eq "at interval-slack: due" "$(st_sched_decide)" run
uci set quecmanager.speedtest.schedule_interval_h=2
echo "$((NOW - 6600))" > "$ST_DIR/last_scheduled"
eq "2 h interval due after 1 h 50" "$(st_sched_decide)" run
echo "$((NOW - 6000))" > "$ST_DIR/last_scheduled"
eq "2 h interval not due after 1 h 40" "$(st_sched_decide)" "skip not_due"
uci set quecmanager.speedtest.schedule_interval_h=7
echo "$((NOW - 21000))" > "$ST_DIR/last_scheduled"
eq "invalid interval falls back to 6 h" "$(st_sched_decide)" run
uci set quecmanager.speedtest.schedule_interval_h=6

# manual test in the last 30 min
rm -f "$ST_DIR/last_scheduled"
echo "$((NOW - 1799))" > "$ST_DIR/last_manual"
eq "manual 29 min ago: yield" "$(st_sched_decide)" "skip recent_manual"
echo "$((NOW - 1800))" > "$ST_DIR/last_manual"
eq "manual 30 min ago: go" "$(st_sched_decide)" run
echo "$((NOW + 500))" > "$ST_DIR/last_manual"
eq "manual stamp in the future (clock moved) is ignored" "$(st_sched_decide)" run
reset

# WAN
printf 'Iface\tDestination\tGateway\tFlags\n' > "$T/route"
printf 'br-lan\t0001A8C0\t00000000\t0001\n' >> "$T/route"
eq "no default route" "$(st_sched_decide)" "skip no_wan"
printf 'rmnet0\t00000000\t0100000A\t0002\n' >> "$T/route"
eq "default route that is not UP" "$(st_sched_decide)" "skip no_wan"
printf 'rmnet0\t00000000\t0100000A\t0003\n' >> "$T/route"
eq "default route up" "$(st_sched_decide)" run

# clock
st_now() { echo 100; }
eq "1970 clock" "$(st_sched_decide)" "skip clock"
st_now() { echo "$NOW"; }

# a running test (live pid whose cmdline names speedtest)
mkdir -p "$T/hold"; printf '#!/bin/sh\nsleep 60\n' > "$T/hold/speedtest_hold"
"$ST_TEST_SH" "$T/hold/speedtest_hold" &
hold=$!
echo "$hold" > "$ST_DIR/pid"
eq "test running" "$(st_sched_decide)" "skip running"
kill "$hold"; rm -f "$ST_DIR/pid"

# not installed
_p="$PATH"; PATH="$(printf '%s' "$PATH" | sed "s|$T/shim:||")"
mkdir -p "$T/shim2"; for f in flock jsonfilter uci crontab; do cp "$T/shim/$f" "$T/shim2/"; done
PATH="$T/shim2:$PATH"
eq "binary missing" "$(st_sched_decide)" "skip not_installed"
PATH="$_p"

# last scheduled run is recovered from the archive after a reboot (no stamp)
reset
printf '{"ts":%s,"trigger":"scheduled","dl_bps":1}\n{"ts":%s,"trigger":"manual","dl_bps":1}\n' "$((NOW - 3600))" "$((NOW - 7200))" > "$ST_HISTORY_FILE"
eq "last scheduled from archive" "$(st_last_ts scheduled)" "$((NOW - 3600))"
eq "last manual from archive" "$(st_last_ts manual)" "$((NOW - 7200))"
eq "not due from the archive's scheduled row" "$(st_sched_decide)" "skip not_due"

# next_ts
eq "schedule json" "$(st_sched_json)" "{\"enabled\":true,\"interval_h\":6,\"next_ts\":$((NOW - 3600 + 21600))}"
reset
eq "schedule json before any run" "$(st_sched_json)" '{"enabled":true,"interval_h":6,"next_ts":null}'

# --- the cron worker, end to end (real clock now) --------------------------------------
unset -f st_now 2>/dev/null
st_now() { date +%s; }
reset
export QM_TIMER_GUARD_BYPASS=1
"$T/bin/qmanager_speedtest_sched"
yes "worker started a scheduled run" test -f "$ST_DIR/pid"
yes "run finalizes" wait_done 15
eq "archived as scheduled" "$(tail -n 1 "$ST_HISTORY_FILE" | jq -r .trigger)" scheduled
"$T/bin/qmanager_speedtest_sched"
no "second tick right after: not due, nothing started" test -f "$ST_DIR/pid"
eq "still one row" "$(wc -l < "$ST_HISTORY_FILE" | tr -d ' ')" 1
unset QM_TIMER_GUARD_BYPASS

# clock-step guard: boot not settled -> clean skip
reset
QM_TEST_UPTIME=10 "$T/bin/qmanager_speedtest_sched"
no "unsettled boot starts nothing" test -f "$ST_DIR/pid"
QM_TEST_YEAR=1970 QM_TEST_UPTIME=9999 "$T/bin/qmanager_speedtest_sched"
no "1970 clock starts nothing" test -f "$ST_DIR/pid"
uci set quecmanager.speedtest.schedule_enabled=0
QM_TEST_UPTIME=9999 "$T/bin/qmanager_speedtest_sched"
no "disabled starts nothing" test -f "$ST_DIR/pid"
uci set quecmanager.speedtest.schedule_enabled=1

# --- cron line management ---------------------------------------------------------------------
printf '0 4 * * * /usr/bin/qmanager_scheduled_reboot  # qmanager_scheduled_reboot\n' > "$T/cron.db"
st_cron_set 1; st_cron_set 1
eq "one speedtest line after two enables" "$(grep -c qmanager_speedtest_sched "$T/cron.db")" 1
eq "the line (command + marker) is single" "$(grep -c '^17 \* \* \* \* ' "$T/cron.db")" 1
yes "other jobs kept" grep -q qmanager_scheduled_reboot "$T/cron.db"
st_cron_set 0
eq "removed on disable" "$(grep -c qmanager_speedtest_sched "$T/cron.db")" 0
yes "other jobs still kept" grep -q qmanager_scheduled_reboot "$T/cron.db"
st_done
