#!/bin/sh
# data_used.sh — persistent Data Used counter (ledger B5.21, U4.22).
#
# Sourced by qmanager_poller. Counts download (rx) and upload (tx) bytes across
# poller restarts, data-call / interface re-creation and reboots. Off the hot
# path by design (B5.29):
#   every cycle      one counter increment (no reset: the total runs from install)
#   every 15 cycles  builtin `read`s of qmi.env + /proc/uptime (and sysfs on
#                    fallback) + the RAM mirror (one mv)
#   every 10 samples the persistent file (qm_durable_write), also at init and
#                    on poller stop (du_flush from the poller's TERM trap)
# status.json is not touched; network/data_used.sh serves the RAM mirror.
#
# Sources, per sample (recorded as "source"):
#   wds     the modem's per-call QMI WDS byte counter (0x0024), published by the
#           broker in /var/run/qmanager/qmi.env. Preferred: IPA hardware offload
#           hides LAN-client traffic from every Linux netdev, and rmnet_ipa0
#           undercounts even modem-local traffic. Used only when the sidecar is
#           complete (qm_sidecar_end last), every line passes the qmi_merge.sh
#           charset rule, qmi_state=up, qmi_wds_ok=1, rx/tx are plain integers
#           and qmi_mono (CLOCK_BOOTTIME seconds of the last good read) is
#           0..DU_WDS_MAX_AGE s behind /proc/uptime. The file is parsed, never
#           sourced: it must not touch the qmi_* globals qmi_merge.sh owns.
#   netdev  fallback: the DEFAULT-ROUTE interface's statistics (first UP default
#           route in /proc/net/route, net_traffic.sh nt_default_iface; on the
#           Suncomm X75 that is rmnet_mhi0.1, whose parent rmnet_mhi0 carries
#           the same bytes, so interfaces are never summed). The old fixed
#           default rmnet_ipa0 does not exist on that board and left the total
#           stuck at 0. DU_IFACE, when set, still forces one interface.
#
# Counter rules (docs/features/data-used.md), applied to the chosen source:
#   cur >= prev               add cur - prev
#   cur <  prev (either dir)  the counter restarted at 0 (netdev re-created, new
#                             WDS data call, SSR): add cur, iface_resets += 1
#   source switched           wds <-> netdev: prev = the new source's cur, add
#                             nothing (never a cross-source delta), not counted
#                             in iface_resets
#   netdev interface changed   the default route moved to another interface (or
#                             a pre-fix state file's rmnet_ipa0): re-baseline,
#                             add nothing, not counted in iface_resets
#   boot_id changed           same as a restart, on the first sample of the boot
#   no state file             baseline only (bytes from before install are not ours)
#   no source readable        skip the sample, iface_present=false
#
# Daily buckets (dashboard v4, contract C2): the bytes of every sample are also
# added to the bucket of the router-LOCAL date. The current day lives in the
# state file ("day", "day_rx", "day_tx", flushed with it, same cadence); a day
# is appended to DU_DAILY_FILE ("YYYY-MM-DD rx tx" per line, <= 400 days) once,
# when the date rolls over. Nothing is bucketed while the clock is unsynced
# (poller clock_trusted, else only the 1970 guard), a date that goes backwards
# keeps filling the current bucket, and bytes counted before the clock is
# trusted are in the total but in no day.
#
# The poller is the ONLY writer of these files.

[ -n "$_QM_DATA_USED_LOADED" ] && return 0
_QM_DATA_USED_LOADED=1

# net_traffic.sh owns the default-route detection (shared with the poller's live
# traffic). Missing lib: no auto-detect, so only an explicit DU_IFACE can count.
if ! command -v nt_default_iface >/dev/null 2>&1; then
    [ -f "${QM_LIB_DIR:-/usr/lib/qmanager}/net_traffic.sh" ] && . "${QM_LIB_DIR:-/usr/lib/qmanager}/net_traffic.sh"
