#!/bin/sh
# =============================================================================
# speedtest_lib.sh — Ookla speed test: run state, start path, archive, schedule
# =============================================================================
# One place for everything the speed test touches, shared by:
#   speedtest_start.sh      (manual start, POST)
#   speedtest_status.sh     (poll, GET)
#   speedtest_history.sh    (archive + schedule, GET/POST)
#   qmanager_speedtest_run  (the supervisor that owns one Ookla process)
#   qmanager_speedtest_sched (hourly cron decision, scheduled start)
# Contract and invariants: docs/features/speedtest.md.
#
# Run state lives in the ROOT-ONLY run dir (safe_tmp.sh, B4.1), never in /tmp:
#   $QM_RUN_DIR/speedtest/  (0700)
#     lock         flock target (fd 9) shared by start, harvest and finalize
#     pid          the supervisor's pid (written by the spawner from $!)
#     meta         trigger=manual|scheduled / server=<id>   (read by the supervisor)
#     ready        the supervisor launched Ookla
#     child        Ookla's pid (so a failed start can kill it)
#     output       Ookla NDJSON progress          error  Ookla stderr
#     timeout      watchdog marker (reason text)  cancelled  supervisor got TERM
#     result.json  the finished run (compact)     failed.json  the verdict of a failed run
#     last_manual / last_scheduled   epoch of the last start of each kind
#
# The archive (one JSON row per COMPLETED test, flash) is
# /usrdata/qmanager/speedtest_history.jsonl, appended with `>>` (one append per
# test) and trimmed by a durable rewrite only past ST_HIST_TRIM_AT rows.
#
# BusyBox ash, POSIX only. No `stat`. jq only on cold paths (start, finalize,
# CGI POST); the status poll uses printf/read/grep only.
# Install location: /usr/lib/qmanager/speedtest_lib.sh
# =============================================================================

[ -n "$_ST_LIB_LOADED" ] && return 0
_ST_LIB_LOADED=1

[ -f /usr/lib/qmanager/safe_tmp.sh ] && . /usr/lib/qmanager/safe_tmp.sh

# Logging falls back to no-ops when the caller did not source qlog.sh.
command -v qlog_info >/dev/null 2>&1 || qlog_info() { :; }
command -v qlog_warn >/dev/null 2>&1 || qlog_warn() { :; }
command -v qlog_error >/dev/null 2>&1 || qlog_error() { :; }

# --- Tunables (env-overridable so tools/speedtest-test can shrink them) -------
ST_SUPERVISOR="${ST_SUPERVISOR:-/usr/bin/qmanager_speedtest_run}"
ST_HISTORY_FILE="${ST_HISTORY_FILE:-/usrdata/qmanager/speedtest_history.jsonl}"
# Last scheduled START, on flash: failed runs are never archived, so without it a
# failing schedule would retry every hour after a reboot. One write per run.
ST_SCHED_STAMP="${ST_SCHED_STAMP:-${ST_HISTORY_FILE%/*}/speedtest_last_scheduled}"
ST_STATUS_JSON="${ST_STATUS_JSON:-/tmp/qmanager_status.json}"
ST_ROUTE_FILE="${ST_ROUTE_FILE:-/proc/net/route}"
ST_MAX_RUN_S="${ST_MAX_RUN_S:-150}"        # hard ceiling for one run
ST_STALL_S="${ST_STALL_S:-45}"             # no new output for this long = hung
ST_START_TICKS="${ST_START_TICKS:-25}"     # start waits ticks x 0.2 s for the supervisor
ST_HIST_KEEP="${ST_HIST_KEEP:-500}"
ST_HIST_TRIM_AT="${ST_HIST_TRIM_AT:-550}"
ST_MANUAL_QUIET_S="${ST_MANUAL_QUIET_S:-1800}"   # scheduled runs yield to a manual one this recent
ST_SLACK_S="${ST_SLACK_S:-600}"            # hourly cron + a ~1 min test: fire 10 min early, not 1 h late
ST_SANE_EPOCH=1700000000
ST_CRON_MARKER="# qmanager_speedtest_sched"
ST_CRON_BIN="${ST_CRON_BIN:-/usr/bin/qmanager_speedtest_sched}"

ST_DIR=""

