#!/bin/sh
# t_watchdog.sh - hung runs are killed and recorded as `timeout`; a wedged start is killed.
ST_NAME=watchdog
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
export ST_MAX_RUN_S=30 ST_STALL_S=3
st_source

alive() { kill -0 "$1" 2>/dev/null; }

# --- stall: Ookla stops writing --------------------------------------------------
export FAKE_ST_MODE=hang
out=$(st_start manual "")
yes "hang run started" test "${out#OK }" != "$out"
child=$(cat "$ST_DIR/child")
yes "child alive" alive "$child"
t0=$(date +%s)
yes "stall run finalized by the watchdog" wait_done 20
el=$(( $(date +%s) - t0 ))
[ "$el" -le 12 ] && st_ok || st_bad "stall kill took too long" "$el"
no "hung child is dead" alive "$child"
v=$(st_status)
eq "stall verdict status" "$(printf '%s' "$v" | jq -r .status)" error
eq "stall verdict code" "$(printf '%s' "$v" | jq -r .error)" timeout
case "$(printf '%s' "$v" | jq -r .detail)" in *"no output"*) st_ok ;; *) st_bad "stall detail" "$v" ;; esac
eq "timeout is not archived" "$(test -s "$ST_HISTORY_FILE" && echo y || echo n)" n

# --- total ceiling: output keeps flowing but the run never ends -------------------
export FAKE_ST_MODE=stream ST_MAX_RUN_S=4 ST_STALL_S=30
out=$(st_start manual "")
child=$(cat "$ST_DIR/child")
yes "stream run finalized by the ceiling" wait_done 20
no "streaming child is dead" alive "$child"
v=$(st_status)
eq "ceiling verdict code" "$(printf '%s' "$v" | jq -r .error)" timeout
case "$(printf '%s' "$v" | jq -r .detail)" in *"exceeded"*) st_ok ;; *) st_bad "ceiling detail" "$v" ;; esac

# --- a TERM-immune Ookla is escalated to KILL --------------------------------------
export FAKE_ST_MODE=hang-immune ST_STALL_S=2 ST_MAX_RUN_S=30
out=$(st_start manual "")
child=$(cat "$ST_DIR/child")
yes "immune run finalized" wait_done 25
no "TERM-immune child is dead" alive "$child"
eq "immune verdict" "$(st_status | jq -r .error)" timeout

# --- start gives up on a supervisor that never gets ready, and kills it ---------------
unset FAKE_ST_MODE
echo "echo \$\$ > $T/prof.pid; sleep 30" > "$T/profile"
export ST_START_TICKS=5
st_reload
out=$(st_start manual "")
case "$out" in "ERR start_failed|Speedtest did not start in time") st_ok ;; *) st_bad "wedged start answer" "$out" ;; esac
no "pid file removed after the wedged start" test -f "$ST_DIR/pid"
sleep 1
no "wedged supervisor was killed" alive "$(cat "$T/prof.pid")"
pkill -f "sleep 30" 2>/dev/null
: > "$T/profile"
# the next start works
export ST_START_TICKS=25
st_reload
out=$(st_start manual "")
case "$out" in "OK "*) st_ok ;; *) st_bad "start after a wedged one" "$out" ;; esac
wait_done 15
st_done