fi
command -v nt_default_iface >/dev/null 2>&1 || nt_default_iface() { _NT_IF=""; }

# Overridable for tools/data-used-test/data-used-test.sh.
# DU_IFACE: force one netdev; empty (the default) = the default-route interface.
: "${DU_IFACE:=}"
: "${DU_SYS_DIR:=/sys/class/net}"
: "${DU_BOOT_ID_FILE:=/proc/sys/kernel/random/boot_id}"
: "${DU_STATE_DIR:=/usrdata/qmanager}"
: "${DU_RUN_DIR:=/var/run/qmanager}"
: "${DU_SAMPLE_EVERY:=15}"
: "${DU_FLUSH_EVERY:=10}"
: "${DU_QMI_ENV:=/var/run/qmanager/qmi.env}"
: "${DU_UPTIME_FILE:=/proc/uptime}"
: "${DU_WDS_MAX_AGE:=30}"
: "${DU_DAILY_MAX:=400}"
# Samples between local UTC-offset refreshes (120 x 30 s = 1 h). DU_TZ_OFFSET
# (seconds east of UTC) pins the offset for tests.
: "${DU_TZ_EVERY:=120}"
DU_STATE_FILE="$DU_STATE_DIR/data_used.json"
DU_DAILY_FILE="$DU_STATE_DIR/data_used_daily.txt"
DU_MIRROR="$DU_RUN_DIR/data_used.json"
DU_SCHEMA=1
# Below this the wall clock is the 1970 boot value: store 0, never a fake date.
DU_SANE_EPOCH=1700000000

_du_ready=0
_du_rx=0
_du_tx=0
_du_prev_rx=0
_du_prev_tx=0
_du_since=0
_du_updated=0
_du_resets=0
_du_present=false
_du_boot=""
_du_src="netdev"       # source of _du_prev_*: wds | netdev
_du_iface=""           # netdev _du_prev_* belong to ("" = unknown)
_du_cur_if=""          # netdev read by the sample in progress
_du_wr=""
_du_wx=""
_du_day=""             # YYYY-MM-DD of the open bucket ("" = none yet)
_du_day_rx=0
_du_day_tx=0
_du_loaded_day=""      # open day as of the last flush/load (a changed day = dirty)
_du_tz=0               # local UTC offset, seconds
_du_tz_n=0             # samples until the offset is re-read
_du_dn=""              # local date of the sample in progress
_du_k=0                # sortable key of a date (YYYYMMDD)
_du_mode="baseline"    # baseline | rebase | delta
_du_n=0
_du_samples=0
_du_dirty=0

# _du_now: wall clock into _du_t (the poller's cycle _NOW when set), 0 if 1970.
_du_now() {
    _du_t="${_NOW:-}"
    case "$_du_t" in ''|*[!0-9]*) _du_t=$(date +%s 2>/dev/null) ;; esac
    case "$_du_t" in ''|*[!0-9]*) _du_t=0 ;; esac
    [ "$_du_t" -lt "$DU_SANE_EPOCH" ] && _du_t=0
}

_du_json() {
    printf '{"schema":%s,"rx_bytes":%s,"tx_bytes":%s,"since":%s,"updated":%s,"iface":"%s","source":"%s","iface_present":%s,"iface_resets":%s,"boot_id":"%s","prev_rx":%s,"prev_tx":%s,"day":"%s","day_rx":%s,"day_tx":%s}\n' \
        "$DU_SCHEMA" "$_du_rx" "$_du_tx" "$_du_since" "$_du_updated" \
        "$_du_iface" "$_du_src" "$_du_present" "$_du_resets" "$_du_boot" \
        "$_du_prev_rx" "$_du_prev_tx" "$_du_day" "$_du_day_rx" "$_du_day_tx"
}

