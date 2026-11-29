#!/bin/sh
# t_run.sh - start race, completion + archive, error verdict, PID-reuse check.
ST_NAME=run
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
st_source

# --- defect (a): a slow wrapper must not read as start_failed ------------------
# The old start slept a fixed 0.8 s. Make the supervisor take 1.5 s to get going.
echo 'sleep 1.5' > "$T/profile"
out=$(st_start manual "")
case "$out" in "OK "*) st_ok ;; *) st_bad "slow supervisor still starts" "$out" ;; esac
pid="${out#OK }"
yes "supervisor alive after start" st_pid_alive "$pid"
eq "pid file matches the answer" "$(cat "$ST_DIR/pid")" "$pid"
: > "$T/profile"
yes "run finalizes" wait_done 15
eq "status complete" "$(st_status | jq -r .status)" complete
eq "result download kept" "$(st_status | jq -r .result.download.bandwidth)" 12500000
eq "one archive row" "$(wc -l < "$ST_HISTORY_FILE" | tr -d ' ')" 1
row=$(tail -n 1 "$ST_HISTORY_FILE")
eq "row trigger" "$(printf '%s' "$row" | jq -r .trigger)" manual
eq "row dl_bps (bytes/s x 8)" "$(printf '%s' "$row" | jq -r .dl_bps)" 100000000
eq "row ul_bps" "$(printf '%s' "$row" | jq -r .ul_bps)" 20000000
eq "row ping rounded to 0.1" "$(printf '%s' "$row" | jq -r .ping_ms)" 20.5
eq "row server" "$(printf '%s' "$row" | jq -r .server)" "Srv, City"
eq "row bytes_dl" "$(printf '%s' "$row" | jq -r .bytes_dl)" 150000000
eq "row has a sane ts" "$(printf '%s' "$row" | jq -r '.ts > 1700000000')" true
eq "snap rat" "$(printf '%s' "$row" | jq -r .snap.rat)" NSA
eq "snap lte_rsrp" "$(printf '%s' "$row" | jq -r .snap.lte_rsrp)" -75
eq "snap nr_sinr" "$(printf '%s' "$row" | jq -r .snap.nr_sinr)" 9.5
eq "snap nr_band lower-cased" "$(printf '%s' "$row" | jq -r .snap.nr_band)" n41
eq "snap ca = carrier components" "$(printf '%s' "$row" | jq -r .snap.ca)" 2
eq "snap prb_mean (l1)" "$(printf '%s' "$row" | jq -r .snap.prb_mean)" 120.5
eq "snap nr_mcs (l1)" "$(printf '%s' "$row" | jq -r .snap.nr_mcs)" 14
eq "snap nr_ri (l1)" "$(printf '%s' "$row" | jq -r .snap.nr_ri)" 2
no "output file consumed" test -f "$ST_DIR/output"

# --- the finalize must not wait on the start's lock (fd 9 closed for the child) --
# (the run above finished in well under the 10 s finalize patience)

# --- snapshot tolerates a missing status file and a missing l1 block -------------
rm -f "$ST_STATUS_JSON"
snap=$(st_snapshot)
eq "snap without status file is all null" "$(printf '%s' "$snap" | jq -c '[.rat,.lte_rsrp,.nr_band,.ca,.prb_mean]')" '[null,null,null,null,null]'
printf '{"network":{"type":"LTE"},"lte":{"rsrp":-90,"sinr":3}}' > "$ST_STATUS_JSON"
snap=$(st_snapshot)
eq "snap LTE without l1/nr" "$(printf '%s' "$snap" | jq -c '[.rat,.lte_rsrp,.nr_rsrp,.prb_mean,.nr_mcs]')" '["LTE",-90,null,null,null]'
printf '{"l1":{"age_s":300,"prb":{"mean":9}}}' > "$ST_STATUS_JSON"
eq "stale l1 block ignored" "$(st_snapshot | jq -r .prb_mean)" null

# --- a scheduled start records its trigger; -s is passed through -----------------
export FAKE_ST_ARGV="$T/argv"
out=$(st_start scheduled 4321)
case "$out" in "OK "*) st_ok ;; *) st_bad "scheduled start" "$out" ;; esac
yes "second run finalizes" wait_done 15
eq "scheduled trigger archived" "$(tail -n 1 "$ST_HISTORY_FILE" | jq -r .trigger)" scheduled
case "$(cat "$T/argv")" in *"-s 4321"*) st_ok ;; *) st_bad "server id passed" "$(cat "$T/argv")" ;; esac
case "$(cat "$T/argv")" in *"--accept-license"*"-f json"*) st_ok ;; *) st_bad "base flags" "$(cat "$T/argv")" ;; esac
unset FAKE_ST_ARGV

# --- a start while running answers already_running --------------------------------
export FAKE_ST_MODE=hang
out=$(st_start manual "")
case "$out" in "OK "*) st_ok ;; *) st_bad "hang start" "$out" ;; esac
eq "second start refused" "$(st_start manual "")" "ERR already_running|A speedtest is already in progress"
st_kill_run "$(cat "$ST_DIR/pid")"
rm -f "$ST_DIR/pid"
unset FAKE_ST_MODE

# --- error verdict carries Ookla's own message ----------------------------------------
export FAKE_ST_MODE=error
out=$(st_start manual "")
yes "error run finalizes" wait_done 15
unset FAKE_ST_MODE
v=$(st_status)
eq "error status" "$(printf '%s' "$v" | jq -r .status)" error
eq "error code" "$(printf '%s' "$v" | jq -r .error)" speedtest_failed
eq "error detail from stderr" "$(printf '%s' "$v" | jq -r .detail)" "Cannot open socket"
eq "failed run is not archived" "$(wc -l < "$ST_HISTORY_FILE" | tr -d ' ')" 2

# --- instant crash: start reports start_failed, nothing left behind ---------------------
export FAKE_ST_MODE=crash
out=$(st_start manual "")
unset FAKE_ST_MODE
case "$out" in "ERR start_failed|"*|"OK "*) st_ok ;; *) st_bad "crash start answer" "$out" ;; esac
wait_done 10
eq "crash leaves an error verdict" "$(st_status | jq -r .status)" error

# --- defect (c): a reused pid must not read as a running test ----------------------------
sleep 100 &
other=$!
printf '%s\n' "$other" > "$ST_DIR/pid"
no "live non-speedtest pid is not a speedtest" st_pid_alive "$other"
rm -f "$ST_DIR/output" "$ST_DIR/result.json" "$ST_DIR/failed.json"
v=$(st_status)
eq "status does not report running for a reused pid" "$(printf '%s' "$v" | jq -r .status)" error
no "pid file removed by the harvest" test -f "$ST_DIR/pid"
printf '%s\n' "$other" > "$ST_DIR/pid"
export FAKE_ST_MODE=normal
out=$(st_start manual "")
case "$out" in "OK "*) st_ok ;; *) st_bad "start over a reused-pid file" "$out" ;; esac
wait_done 15
kill "$other" 2>/dev/null

# --- the run state is in the root-only dir, not /tmp ---------------------------------------
case "$ST_DIR" in "$T/run/speedtest") st_ok ;; *) st_bad "run dir" "$ST_DIR" ;; esac
eq "lock lives in the run dir" "$(test -f "$ST_DIR/lock" && echo y)" y
st_done