# st_dir — resolve and create the root-only run dir, set the file names.
# Returns 1 when it cannot be made trustworthy (callers must not run then).
st_dir() {
    [ -n "$ST_DIR" ] && [ -d "$ST_DIR" ] && return 0
    command -v qm_run_dir >/dev/null 2>&1 || return 1
    _st_rd=$(qm_run_dir 2>/dev/null)
    [ -n "$_st_rd" ] || return 1
    ST_DIR="$_st_rd/speedtest"
    if ! qm_root_dir "$ST_DIR" 0700; then
        ST_DIR=""
        return 1
    fi
    ST_LOCK="$ST_DIR/lock"
    ST_PID_FILE="$ST_DIR/pid"
    ST_META="$ST_DIR/meta"
    ST_READY="$ST_DIR/ready"
    ST_CHILD="$ST_DIR/child"
    ST_OUT="$ST_DIR/output"
    ST_ERR="$ST_DIR/error"
    ST_TIMEOUT="$ST_DIR/timeout"
    # Radio snapshot taken mid-download (the poller's L1 block describes the
    # saturated link only while the test is still pulling data).
    ST_SNAP="$ST_DIR/snap"
    ST_CANCEL="$ST_DIR/cancelled"
    ST_RESULT="$ST_DIR/result.json"
    ST_FAILED="$ST_DIR/failed.json"
    [ -e "$ST_LOCK" ] || : > "$ST_LOCK" 2>/dev/null
    return 0
}

# --- Small helpers -------------------------------------------------------------

# st_mono_set — set ST_MONO to seconds of uptime (monotonic: a clock step, which
# on this board jumps 1970 -> now, must never fire the watchdog). No fork.
# Falls back to the wall clock on a host without /proc/uptime (dev machine).
st_mono_set() {
    ST_MONO=""
    if [ -r /proc/uptime ]; then
        read -r ST_MONO _st_rest < /proc/uptime 2>/dev/null
        ST_MONO="${ST_MONO%%.*}"
    fi
    case "$ST_MONO" in
        ''|*[!0-9]*) ST_MONO=$(date +%s) ;;
    esac
}

# st_now — wall-clock epoch (a function so tests can pin it).
st_now() {
    date +%s
}

# st_flock_wait <fd> <seconds> — BusyBox flock has no -w; poll `flock -x -n`.
st_flock_wait() {
    _sfw_fd="$1"
    _sfw_tries=$(($2 * 5))
    _sfw_n=0
    while [ "$_sfw_n" -lt "$_sfw_tries" ]; do
        if flock -x -n "$_sfw_fd" 2>/dev/null; then return 0; fi
        sleep 0.2
        _sfw_n=$((_sfw_n + 1))
    done
    return 1
}

# st_cmdline <pid> — the process's command line, NULs as spaces. On a host
# without procfs (a dev machine; never the router) it falls back to ps.
st_cmdline() {
    if [ -d /proc/self ]; then
        tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null
    else
        ps -o command= -p "$1" 2>/dev/null
    fi
}

# st_pid_alive <pid> — alive AND still a speed test. `kill -0` alone says yes to
# whatever process inherited a reused pid (a finished test whose pid file lingers
# after a crash), so the command line must name speedtest too. The supervisor is
# qmanager_speedtest_run and the binary is speedtest: both contain the word.
st_pid_alive() {
    case "$1" in ''|*[!0-9]*) return 1 ;; esac
    [ "$1" -gt 1 ] 2>/dev/null || return 1
    kill -0 "$1" 2>/dev/null || return 1
    _spa_cl=$(st_cmdline "$1")
    case "$_spa_cl" in
        *speedtest*) return 0 ;;
    esac
    return 1
}

# st_load_pid — ST_PID = the pid file's first line (digits only), or empty.
st_load_pid() {
    ST_PID=""
    [ -f "$ST_PID_FILE" ] || return 1
    read -r ST_PID _st_rest < "$ST_PID_FILE" 2>/dev/null
    case "$ST_PID" in
        ''|*[!0-9]*) ST_PID=""; return 1 ;;
    esac
    return 0
}

# st_meta_load — ST_META_TRIGGER / ST_META_SERVER from the meta file, validated.
st_meta_load() {
    ST_META_TRIGGER="manual"
    ST_META_SERVER=""
    [ -f "$ST_META" ] || return 0
    while IFS='=' read -r _sm_k _sm_v; do
        case "$_sm_k" in
            trigger)
                case "$_sm_v" in manual|scheduled) ST_META_TRIGGER="$_sm_v" ;; esac
                ;;
            server)
                case "$_sm_v" in ''|*[!0-9]*) ;; *) ST_META_SERVER="$_sm_v" ;; esac
                ;;
        esac
    done < "$ST_META"
}

# st_kill_run — stop the supervisor and Ookla (used when a start gives up).
st_kill_run() {
    _skr_sup="$1"
    _skr_child=""
    [ -f "$ST_CHILD" ] && read -r _skr_child _st_rest < "$ST_CHILD" 2>/dev/null
    [ -n "$_skr_sup" ] && kill -TERM "$_skr_sup" 2>/dev/null
    sleep 0.5
    [ -n "$_skr_sup" ] && kill -0 "$_skr_sup" 2>/dev/null && kill -KILL "$_skr_sup" 2>/dev/null
    # The child pid is only trusted while it still names speedtest.
    if [ -n "$_skr_child" ] && st_pid_alive "$_skr_child"; then
        kill -TERM "$_skr_child" 2>/dev/null
        sleep 0.5
        kill -0 "$_skr_child" 2>/dev/null && kill -KILL "$_skr_child" 2>/dev/null
    fi
    return 0
}