# RAM mirror: /var/run/qmanager is root 0700, so a fixed tmp name is safe.
_du_write_mirror() {
    _du_json > "$DU_MIRROR.tmp" 2>/dev/null && mv -f "$DU_MIRROR.tmp" "$DU_MIRROR" 2>/dev/null
}

# du_flush: persist to flash. Called every DU_FLUSH_EVERY samples when counts
# moved, at init and from the poller's TERM trap.
du_flush() {
    [ "$_du_ready" = "1" ] || return 0
    [ -d "$DU_STATE_DIR" ] || mkdir -p "$DU_STATE_DIR" 2>/dev/null
    if command -v qm_durable_write >/dev/null 2>&1; then
        _du_json | qm_durable_write "$DU_STATE_FILE" 0644
    else
        _du_json > "$DU_STATE_FILE.tmp" 2>/dev/null &&
            sync && mv -f "$DU_STATE_FILE.tmp" "$DU_STATE_FILE" && sync
    fi
    _du_dirty=0
    _du_samples=0
    _du_loaded_day="$_du_day"
}

# _du_wds_read: set _du_wr / _du_wx from the broker's WDS counter when qmi.env
# is complete, fresh and says the read succeeded. Builtins only. Returns 1
# (fall back to the netdev) otherwise.
_du_wds_read() {
    local _l
    local _bad
    local _last
    local _m
    local _st
    local _ok
    local _up
    local _rest
    _du_wr=""
    _du_wx=""
    [ -f "$DU_QMI_ENV" ] || return 1
    _bad=0
    _last=""
    _m=""
    _st=""
    _ok=""
    {
        while IFS= read -r _l; do
            case "$_l" in
                *[!A-Za-z0-9_=\'-]*) _bad=1; break ;;
                qmi_mono=\'*\') _m="${_l#qmi_mono=\'}"; _m="${_m%\'}" ;;
                qmi_state=\'*\') _st="${_l#qmi_state=\'}"; _st="${_st%\'}" ;;
                qmi_wds_ok=\'*\') _ok="${_l#qmi_wds_ok=\'}"; _ok="${_ok%\'}" ;;
                qmi_wds_rx_bytes=\'*\') _du_wr="${_l#qmi_wds_rx_bytes=\'}"; _du_wr="${_du_wr%\'}" ;;
                qmi_wds_tx_bytes=\'*\') _du_wx="${_l#qmi_wds_tx_bytes=\'}"; _du_wx="${_du_wx%\'}" ;;
                qmi_*=\'*\'|qm_sidecar_end=\'1\') ;;
                *) _bad=1; break ;;
            esac
            _last="$_l"
        done < "$DU_QMI_ENV"
    } 2>/dev/null
    [ "$_bad" = "0" ] || return 1
    [ "$_last" = "qm_sidecar_end='1'" ] || return 1
    [ "$_st" = "up" ] || return 1
    [ "$_ok" = "1" ] || return 1
    # Digits only, no leading zero (ash reads 08 as bad octal); u64 values
    # above 19 digits would overflow ash's signed 64-bit arithmetic.
    case "$_du_wr" in ''|*[!0-9]*|0?*|????????????????????*) return 1 ;; esac
    case "$_du_wx" in ''|*[!0-9]*|0?*|????????????????????*) return 1 ;; esac
    case "$_m" in ''|*[!0-9]*|0?*|???????????*) return 1 ;; esac
    # Same clock as qmi_mono (CLOCK_BOOTTIME), read now rather than the
    # poller's cycle-start _MONO_TOP, so a sidecar written mid-cycle is not
    # "in the future".
    _up=""
    { read -r _up _rest < "$DU_UPTIME_FILE"; } 2>/dev/null
    _up="${_up%%.*}"
    case "$_up" in ''|*[!0-9]*|0?*|???????????*) return 1 ;; esac
    [ "$_up" -ge "$_m" ] || return 1
    [ $((_up - _m)) -le "$DU_WDS_MAX_AGE" ] || return 1
    return 0
}

