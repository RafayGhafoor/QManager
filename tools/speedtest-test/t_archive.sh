#!/bin/sh
# t_archive.sh - one append per test, 500-row cap with a rewrite only past 550, torn lines.
ST_NAME=archive
. "$(cd "$(dirname "$0")" && pwd)/lib.sh"
st_source
RESULT='{"type":"result","ping":{"jitter":1,"latency":20},"download":{"bandwidth":1000,"bytes":5},"upload":{"bandwidth":500,"bytes":2},"server":{"name":"S","location":"L"}}'
ST_META_TRIGGER=manual

# Count flash rewrites: wrap the durable writer.
rewrites=0
_orig_dw=$(type qm_durable_write >/dev/null 2>&1 && echo y)
qm_durable_write_real() { _qm_replace "$1" "${2:-0644}" 1; }
qm_durable_write() { rewrites=$((rewrites + 1)); qm_durable_write_real "$@"; }

# 1) appends only: no rewrite below the trim threshold
i=0
while [ "$i" -lt 5 ]; do st_archive "$RESULT"; i=$((i + 1)); done
eq "5 rows appended" "$(wc -l < "$ST_HISTORY_FILE" | tr -d ' ')" 5
eq "no rewrite below the threshold" "$rewrites" 0

# 2) defaults: 550 rows + 1 -> trimmed to 500 with ONE rewrite
rm -f "$ST_HISTORY_FILE"
n=1
while [ "$n" -le 550 ]; do
    printf '{"ts":%s,"trigger":"manual","dl_bps":%s}\n' "$((1700000000 + n))" "$n"
    n=$((n + 1))
done > "$ST_HISTORY_FILE"
rewrites=0
st_archive "$RESULT"
eq "trimmed to the cap" "$(wc -l < "$ST_HISTORY_FILE" | tr -d ' ')" 500
eq "exactly one flash rewrite" "$rewrites" 1
eq "oldest rows dropped" "$(head -n 1 "$ST_HISTORY_FILE" | jq -r .dl_bps)" 52
eq "newest row kept last" "$(tail -n 1 "$ST_HISTORY_FILE" | jq -r .dl_bps)" 8000
# right at the threshold (550 rows) there is NO rewrite
rm -f "$ST_HISTORY_FILE"
n=1; while [ "$n" -le 549 ]; do printf '{"ts":1700000001,"trigger":"manual","dl_bps":1}\n'; n=$((n + 1)); done > "$ST_HISTORY_FILE"
rewrites=0
st_archive "$RESULT"
eq "550 rows is allowed" "$(wc -l < "$ST_HISTORY_FILE" | tr -d ' ')" 550
eq "no rewrite at 550" "$rewrites" 0

# 3) small caps behave the same way
export ST_HIST_KEEP=5 ST_HIST_TRIM_AT=8
st_reload
qm_durable_write() { rewrites=$((rewrites + 1)); qm_durable_write_real "$@"; }
rm -f "$ST_HISTORY_FILE"; rewrites=0
i=1
while [ "$i" -le 10 ]; do
    RES=$(printf '%s' "$RESULT" | jq -c ".download.bandwidth = $i")
    st_archive "$RES"; i=$((i + 1))
done
eq "10 appends, trimmed at 9 then regrown" "$(wc -l < "$ST_HISTORY_FILE" | tr -d ' ')" 6
eq "one rewrite" "$rewrites" 1
eq "newest is the 10th" "$(tail -n 1 "$ST_HISTORY_FILE" | jq -r .dl_bps)" 80
eq "oldest kept is the 5th" "$(head -n 1 "$ST_HISTORY_FILE" | jq -r .dl_bps)" 40

# 4) a torn last line never reaches the API; the array is valid JSON
printf '{"ts":1,"trigger":"manual","dl_b' >> "$ST_HISTORY_FILE"
eq "history json is valid (5 lines read, torn one dropped)" "$(st_hist_json | jq -r length)" 4
eq "history json rows newest last" "$(st_hist_json | jq -r '.[-1].dl_bps')" 80
rm -f "$ST_HISTORY_FILE"
eq "empty archive is []" "$(st_hist_json)" "[]"

# 5) an unset clock archives ts 0 (never a 1970 time on a chart)
st_now() { echo 100; }
st_archive "$RESULT"
eq "insane clock -> ts 0" "$(tail -n 1 "$ST_HISTORY_FILE" | jq -r .ts)" 0
st_now() { date +%s; }

# 6) clear
yes "clear" st_hist_clear
no "archive removed" test -e "$ST_HISTORY_FILE"
st_done