# =============================================================================
# FINALIZE — turn the output file into a verdict (+ archive row)
# =============================================================================

# _st_record_failure <code> <fallback detail> [use_stderr=1]
# Saves the verdict as failed.json and prints it. The detail is Ookla's own last
# "level":"error" log line (e.g. "Cannot open socket") when there is one.
_st_record_failure() {
    _rf_detail=""
    if [ "${3:-1}" = "1" ] && [ -f "$ST_ERR" ]; then
        _rf_detail=$(grep '"level":"error"' "$ST_ERR" 2>/dev/null | tail -n 1 | jq -r '.message // empty' 2>/dev/null)
    fi
    [ -n "$_rf_detail" ] || _rf_detail="$2"
    _rf_v=$(jq -cn --arg e "$1" --arg d "$_rf_detail" '{status:"error",error:$e,detail:$d}' 2>/dev/null)
    [ -n "$_rf_v" ] || _rf_v='{"status":"error","error":"speedtest_failed","detail":"Speedtest failed"}'
    # tmp + rename: failed.json is read without the lock by later pollers.
    printf '%s\n' "$_rf_v" > "$ST_FAILED.tmp" 2>/dev/null && mv -f "$ST_FAILED.tmp" "$ST_FAILED" 2>/dev/null
    printf '%s\n' "$_rf_v"
}

# _st_print_cached — the verdict of a finished run: complete, error, or a generic error.
_st_print_cached() {
    _pc_r=""
    if [ -s "$ST_RESULT" ]; then
        read -r _pc_r < "$ST_RESULT" 2>/dev/null
    fi
    case "$_pc_r" in
        "{"*)
            printf '{"status":"complete","result":%s}\n' "$_pc_r"
            return 0
            ;;
    esac
    _pc_f=""
    if [ -s "$ST_FAILED" ]; then
        read -r _pc_f < "$ST_FAILED" 2>/dev/null
    fi
    case "$_pc_f" in
        "{"*)
            printf '%s\n' "$_pc_f"
            return 0
            ;;
    esac
    printf '%s\n' '{"status":"error","error":"speedtest_failed","detail":"Process exited without producing results"}'
}

# _st_num <jsonfilter path> — a number from the live status snapshot, or `null`.
_st_num() {
    _sn_v=""
    [ -f "$ST_STATUS_JSON" ] && _sn_v=$(jsonfilter -i "$ST_STATUS_JSON" -e "$1" 2>/dev/null)
    case "$_sn_v" in
        ''|*[!0-9.-]*) printf 'null' ;;
        *) printf '%s' "$_sn_v" ;;
    esac
}

# _st_str <jsonfilter path> — a short token from the snapshot as a JSON string, or `null`.
_st_str() {
    _ss_v=""
    [ -f "$ST_STATUS_JSON" ] && _ss_v=$(jsonfilter -i "$ST_STATUS_JSON" -e "$1" 2>/dev/null)
    case "$_ss_v" in
        ''|*[!A-Za-z0-9-]*) printf 'null' ;;
        *) printf '"%s"' "$_ss_v" ;;
    esac
}

# st_snapshot — the radio conditions at completion, as one JSON object, built
# from /tmp/qmanager_status.json with jsonfilter (no jq). Every field tolerates
# absence (`null`), including the L1 block, which exists only when the poller's
# l1_stats sampling is on and fresh.
st_snapshot() {
    _sp_rat=$(_st_str '@.network.type')
    case "$_sp_rat" in
        '"5G-NSA"') _sp_rat='"NSA"' ;;
        '"5G-SA"') _sp_rat='"SA"' ;;
    esac
    _sp_band=""
    [ -f "$ST_STATUS_JSON" ] && _sp_band=$(jsonfilter -i "$ST_STATUS_JSON" -e '@.nr.band' 2>/dev/null)
    case "$_sp_band" in
        ''|*[!A-Za-z0-9]*) _sp_band='null' ;;
        *) _sp_band=$(printf '"%s"' "$_sp_band" | tr 'A-Z' 'a-z') ;;
    esac
    _sp_ca="null"
    if [ -f "$ST_STATUS_JSON" ]; then
        _sp_n=$(jsonfilter -i "$ST_STATUS_JSON" -e '@.network.carrier_components[*].type' 2>/dev/null | wc -l)
        _sp_n=$((_sp_n + 0))
        [ "$_sp_n" -gt 0 ] && _sp_ca="$_sp_n"
    fi
    # The L1 block is only believed while its own age says it is fresh.
    _sp_l1="1"
    _sp_age=$(_st_num '@.l1.age_s')
    case "$_sp_age" in
        null) _sp_l1="" ;;
        *.*) _sp_l1="" ;;
        *) [ "$_sp_age" -gt 60 ] && _sp_l1="" ;;
    esac
    if [ -n "$_sp_l1" ]; then
        _sp_prb=$(_st_num '@.l1.prb.mean')
        _sp_mcs=$(_st_num '@.l1.nr.mcs')
        _sp_ri=$(_st_num '@.l1.nr.ri')
    else
        _sp_prb="null"
        _sp_mcs="null"
        _sp_ri="null"
    fi
    printf '{"rat":%s,"lte_rsrp":%s,"lte_sinr":%s,"nr_rsrp":%s,"nr_sinr":%s,"nr_band":%s,"ca":%s,"prb_mean":%s,"nr_mcs":%s,"nr_ri":%s}' \
        "$_sp_rat" "$(_st_num '@.lte.rsrp')" "$(_st_num '@.lte.sinr')" \
        "$(_st_num '@.nr.rsrp')" "$(_st_num '@.nr.sinr')" "$_sp_band" "$_sp_ca" \
        "$_sp_prb" "$_sp_mcs" "$_sp_ri"
}