# _du_ymd <epoch>: _du_dn = YYYY-MM-DD, _du_k = YYYYMMDD (civil-from-days,
# builtins only; the epoch is already shifted to local time by the caller).
_du_ymd() {
    local _y_z
    local _y_era
    local _y_doe
    local _y_yoe
    local _y_y
    local _y_doy
    local _y_mp
    local _y_d
    local _y_m
    _y_z=$(( $1 / 86400 + 719468 ))
    _y_era=$(( _y_z / 146097 ))
    _y_doe=$(( _y_z - _y_era * 146097 ))
    _y_yoe=$(( (_y_doe - _y_doe / 1460 + _y_doe / 36524 - _y_doe / 146096) / 365 ))
    _y_y=$(( _y_yoe + _y_era * 400 ))
    _y_doy=$(( _y_doe - (365 * _y_yoe + _y_yoe / 4 - _y_yoe / 100) ))
    _y_mp=$(( (5 * _y_doy + 2) / 153 ))
    _y_d=$(( _y_doy - (153 * _y_mp + 2) / 5 + 1 ))
    if [ "$_y_mp" -lt 10 ]; then _y_m=$((_y_mp + 3)); else _y_m=$((_y_mp - 9)); fi
    [ "$_y_m" -le 2 ] && _y_y=$((_y_y + 1))
    _du_k=$(( _y_y * 10000 + _y_m * 100 + _y_d ))
    [ "$_y_m" -lt 10 ] && _y_m="0$_y_m"
    [ "$_y_d" -lt 10 ] && _y_d="0$_y_d"
    _du_dn="${_y_y}-${_y_m}-${_y_d}"
}

# _du_dkey <YYYY-MM-DD>: _du_k = YYYYMMDD as an integer.
_du_dkey() {
    local _dk_y
    local _dk_r
    local _dk_m
    local _dk_d
    _dk_y="${1%%-*}"
    _dk_r="${1#*-}"
    _dk_m="${_dk_r%%-*}"
    _dk_d="${_dk_r#*-}"
    _dk_m="${_dk_m#0}"
    _dk_d="${_dk_d#0}"
    _du_k=$(( _dk_y * 10000 + _dk_m * 100 + _dk_d ))
}

