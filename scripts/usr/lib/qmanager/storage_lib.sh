#!/bin/sh
# =============================================================================
# storage_lib.sh - flash headroom for installs (W4a, dashboard v4)
# =============================================================================
# One place that answers "is there room to install an update?" for the updater
# preflight (qmanager_update) and system/storage.sh. install.sh cannot source
# this (it runs from a freshly extracted tree BEFORE the libs are copied), so it
# carries a small inline duplicate: keep the two in step.
#
# Measured context (suncomm X75, 32 MB UBIFS overlay): an install's transient
# flash use was ~9 MB (UBIFS compresses, the web tree is staged beside the live
# one), so the default requirement is 10752 KB (10.5 MB).
#
# Overridable for tests:
#   QM_STORAGE_PATHS   space-separated candidate paths (default "/overlay /usrdata /www")
#   `df` and `uci` are looked up on PATH (the harness shims them).
#
# API (results in globals; never prints):
#   sl_free_kb        -> SL_FREE_KB   available KB of the first readable candidate, "" when unknown
#   sl_required_kb    -> SL_REQUIRED_KB  UCI quecmanager.update.min_free_kb clamped 2048..65536, else 10752
#   sl_install_check  -> both of the above and SL_OK = 1 | 0 | "" (unknown free space is "" - callers
#                        fail OPEN, because refusing an update on an unreadable df is worse than the risk)
# =============================================================================

[ -n "$_STORAGE_LIB_LOADED" ] && return 0
_STORAGE_LIB_LOADED=1

SL_DEFAULT_REQUIRED_KB=10752
SL_MIN_REQUIRED_KB=2048
SL_MAX_REQUIRED_KB=65536

SL_FREE_KB=""
SL_REQUIRED_KB="$SL_DEFAULT_REQUIRED_KB"
SL_OK=""

# df -P -k PATH -> data row; field 4 is Available. -P keeps a long UBIFS device
# name on one line (BusyBox df wraps it otherwise and shifts the columns).
sl_free_kb() {
    local p
    local v
    SL_FREE_KB=""
    for p in ${QM_STORAGE_PATHS:-/overlay /usrdata /www}; do
        [ -e "$p" ] || continue
        v=$(df -P -k "$p" 2>/dev/null | awk 'NR == 2 && $4 ~ /^[0-9]+$/ { print $4; exit }')
        case "$v" in
            ''|*[!0-9]*) continue ;;
        esac
        SL_FREE_KB="$v"
        return 0
    done
    return 1
}

sl_required_kb() {
    local v
    SL_REQUIRED_KB="$SL_DEFAULT_REQUIRED_KB"
    v=$(uci -q get quecmanager.update.min_free_kb 2>/dev/null)
    case "$v" in
        ''|*[!0-9]*) return 0 ;;
    esac
    # Strip leading zeros so a value like 08192 is not read as octal.
    v=$(printf '%s' "$v" | awk '{ printf "%d", $1 + 0 }')
    [ "$v" -lt "$SL_MIN_REQUIRED_KB" ] && v="$SL_MIN_REQUIRED_KB"
    [ "$v" -gt "$SL_MAX_REQUIRED_KB" ] && v="$SL_MAX_REQUIRED_KB"
    SL_REQUIRED_KB="$v"
    return 0
}

sl_install_check() {
    sl_required_kb
    sl_free_kb || true
    SL_OK=""
    if [ -n "$SL_FREE_KB" ]; then
        if [ "$SL_FREE_KB" -ge "$SL_REQUIRED_KB" ]; then SL_OK=1; else SL_OK=0; fi
    fi
    return 0
}