# st_hist_trim — keep the newest ST_HIST_KEEP rows once the file passes
# ST_HIST_TRIM_AT. The file is on flash, so the rewrite is rare (one per
# TRIM_AT - KEEP tests) and durable (temp in the run dir, sync, rename).
st_hist_trim() {
    [ -f "$ST_HISTORY_FILE" ] || return 0
    _ht_n=$(wc -l < "$ST_HISTORY_FILE" 2>/dev/null)
    _ht_n=$((${_ht_n:-0} + 0))
    [ "$_ht_n" -gt "$ST_HIST_TRIM_AT" ] || return 0
    _ht_tmp="$ST_DIR/hist.tmp"
    tail -n "$ST_HIST_KEEP" "$ST_HISTORY_FILE" > "$_ht_tmp" 2>/dev/null
    if [ -s "$_ht_tmp" ]; then
        qm_durable_write "$ST_HISTORY_FILE" 0644 < "$_ht_tmp" || qlog_warn "Speedtest archive trim failed"
    fi
    rm -f "$_ht_tmp"
    return 0
}

# st_archive <compact result line> — append ONE row for a completed test.
# `ts` is 0 when the clock was never set (1970): a row without a time is still
# a result, but it must not be placed on a time axis.
st_archive() {
    _ar_dir="${ST_HISTORY_FILE%/*}"
    [ -d "$_ar_dir" ] || mkdir -p "$_ar_dir" 2>/dev/null || return 1
    _ar_ts=$(st_now)
    case "$_ar_ts" in ''|*[!0-9]*) _ar_ts=0 ;; esac
    [ "$_ar_ts" -ge "$ST_SANE_EPOCH" ] || _ar_ts=0
    _ar_snap=""
    [ -s "$ST_SNAP" ] && read -r _ar_snap < "$ST_SNAP" 2>/dev/null
    case "$_ar_snap" in '{'*'}') ;; *) _ar_snap=$(st_snapshot) ;; esac
    _ar_row=$(printf '%s' "$1" | jq -c --argjson ts "$_ar_ts" --arg trig "$ST_META_TRIGGER" --argjson snap "$_ar_snap" '
        def r1: ((. * 10) + 0.5 | floor) / 10;
        {ts: $ts, trigger: $trig,
         dl_bps: (((.download.bandwidth // 0) * 8) | floor),
         ul_bps: (((.upload.bandwidth // 0) * 8) | floor),
         ping_ms: ((.ping.latency // 0) | r1),
         jitter_ms: ((.ping.jitter // 0) | r1),
         server: ([.server.name, .server.location] | map(select(. != null and . != "")) | join(", ")),
         bytes_dl: (.download.bytes // 0),
         bytes_ul: (.upload.bytes // 0),
         snap: $snap}' 2>/dev/null)
    if [ -z "$_ar_row" ]; then
        qlog_warn "Speedtest archive: could not build a row"
        return 1
    fi
    printf '%s\n' "$_ar_row" >> "$ST_HISTORY_FILE" || return 1
    st_hist_trim
    return 0
}

# _st_finalize_core — the ONE place a run becomes a verdict. Caller holds the
# lock. Prints the verdict JSON line. Called by the supervisor when Ookla exits,
# and by the status CGI / a start for a run whose supervisor died without
# finalizing (a crash, a power cut): idempotent by construction, because it
# consumes the output file and removes the pid file LAST.
_st_finalize_core() {
    st_meta_load
    if [ ! -f "$ST_OUT" ]; then
        # Already finalized (result.json / failed.json hold the verdict), or a
        # run that never produced output.
        if [ ! -s "$ST_RESULT" ] && [ ! -s "$ST_FAILED" ]; then
            _st_record_failure speedtest_failed "Process exited with no output" 1
            rm -f "$ST_PID_FILE"
            return 0
        fi
        _st_print_cached
        rm -f "$ST_PID_FILE"
        return 0
    fi

    _fc_line=$(grep '"type":"result"' "$ST_OUT" 2>/dev/null | tail -n 1)
    if [ -n "$_fc_line" ]; then
        # A result line wins over a late watchdog kill: the numbers are real.
        _fc_compact=$(printf '%s' "$_fc_line" | jq -c . 2>/dev/null)
        if [ -n "$_fc_compact" ]; then
            printf '%s\n' "$_fc_compact" > "$ST_RESULT.tmp" 2>/dev/null && mv -f "$ST_RESULT.tmp" "$ST_RESULT" 2>/dev/null
            st_archive "$_fc_compact" || qlog_warn "Speedtest result not archived"
            printf '{"status":"complete","result":%s}\n' "$_fc_compact"
        else
            _st_record_failure speedtest_failed "Unreadable result" 1
        fi
    elif [ -f "$ST_TIMEOUT" ]; then
        _fc_why=""
        read -r _fc_why < "$ST_TIMEOUT" 2>/dev/null
        qlog_warn "Speedtest killed by the watchdog: ${_fc_why:-timeout}"
        _st_record_failure timeout "Speedtest timed out (${_fc_why:-no progress})" 0
    elif [ -f "$ST_CANCEL" ]; then
        _st_record_failure speedtest_failed "Speedtest was stopped" 0
    elif [ -s "$ST_OUT" ]; then
        _st_record_failure speedtest_failed "Process exited without producing results" 1
    else
        _st_record_failure speedtest_failed "Process exited with no output" 1
    fi
    # Progress output can be large and is meaningless now.
    rm -f "$ST_OUT" "$ST_CHILD" "$ST_READY"
    # PID file goes LAST: removing it earlier would let a poller skip the
    # finalize branch and report idle before the verdict is durable.
    rm -f "$ST_PID_FILE"
    return 0
}

# st_finalize_run — supervisor path: take the lock (patiently; a start holds it
# for at most a few seconds) and finalize. A lock that never frees is overridden:
# the supervisor owns this run.
st_finalize_run() {
    (
        st_flock_wait 9 10 || qlog_warn "Speedtest finalize: lock busy, proceeding"
        _st_finalize_core >/dev/null
    ) 9<"$ST_LOCK"
}

# =============================================================================
# WATCHDOG — kills a hung run and leaves a `timeout` marker
# =============================================================================
# st_watchdog <child pid> — runs in a background subshell of the supervisor.
# Kills Ookla when the run exceeds ST_MAX_RUN_S, or when the output file has not
# grown for ST_STALL_S. Uses the uptime clock, so a 1970 -> now step is harmless.
st_watchdog() {
    _wd_child="$1"
    st_mono_set
    _wd_t0="$ST_MONO"
    _wd_last="$ST_MONO"
    _wd_sz=-1
    while kill -0 "$_wd_child" 2>/dev/null; do
        sleep 1
        st_mono_set
        _wd_cur=$(wc -c < "$ST_OUT" 2>/dev/null)
        _wd_cur=$((${_wd_cur:-0} + 0))
        if [ "$_wd_cur" != "$_wd_sz" ]; then
            _wd_sz="$_wd_cur"
            _wd_last="$ST_MONO"
            # Snapshot once, after ~4 s of download progress (the poller's L1
            # sample has then seen the saturated link at least once).
            if [ ! -s "$ST_SNAP" ] && tail -n 1 "$ST_OUT" 2>/dev/null | grep -q '"type":"download".*"elapsed":[4-9][0-9][0-9][0-9]'; then
                st_snapshot > "$ST_SNAP.tmp" 2>/dev/null && mv -f "$ST_SNAP.tmp" "$ST_SNAP"
            fi
        fi
        _wd_why=""
        if [ $((ST_MONO - _wd_t0)) -ge "$ST_MAX_RUN_S" ]; then
            _wd_why="exceeded ${ST_MAX_RUN_S}s"
        elif [ $((ST_MONO - _wd_last)) -ge "$ST_STALL_S" ]; then
            _wd_why="no output for ${ST_STALL_S}s"
        fi
        if [ -n "$_wd_why" ]; then
            printf '%s\n' "$_wd_why" > "$ST_TIMEOUT"
            kill -TERM "$_wd_child" 2>/dev/null
            sleep 2
            kill -0 "$_wd_child" 2>/dev/null && kill -KILL "$_wd_child" 2>/dev/null
            return 0
        fi
    done
    return 0
}

# =============================================================================
# START — one writer at a time
# =============================================================================
# st_start <trigger manual|scheduled> [server_id]
# Prints ONE line: `OK <pid>` or `ERR <code>|<detail>`. Always returns 0.
#
# Holds the same lock the finalize takes for the whole of "is one running /
# clear / launch / confirm it started", so a start can never clear the files of
# a run that is being finalized (and the reverse). A start that cannot get the
# lock in 3 s is another start or a finalize: it answers already_running so the
# caller follows that run instead of putting a second Ookla on a single core.
st_start() {
    st_dir || { printf 'ERR start_failed|Cannot prepare speedtest\n'; return 0; }
    ( _st_start_locked "$1" "$2" ) 9<"$ST_LOCK" || printf 'ERR start_failed|Cannot open the speedtest lock\n'
    return 0
}

_st_start_locked() {
    _ss_trig="$1"
    _ss_sid="$2"
    case "$_ss_trig" in manual|scheduled) ;; *) _ss_trig="manual" ;; esac
    case "$_ss_sid" in ''|*[!0-9]*) _ss_sid="" ;; esac

    if ! st_flock_wait 9 3; then
        qlog_warn "Speedtest start: lock busy (another start or a finalize)"
        printf 'ERR already_running|A speedtest is already in progress\n'
        return 0
    fi

    if st_load_pid; then
        if st_pid_alive "$ST_PID"; then
            qlog_warn "Speedtest already running (PID: $ST_PID)"
            printf 'ERR already_running|A speedtest is already in progress\n'
            return 0
        fi
        # The supervisor died without finalizing (crash, power cut). Settle the
        # old run first so a completed one still reaches the archive.
        qlog_info "Settling an unfinalized speedtest run (PID: $ST_PID)"
        _st_finalize_core >/dev/null
        rm -f "$ST_PID_FILE"
    fi

    if ! command -v speedtest >/dev/null 2>&1; then
        qlog_error "Speedtest binary not found"
        printf 'ERR not_installed|speedtest-cli is not installed\n'
        return 0
    fi

    rm -f "$ST_OUT" "$ST_ERR" "$ST_RESULT" "$ST_FAILED" "$ST_READY" "$ST_CHILD" \
          "$ST_TIMEOUT" "$ST_CANCEL" "$ST_PID_FILE" "$ST_SNAP"
    printf 'trigger=%s\nserver=%s\n' "$_ss_trig" "$_ss_sid" > "$ST_META"
    st_now > "$ST_DIR/last_$_ss_trig"
    if [ "$_ss_trig" = scheduled ]; then
        st_now > "$ST_SCHED_STAMP.tmp" 2>/dev/null && mv -f "$ST_SCHED_STAMP.tmp" "$ST_SCHED_STAMP" 2>/dev/null
    fi

    # Detach in a subshell (pure POSIX). The spawner records $! itself, so the
    # pid is known at once instead of being awaited from a file.
    # fd 9 (this lock) is closed for the child: an inherited copy would keep the
    # lock held for the whole run and make the supervisor's own finalize wait on it.
    ( "$ST_SUPERVISOR" </dev/null >/dev/null 2>&1 9<&- & printf '%s\n' "$!" > "$ST_PID_FILE.tmp" )
    mv -f "$ST_PID_FILE.tmp" "$ST_PID_FILE" 2>/dev/null
    st_load_pid || { printf 'ERR start_failed|Cannot start speedtest\n'; return 0; }
    _ss_spawn="$ST_PID"

    # Bounded wait (ST_START_TICKS x 0.2 s) for the supervisor to launch Ookla.
    # Only liveness is checked here (kill -0 on a pid we forked a moment ago):
    # the command line of a process between fork and exec is still the parent's.
    _ss_n=0
    while [ "$_ss_n" -lt "$ST_START_TICKS" ]; do
        [ -f "$ST_READY" ] && break
        kill -0 "$_ss_spawn" 2>/dev/null || break
        sleep 0.2
        _ss_n=$((_ss_n + 1))
    done

    if [ -f "$ST_READY" ]; then
        if kill -0 "$_ss_spawn" 2>/dev/null; then
            qlog_info "Speedtest started (PID: $_ss_spawn, trigger: $_ss_trig)"
            printf 'OK %s\n' "$_ss_spawn"
            return 0
        fi
        # Launched and already gone: report why, from the verdict if it landed.
        _ss_detail=$(_st_fail_detail)
        qlog_error "Speedtest exited immediately: $_ss_detail"
        printf 'ERR start_failed|%s\n' "$_ss_detail"
        return 0
    fi

    if kill -0 "$_ss_spawn" 2>/dev/null; then
        # Still alive and never became ready: a wedged wrapper. Do not leave an
        # orphan running behind a "start failed" answer.
        qlog_error "Speedtest supervisor did not start in time; killing it (PID: $_ss_spawn)"
        st_kill_run "$_ss_spawn"
        rm -f "$ST_PID_FILE" "$ST_OUT" "$ST_CHILD" "$ST_READY"
        printf 'ERR start_failed|Speedtest did not start in time\n'
        return 0
    fi

    _ss_detail=$(_st_fail_detail)
    qlog_error "Speedtest wrapper exited before launching: $_ss_detail"
    rm -f "$ST_PID_FILE" "$ST_OUT"
    printf 'ERR start_failed|%s\n' "$_ss_detail"
    return 0
}

# _st_fail_detail — one line saying why a run died at the gate.
_st_fail_detail() {
    _fd_d=""
    if [ -s "$ST_FAILED" ]; then
        _fd_d=$(jq -r '.detail // empty' "$ST_FAILED" 2>/dev/null)
    fi
    if [ -z "$_fd_d" ] && [ -f "$ST_ERR" ]; then
        read -r _fd_d < "$ST_ERR" 2>/dev/null
    fi
    [ -n "$_fd_d" ] || _fd_d="Speedtest could not be started"
    printf '%s' "$_fd_d"
}

# =============================================================================
# STATUS — what the poll answers (no jq: it is polled every 500 ms mid-test)
# =============================================================================
# st_status — prints one JSON line: idle | running | complete | error.
st_status() {
    st_dir || { printf '{"status":"idle"}\n'; return 0; }

    if st_load_pid; then
        if st_pid_alive "$ST_PID"; then
            _stat_line=""
            if [ -s "$ST_OUT" ]; then
                # Only the progress types, and only a complete line (ends `}}`):
                # Ookla interleaves log events, and the tail of the file can be
                # a half-written line.
                _stat_line=$(tail -n 24 "$ST_OUT" 2>/dev/null \
                    | grep -E '^\{"type":"(testStart|ping|download|upload)".*\}\}$' \
                    | tail -n 1)
            fi
            case "$_stat_line" in
                '{"type":"testStart"'*) _stat_phase="initializing" ;;
                '{"type":"ping"'*) _stat_phase="ping" ;;
                '{"type":"download"'*) _stat_phase="download" ;;
                '{"type":"upload"'*) _stat_phase="upload" ;;
                *) _stat_phase="initializing"; _stat_line="" ;;
            esac
            if [ -n "$_stat_line" ]; then
                printf '{"status":"running","phase":"%s","progress":%s}\n' "$_stat_phase" "$_stat_line"
            else
                printf '{"status":"running","phase":"initializing","progress":null}\n'
            fi
            return 0
        fi

        # The supervisor is gone but its pid file is not: it died without
        # finalizing. Harvest under the lock so only one poller does it; the
        # loser gets a benign "running" (the frontend polls again).
        (
            if st_flock_wait 9 3; then
                _stat_locked="$ST_PID"
                st_load_pid
                if [ -n "$ST_PID" ] && [ "$ST_PID" != "$_stat_locked" ]; then
                    # A new run replaced it: not ours to touch.
                    printf '{"status":"running"}\n'
                elif [ -z "$ST_PID" ]; then
                    _st_print_cached
                else
                    _st_finalize_core
                fi
            else
                printf '{"status":"running"}\n'
            fi
        ) 9<"$ST_LOCK"
        return 0
    fi

    if [ -s "$ST_RESULT" ] || [ -s "$ST_FAILED" ]; then
        _st_print_cached
        return 0
    fi
    printf '{"status":"idle"}\n'
}

# =============================================================================
# HISTORY + SCHEDULE
# =============================================================================

# st_hist_json — the archive as a JSON array, newest last. Only whole `{...}`
# lines pass (a power cut can leave a torn last line). One awk, no jq.
st_hist_json() {
    if [ -s "$ST_HISTORY_FILE" ]; then
        tail -n "$ST_HIST_KEEP" "$ST_HISTORY_FILE" 2>/dev/null | awk '
            BEGIN { printf "[" }
            substr($0, 1, 1) == "{" && substr($0, length($0), 1) == "}" {
                if (n++) printf ","
                printf "%s", $0
            }
            END { printf "]" }'
    else
        printf '[]'
    fi
}

# st_hist_clear — drop the archive (under the lock, so it cannot race an append).
st_hist_clear() {
    st_dir || return 1
    (
        st_flock_wait 9 3
        rm -f "$ST_HISTORY_FILE" "$ST_DIR/hist.tmp"
    ) 9<"$ST_LOCK"
}

# st_uci_get <key> — a value under quecmanager.speedtest, or empty.
st_uci_get() {
    uci -q get "quecmanager.speedtest.$1" 2>/dev/null
}

# st_sched_config — sets ST_SCHED_EN (0|1) and ST_SCHED_H (2|4|6|12|24, default 6).
st_sched_config() {
    ST_SCHED_EN=0
    [ "$(st_uci_get schedule_enabled)" = "1" ] && ST_SCHED_EN=1
    ST_SCHED_H=$(st_uci_get schedule_interval_h)
    case "$ST_SCHED_H" in 2|4|6|12|24) ;; *) ST_SCHED_H=6 ;; esac
}

# st_last_ts <manual|scheduled> — epoch of the last START of that kind: the
# newer of the run-dir stamp (this boot) and the archive's last such row (a
# prior boot). Prints nothing when unknown. Values from a 1970 clock are
# discarded.
st_last_ts() {
    _lt_a=""
    if [ -n "$ST_DIR" ] && [ -f "$ST_DIR/last_$1" ]; then
        read -r _lt_a < "$ST_DIR/last_$1" 2>/dev/null
    fi
    case "$_lt_a" in ''|*[!0-9]*) _lt_a="" ;; esac
    _lt_p=""
    if [ "$1" = scheduled ] && [ -f "$ST_SCHED_STAMP" ]; then
        read -r _lt_p < "$ST_SCHED_STAMP" 2>/dev/null
    fi
    case "$_lt_p" in ''|*[!0-9]*) _lt_p="" ;; esac
    _lt_b=""
    if [ -s "$ST_HISTORY_FILE" ]; then
        _lt_b=$(tail -n 100 "$ST_HISTORY_FILE" 2>/dev/null | awk -v t="\"trigger\":\"$1\"" '
            index($0, t) && match($0, /"ts":[0-9]+/) { v = substr($0, RSTART + 5, RLENGTH - 5) }
            END { if (v != "") print v }')
    fi
    case "$_lt_b" in ''|*[!0-9]*) _lt_b="" ;; esac
    _lt_r=""
    for _lt_c in "$_lt_a" "$_lt_p" "$_lt_b"; do
        [ -n "$_lt_c" ] || continue
        [ "$_lt_c" -ge "$ST_SANE_EPOCH" ] || continue
        if [ -z "$_lt_r" ] || [ "$_lt_c" -gt "$_lt_r" ]; then _lt_r="$_lt_c"; fi
    done
    printf '%s' "$_lt_r"
}