# _du_tz_read: _du_tz = the local UTC offset in seconds (`date +%z`, one fork,
# once an hour). The poller runs under procd with no TZ of its own; musl reads
# /etc/localtime, which the system timezone setting writes.
_du_tz_read() {
    local _tz_z
    local _tz_h
    local _tz_m
    if [ -n "${DU_TZ_OFFSET:-}" ]; then
        _du_tz="$DU_TZ_OFFSET"
        return 0
    fi
    _tz_z=$(date +%z 2>/dev/null)
    case "$_tz_z" in
        [+-][0-9][0-9][0-9][0-9]) ;;
        *) _du_tz=0; return 0 ;;
    esac
    _tz_h="${_tz_z#?}"
    _tz_m="${_tz_h#??}"
    _tz_h="${_tz_h%??}"
    _tz_h="${_tz_h#0}"
    _tz_m="${_tz_m#0}"
    _du_tz=$(( ${_tz_h:-0} * 3600 + ${_tz_m:-0} * 60 ))
    [ "${_tz_z%"${_tz_z#?}"}" = "-" ] && _du_tz=$((0 - _du_tz))
    return 0
}

# _du_clock_ok: the wall clock may stamp a day. _du_t is the sample's time (0 in
# the 1970 window); the poller's clock_trusted additionally waits for NTP or
# enough uptime, because this board has no RTC and boots on a stale time.
_du_clock_ok() {
    [ "$_du_t" -gt 0 ] || return 1
    if command -v clock_trusted >/dev/null 2>&1; then
        clock_trusted || return 1
    fi
    return 0
}

# _du_store <file>: stdin -> file, durably (flash).
_du_store() {
    if command -v qm_durable_write >/dev/null 2>&1; then
        qm_durable_write "$1" 0644
    else
        cat > "$1.tmp" 2>/dev/null && sync && mv -f "$1.tmp" "$1" && sync
    fi
}

# _du_close_day: append the open bucket to the daily file (once per date). A
# date already in the file keeps the larger figures (a crash between this write
# and the next state flush replays the day from older state). Oldest lines beyond
# DU_DAILY_MAX fall off. Empty days are not stored.
_du_close_day() {
    local _cd_src
    local _cd_tmp
    local _cd_old
    local _cd_new
    [ -n "$_du_day" ] || return 0
    [ "$_du_day_rx" -gt 0 ] || [ "$_du_day_tx" -gt 0 ] || return 0
    [ -d "$DU_STATE_DIR" ] || mkdir -p "$DU_STATE_DIR" 2>/dev/null
    _cd_src="$DU_DAILY_FILE"
    [ -f "$_cd_src" ] || _cd_src=/dev/null
    # Build in RAM first and refuse to replace the file with fewer days than it
    # held: an awk that could not read the source still prints the new day in its
    # END block, and storing that would wipe the history.
    _cd_tmp="${DU_RUN_DIR:-/var/run/qmanager}/du_daily.$$"
    awk -v d="$_du_day" -v r="$_du_day_rx" -v t="$_du_day_tx" '
        $1 == d { if ($2 + 0 > r + 0) r = $2; if ($3 + 0 > t + 0) t = $3; next }
        NF == 3 { print }
        END { printf "%s %s %s\n", d, r, t }' "$_cd_src" > "$_cd_tmp" 2>/dev/null || { rm -f "$_cd_tmp"; return 1; }
    _cd_old=0
    [ "$_cd_src" = /dev/null ] || _cd_old=$(awk 'NF == 3 { n++ } END { print n + 0 }' "$_cd_src" 2>/dev/null)
    _cd_new=$(awk 'END { print NR + 0 }' "$_cd_tmp" 2>/dev/null)
    case "$_cd_old" in ''|*[!0-9]*) rm -f "$_cd_tmp"; return 1 ;; esac
    case "$_cd_new" in ''|*[!0-9]*) rm -f "$_cd_tmp"; return 1 ;; esac
    if [ "$_cd_new" -lt "$_cd_old" ]; then
        rm -f "$_cd_tmp"
        return 1
    fi
    tail -n "$DU_DAILY_MAX" "$_cd_tmp" | _du_store "$DU_DAILY_FILE"
    rm -f "$_cd_tmp"
}

# _du_bucket <rx delta> <tx delta>: fold one sample's bytes into the local-date
# bucket, closing the previous day on a rollover.
_du_bucket() {
    local _bk_now
    _du_clock_ok || return 0
    if [ "$_du_tz_n" -le 0 ]; then
        _du_tz_read
        _du_tz_n="$DU_TZ_EVERY"
    fi
    _du_tz_n=$((_du_tz_n - 1))
    _du_ymd $((_du_t + _du_tz))
    if [ -z "$_du_day" ]; then
        _du_day="$_du_dn"
        _du_day_rx=0
        _du_day_tx=0
    else
        _bk_now="$_du_k"
        _du_dkey "$_du_day"
        if [ "$_bk_now" -gt "$_du_k" ]; then
            _du_close_day
            _du_day="$_du_dn"
            _du_day_rx=0
            _du_day_tx=0
        fi
        # _bk_now <= open day: same day, or the clock stepped back; keep filling.
    fi
    _du_day_rx=$((_du_day_rx + $1))
    _du_day_tx=$((_du_day_tx + $2))
    [ "$_du_day" = "$_du_loaded_day" ] || _du_dirty=1
}

