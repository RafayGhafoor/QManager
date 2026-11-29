#!/bin/sh
# t_live.sh - poller live facts for status.json: cell lock reads and the
# per-cycle prepare (live_publish_prepare).
HT_NAME="t_live"
. "${HT_HERE:-$(cd "$(dirname "$0")" && pwd)}/lib.sh"
ht_stubs
_CR=$(printf '\r')
_NL='
'
_AT_BUSY=0
_AT_LATCH=1
_QRAW=""
_QERR=""
_tap_at() { :; }
FAKE_RC=0
FAKE4=""
FAKE5=""
CALLS=0
CMDS=""
_qc_read() {
    CALLS=$((CALLS + 1))
    CMDS="${CMDS}|$1"
    _QRAW=""; _QERR=""
    [ "$FAKE_RC" -eq 0 ] || { _QERR="ERROR: modem_busy"; [ "$FAKE_RC" -eq 3 ] && _AT_BUSY=1; return "$FAKE_RC"; }
    case "$1" in
        *common/4g*) _QRAW="$FAKE4" ;;
        *common/5g*) _QRAW="$FAKE5" ;;
    esac
    return 0
}
{
    awk '/^_rm_chars\(\) \{/ { p = 1 } p { print } p && /^}/ { exit }' "$HT_POLLER"
    awk '/^_first_line_with\(\) \{/ { p = 1 } p { print } p && /^}/ { exit }' "$HT_POLLER"
    awk '/^CL_EVERY=/ { p = 1 } /^# =+$/ && p { exit } p { print }' "$HT_POLLER"
} > "$HT_TMP/live_fns.sh"
. "$HT_TMP/live_fns.sh"
# the l1 lib supplies l1_live_get / the l1_* globals
. "$HT_LIB/l1_stats.sh"
_ch_cqi() { _CI="$1"; }

# --- parser ------------------------------------------------------------------------
p() { _cl_parse "$1" "$2"; echo "$_CL_V"; }
eq "4g no lock" "$(p '+QNWLOCK: "common/4g",0
OK' common/4g)" false
eq "4g no lock with CR" "$(p "+QNWLOCK: \"common/4g\",0$_CR
OK" common/4g)" false
eq "4g locked, one cell" "$(p '+QNWLOCK: "common/4g",1,250,104' common/4g)" true
eq "4g locked, two cells" "$(p '+QNWLOCK: "common/4g",2,250,104,1300,5' common/4g)" true
eq "5g no lock" "$(p '+QNWLOCK: "common/5g",0' common/5g)" false
eq "5g locked" "$(p '+QNWLOCK: "common/5g",47,509070,30,41' common/5g)" true
eq "5g locked to PCI 0" "$(p '+QNWLOCK: "common/5g",0,509070,30,41' common/5g)" true
eq "5g bare key = no lock" "$(p '+QNWLOCK: "common/5g"' common/5g)" false
eq "leading zeros = zero" "$(p '+QNWLOCK: "common/4g",00' common/4g)" false
eq "leading zero 08 is a number" "$(p '+QNWLOCK: "common/4g",08' common/4g)" true
eq "OK only = not answered" "$(p 'OK' common/4g)" null
eq "ERROR = not answered" "$(p '+CME ERROR: 3' common/4g)" null
eq "other key line is not this key" "$(p '+QNWLOCK: "common/5g",0' common/4g)" null
eq "garbage field" "$(p '+QNWLOCK: "common/4g",x' common/4g)" null
eq "empty" "$(p '' common/4g)" null

# --- cadence and discipline -------------------------------------------------------
reset() {
    cl_lte=null; cl_nr=null; cl_age=null; _CL_READ_MONO=0; _CL_NEXT_MONO=0
    CALLS=0; CMDS=""; FAKE_RC=0; _AT_BUSY=0; ap_tier=active; _MONO_TOP=5000
    FAKE4='+QNWLOCK: "common/4g",0'; FAKE5='+QNWLOCK: "common/5g",0'
}
reset
cell_lock_sample
eq "first call reads both" "$CALLS" 2
eq "read-only commands only" "$CMDS" '|AT+QNWLOCK="common/4g"|AT+QNWLOCK="common/5g"'
eq "unlocked both" "$cl_lte/$cl_nr" "false/false"
eq "read mono recorded" "$_CL_READ_MONO" 5000
_MONO_TOP=5002; cell_lock_sample
eq "2 s later: no read" "$CALLS" 2
_MONO_TOP=5059; cell_lock_sample
eq "59 s later: no read" "$CALLS" 2
_MONO_TOP=5060
FAKE4='+QNWLOCK: "common/4g",1,250,104'
cell_lock_sample
eq "60 s later: reads again" "$CALLS" 4
eq "lock now reported" "$cl_lte/$cl_nr" "true/false"

reset; ap_tier=deep
cell_lock_sample
eq "deep tier: no AT" "$CALLS" 0
ap_tier=idle; cell_lock_sample
eq "idle tier reads" "$CALLS" 2

# busy: retry in 10 s, keep the previous value, age is not refreshed
reset; cell_lock_sample
FAKE4='+QNWLOCK: "common/4g",1,250,104'; FAKE_RC=3; _AT_BUSY=0
_MONO_TOP=5060; CALLS=0; cell_lock_sample
eq "busy: one attempt" "$CALLS" 1
eq "busy: previous value kept" "$cl_lte" false
eq "busy: read mono not advanced" "$_CL_READ_MONO" 5000
eq "busy: next try in 10 s" "$_CL_NEXT_MONO" 5070
_AT_BUSY=0; FAKE_RC=0; _MONO_TOP=5070; CALLS=0; cell_lock_sample
eq "retry succeeds" "$cl_lte" true

# the cycle's latch was already tripped by an earlier read: not run at all
reset; _AT_BUSY=1; cell_lock_sample
eq "latched busy: no AT" "$CALLS" 0
eq "latched busy: still due next cycle" "$_CL_NEXT_MONO" 0

# a failed read (rc 1) keeps values; unparsable reply keeps values
reset; cell_lock_sample
FAKE_RC=1; _MONO_TOP=5060; cell_lock_sample
eq "failed read keeps value" "$cl_lte/$cl_nr" "false/false"
FAKE_RC=0; FAKE4='OK'; FAKE5='OK'; _MONO_TOP=5120; cell_lock_sample
eq "unanswered read keeps value" "$cl_lte/$cl_nr" "false/false"
eq "unanswered read does not refresh age" "$_CL_READ_MONO" 5000

# uptime unreadable: nothing
reset; _MONO_TOP=0; cell_lock_sample
eq "no uptime: no AT" "$CALLS" 0

# --- live_publish_prepare ------------------------------------------------------------
reset; cell_lock_sample
_MONO_TOP=5012
L1_ENABLED=0; qe_lte_cqi=9
live_publish_prepare
eq "age of the lock read" "$cl_age" 12
eq "l1 off: no cqi fallback" "$l1_en/$l1_lte_cqi" "false/null"
L1_ENABLED=1; l1_live_reset
live_publish_prepare
eq "l1 on, nothing sampled: qeng cqi fills in" "$l1_en/$l1_lte_cqi" "true/9"
qe_lte_cqi=""
live_publish_prepare
eq "no qeng cqi: null" "$l1_lte_cqi" null
_CL_READ_MONO=0; live_publish_prepare
eq "never read: age null" "$cl_age" null

ht_done