# st_wan_up — a default route exists and is up (no `ip` dependency).
st_wan_up() {
    [ -r "$ST_ROUTE_FILE" ] || return 1
    awk 'NR > 1 && $2 == "00000000" && index("13579bdfBDF", substr($4, length($4))) > 0 { f = 1 }
         END { exit f ? 0 : 1 }' "$ST_ROUTE_FILE"
}

# st_sched_decide — prints `run` or `skip <reason>`. Pure decision: it starts
# nothing. Order matters only for the reason reported.
st_sched_decide() {
    st_sched_config
    if [ "$ST_SCHED_EN" != "1" ]; then printf 'skip disabled'; return 0; fi
    command -v speedtest >/dev/null 2>&1 || { printf 'skip not_installed'; return 0; }
    st_dir || { printf 'skip no_run_dir'; return 0; }
    if st_load_pid && st_pid_alive "$ST_PID"; then printf 'skip running'; return 0; fi
    st_wan_up || { printf 'skip no_wan'; return 0; }
    _sd_now=$(st_now)
    case "$_sd_now" in ''|*[!0-9]*) printf 'skip clock'; return 0 ;; esac
    [ "$_sd_now" -ge "$ST_SANE_EPOCH" ] || { printf 'skip clock'; return 0; }

    _sd_man=$(st_last_ts manual)
    if [ -n "$_sd_man" ] && [ "$_sd_man" -le "$_sd_now" ] && [ $((_sd_now - _sd_man)) -lt "$ST_MANUAL_QUIET_S" ]; then
        printf 'skip recent_manual'
        return 0
    fi
    _sd_sch=$(st_last_ts scheduled)
    if [ -n "$_sd_sch" ] && [ "$_sd_sch" -le "$_sd_now" ] \
        && [ $((_sd_now - _sd_sch)) -lt $((ST_SCHED_H * 3600 - ST_SLACK_S)) ]; then
        printf 'skip not_due'
        return 0
    fi
    printf 'run'
}