# _du_sample: read the preferred source and fold it in. Returns 1 when no
# source could be read (state kept, iface_present=false).
_du_sample() {
    local _r
    local _x
    local _s
    local _bk_rx0
    local _bk_tx0
    _r=""
    _x=""
    if _du_wds_read; then
        _r="$_du_wr"
        _x="$_du_wx"
        _s="wds"
    else
        _s="netdev"
        _du_cur_if="$DU_IFACE"
        if [ -z "$_du_cur_if" ]; then
            nt_default_iface
            _du_cur_if="$_NT_IF"
        fi
        # No default route (data call down) and no override: nothing to read.
        [ -n "$_du_cur_if" ] || { _du_present=false; return 1; }
        { read -r _r < "$DU_SYS_DIR/$_du_cur_if/statistics/rx_bytes"; } 2>/dev/null
        { read -r _x < "$DU_SYS_DIR/$_du_cur_if/statistics/tx_bytes"; } 2>/dev/null
        case "$_r" in ''|*[!0-9]*) _du_present=false; return 1 ;; esac
        case "$_x" in ''|*[!0-9]*) _du_present=false; return 1 ;; esac
    fi
    _du_present=true
    _du_now
    _du_updated="$_du_t"
    _bk_rx0="$_du_rx"
    _bk_tx0="$_du_tx"

    case "$_du_mode" in
        baseline)
            _du_mode="delta"
            ;;
        rebase)
            _du_rx=$((_du_rx + _r))
            _du_tx=$((_du_tx + _x))
            _du_mode="delta"
            ;;
        *)
            if [ "$_s" != "$_du_src" ]; then
                # Two unrelated counters: re-baseline, never add across them.
                qlog_info "data_used: source $_du_src -> $_s; re-baselined (rx prev $_du_prev_rx -> $_r)"
            elif [ "$_s" = "netdev" ] && [ "$_du_cur_if" != "$_du_iface" ]; then
                # The default route moved: counters of two interfaces, no delta.
                qlog_info "data_used: interface ${_du_iface:-?} -> $_du_cur_if; re-baselined"
            elif [ "$_r" -lt "$_du_prev_rx" ] || [ "$_x" -lt "$_du_prev_tx" ]; then
                _du_resets=$((_du_resets + 1))
                _du_rx=$((_du_rx + _r))
                _du_tx=$((_du_tx + _x))
                qlog_info "data_used: $_s counters restarted (rx $_du_prev_rx -> $_r); counting from 0"
            else
                _du_rx=$((_du_rx + _r - _du_prev_rx))
                _du_tx=$((_du_tx + _x - _du_prev_tx))
            fi
            ;;
    esac
    if [ "$_r" != "$_du_prev_rx" ] || [ "$_x" != "$_du_prev_tx" ] \
        || [ "$_s" != "$_du_src" ]; then
        _du_dirty=1
    fi
    # The interface the prev counters belong to (wds counters have none).
    if [ "$_s" = "netdev" ]; then
        [ "$_du_cur_if" != "$_du_iface" ] && _du_dirty=1
        _du_iface="$_du_cur_if"
    fi
    _du_prev_rx="$_r"
    _du_prev_tx="$_x"
    _du_src="$_s"
    _du_bucket $((_du_rx - _bk_rx0)) $((_du_tx - _bk_tx0))
    return 0
}