# st_sched_json — {"enabled":bool,"interval_h":N,"next_ts":N|null}
st_sched_json() {
    st_sched_config
    st_dir >/dev/null 2>&1
    _sj_last=$(st_last_ts scheduled)
    _sj_next="null"
    if [ "$ST_SCHED_EN" = "1" ] && [ -n "$_sj_last" ]; then
        _sj_next=$((_sj_last + ST_SCHED_H * 3600))
    fi
    if [ "$ST_SCHED_EN" = "1" ]; then _sj_en="true"; else _sj_en="false"; fi
    printf '{"enabled":%s,"interval_h":%s,"next_ts":%s}' "$_sj_en" "$ST_SCHED_H" "$_sj_next"
}

# st_cron_set <1|0> — add or remove the hourly cron line (idempotent; same
# read-filter-write pattern as system/update.sh). Minute 17 keeps the fleet off
# the top of the hour.
st_cron_set() {
    _cs_cur=$(crontab -l 2>/dev/null || true)
    _cs_keep=$(printf '%s\n' "$_cs_cur" | grep -v "$ST_CRON_MARKER")
    if [ "$1" = "1" ]; then
        printf '%s\n17 * * * * %s  %s\n' "$_cs_keep" "$ST_CRON_BIN" "$ST_CRON_MARKER" | crontab -
    elif [ -z "$(printf '%s' "$_cs_keep" | tr -d ' \t\r\n')" ]; then
        echo "" | crontab -
    else
        printf '%s\n' "$_cs_keep" | crontab -
    fi
}