# _du_load: read the persisted state. Returns 1 (caller starts fresh) when the
# file is absent, another schema, or any field fails its guard.
_du_load() {
    local _line
    [ -f "$DU_STATE_FILE" ] || return 1
    _line=$(jq -r '[(.schema // 0), (.rx_bytes // 0), (.tx_bytes // 0),
                    (.since // 0), (.iface_resets // 0), (.prev_rx // 0),
                    (.prev_tx // 0),
                    (if (.boot_id // "") == "" then "-" else .boot_id end),
                    (if .source == "wds" then "wds" else "netdev" end),
                    (if (.iface // "") == "" then "-" else .iface end),
                    (if (.day // "") == "" then "-" else (.day | tostring) end),
                    (.day_rx // 0), (.day_tx // 0)]
                   | map(tostring) | join(" ")' "$DU_STATE_FILE" 2>/dev/null)
    [ -n "$_line" ] || return 1
    local _noglob
    _noglob=0
    case $- in *f*) _noglob=1 ;; esac
    set -f
    # shellcheck disable=SC2086
    set -- $_line
    [ "$_noglob" -eq 0 ] && set +f
    [ "$#" -eq 13 ] || return 1
    [ "$1" = "$DU_SCHEMA" ] || return 1
    local _v
    for _v in "$2" "$3" "$4" "$5" "$6" "$7"; do
        case "$_v" in ''|*[!0-9]*) return 1 ;; esac
    done
    _du_rx="$2"
    _du_tx="$3"
    _du_since="$4"
    _du_resets="$5"
    _du_prev_rx="$6"
    _du_prev_tx="$7"
    _du_file_boot="$8"
    # Files from before the WDS source have no "source": their prev is netdev.
    _du_src="$9"
    # Interface the stored prev counters belong to; the charset is the one
    # nt_default_iface accepts, anything else is a corrupt field.
    _du_iface="${10}"
    case "$_du_iface" in
        -) _du_iface="" ;;
        *[!A-Za-z0-9_.-]*) return 1 ;;
    esac
    # Open daily bucket. A malformed one is dropped alone (the totals are fine).
    _du_day="${11}"
    _du_day_rx="${12}"
    _du_day_tx="${13}"
    case "$_du_day" in
        [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;;
        *) _du_day="" ;;
    esac
    case "$_du_day_rx" in ''|*[!0-9]*) _du_day="" ;; esac
    case "$_du_day_tx" in ''|*[!0-9]*) _du_day="" ;; esac
    [ -n "$_du_day" ] || { _du_day_rx=0; _du_day_tx=0; }
    _du_loaded_day="$_du_day"
    return 0
}

# du_init: once at poller start, after safe_tmp.sh is loaded.
du_init() {
    if command -v qm_run_dir >/dev/null 2>&1; then
        qm_run_dir >/dev/null 2>&1
    else
        mkdir -p "$DU_RUN_DIR" 2>/dev/null
    fi
    _du_boot=""
    { read -r _du_boot < "$DU_BOOT_ID_FILE"; } 2>/dev/null
    case "$_du_boot" in ''|*[!0-9a-f-]*) _du_boot="" ;; esac

    _du_file_boot=""
    if _du_load; then
        if [ -n "$_du_boot" ] && [ "$_du_file_boot" = "$_du_boot" ]; then
            _du_mode="delta"
        else
            # New boot (or unknown boot): every byte on the source is new.
            _du_mode="rebase"
        fi
    else
        [ -f "$DU_STATE_FILE" ] && qlog_warn "data_used: state file unreadable, starting from zero"
        _du_rx=0
        _du_tx=0
        _du_resets=0
        _du_prev_rx=0
        _du_prev_tx=0
        _du_day=""
        _du_day_rx=0
        _du_day_tx=0
        _du_now
        _du_since="$_du_t"
        _du_mode="baseline"
    fi
    _du_ready=1
    _du_sample
    _du_write_mirror
    du_flush
    qlog_info "data_used: started (source=$_du_src mode=$_du_mode rx=$_du_rx tx=$_du_tx)"
}

# du_tick: every poller cycle.
du_tick() {
    [ "$_du_ready" = "1" ] || return 0
    _du_n=$((_du_n + 1))
    [ "$_du_n" -ge "$DU_SAMPLE_EVERY" ] || return 0
    _du_n=0
    _du_sample
    _du_write_mirror
    _du_samples=$((_du_samples + 1))
    if [ "$_du_dirty" = "1" ] && [ "$_du_samples" -ge "$DU_FLUSH_EVERY" ]; then
        du_flush
    fi
}
