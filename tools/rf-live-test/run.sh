#!/bin/sh
# run.sh - rf_live harness. Feeds fixture AT replies to the real daemon (test
# hooks) and asserts the JSON snapshot. Needs jq (local only). Usage: sh run.sh
# Env: HT_SH (shell under test, default sh).
HERE="$(cd "$(dirname "$0")" && pwd)"
DAEMON="$HERE/../../scripts/usr/bin/qmanager_rf_live"
SH="${HT_SH:-sh}"
T="${RF_TMP:-/tmp/rf-live-test.$$}"
PASS=0
FAIL=0
REAL_FLOCK=0
command -v flock >/dev/null 2>&1 && REAL_FLOCK=1
[ "$REAL_FLOCK" = 1 ] || PATH="$HERE/bin:$PATH"
rm -rf "$T"; mkdir -p "$T"
trap 'rm -rf "$T"' EXIT

ok() { PASS=$((PASS + 1)); }
bad() { FAIL=$((FAIL + 1)); printf 'FAIL %s\n       got : %s\n       want: %s\n' "$1" "$2" "$3"; }
eq() { if [ "$2" = "$3" ]; then ok; else bad "$1" "$2" "$3"; fi; }
j() { jq -c "$1" "$OUTF" 2>/dev/null; }

# run_case <name> <ticks> [env assignments...]: fresh run dir, fresh lease.
run_case() {
    NAME="$1"; TICKS="$2"; shift 2
    RUN="$T/$NAME/run"; OUTF="$T/$NAME/out.json"; CALLS="$T/$NAME/calls.log"
    mkdir -p "$RUN"; : > "$CALLS"
    [ -f "$T/$NAME/uptime" ] || echo "100.00 0.00" > "$T/$NAME/uptime"
    [ -f "$RUN/rf_live.lease" ] || echo 100 > "$RUN/rf_live.lease"
    # keep the last snapshot: the daemon removes OUT on exit, so copy it from a tee dir
    env RF_LIVE_TEST=1 RF_RUN_DIR="$RUN" RF_OUT="$T/$NAME/live.json" RF_QCMD="${QCMD:-$HERE/fake_qcmd.sh}" \
        RF_UPTIME="$T/$NAME/uptime" RF_MAX_TICKS="$TICKS" RF_NO_SLEEP=1 RF_DATE_CMD="echo 1795800000" \
        RF_FIX="$HERE/fixtures" RF_CALLS="$CALLS" RF_SYS_NET="$T/$NAME/net" RF_PROC_ROUTE="$T/$NAME/route" \
        "$@" $SH "$DAEMON"
    RC=$?
}

# The daemon removes its snapshot on exit. Tests read the last one through
# RF_KEEP=1, a hook honoured only under RF_LIVE_TEST.

printf 'rf-live harness (%s)\n' "$SH"

# ---- 1. NSA, one full tick -----------------------------------------------------
QCMD="" run_case nsa 1 RF_KEEP=1
OUTF="$T/nsa/live.json"
eq "nsa: valid JSON" "$(jq -e . "$OUTF" >/dev/null 2>&1 && echo yes)" yes
eq "nsa: rat" "$(j .rat)" '"NSA"'
eq "nsa: state" "$(j .state)" '"CONNECT"'
eq "nsa: ts/seq" "$(j '[.ts,.seq]')" '[1795800000,1]'
eq "nsa: lte serving" "$(j '[.lte.band,.lte.earfcn,.lte.pci,.lte.bw_mhz,.lte.rsrp,.lte.rsrq,.lte.rssi,.lte.sinr]')" '[1,250,104,10,-75,-11,-46,4]'
eq "nsa: nr serving" "$(j '[.nr.band,.nr.arfcn,.nr.pci,.nr.bw_mhz,.nr.scs_khz,.nr.rsrp,.nr.rsrq,.nr.sinr]')" '[41,509070,47,50,30,-58,-10,30]'
eq "nsa: lte l1" "$(j '[.lte.mcs,.lte.ri,.lte.cqi,.lte.pmi,.lte.ul_mcs,.lte.prb]')" '[8,1,5,0,5,6]'
eq "nsa: nr l1" "$(j '[.nr.mcs,.nr.ri,.nr.cqi,.nr.pmi,.nr.ul_mcs,.nr.prb]')" '[1,1,15,7,25,2]'
eq "nsa: lte tx (-32768 -> null)" "$(j '.lte.tx')" '{"pusch":17,"pucch":-13,"srs":null,"prach":4}'
eq "nsa: nr tx" "$(j '.nr.tx')" '{"pusch":13,"pucch":-22,"srs":20,"prach":-20}'
eq "nsa: rrc" "$(j .rrc)" '{"rat":"LTE","state":4}'
eq "nsa: modem throughput" "$(j .modem)" '{"dl_bps":299388,"ul_bps":96672}'
eq "nsa: timing/pathloss" "$(j '[.lte.ta,.nr.ta,.nr.pathloss]')" '[3,-512,80]'
eq "nsa: lte ant" "$(j .lte.ant)" '[-85,-124,-118,-75]'
eq "nsa: nr ant (-32768 -> null)" "$(j .nr.ant)" '[-58,-99,null,null]'
eq "nsa: beams count" "$(j '.beams|length')" 6
eq "nsa: beam row [pci,beam,rsrp,rsrq]" "$(j '.beams[0]')" '[47,0,-80,-11]'
eq "nsa: beam count field is not the beam" "$(j '[.beams[]|.[1]]')" '[0,4,5,6,0,2]'
eq "nsa: beam PCIs" "$(j '[.beams[]|.[0]]')" '[47,47,47,47,45,776]'
eq "nsa: carriers" "$(j '[.carriers[]|[.type,.tech,.band,.bw_mhz,.pci,.rsrp]]')" '[["PCC","LTE","B1",10,104,-75],["SCC","NR","N41",50,47,-62]]'
eq "nsa: nr carrier snr" "$(j '.carriers[1].sinr')" 29.1
eq "nsa: slow_mono set" "$(j '.slow_mono != null')" true
eq "nsa: traffic null without route" "$(j '.traffic')" '{"iface":null,"rx_bps":null,"tx_bps":null}'
no_mimo=$(grep -c 'mimo_layers' "$T/nsa/calls.log")
eq "nsa: never reads mimo_layers" "$no_mimo" 0
sets=$(grep -Ec 'QCAINFO=|QNWCFG="[a-z0-9_/]*",[0-9]|QNWPREFCFG|CFUN|QNWLOCK|QSCAN' "$T/nsa/calls.log")
eq "nsa: no set commands" "$sets" 0
eq "nsa: batched calls (serving + 3 fast + 1 slow + 1 ta + qcainfo + qrsrp)" "$(wc -l < "$T/nsa/calls.log" | tr -d ' ')" 8

# ---- 2. LTE only: no NR reads, nr null ---------------------------------------
QCMD="" run_case lte 1 RF_KEEP=1 RF_QENG=qeng_lte.txt
OUTF="$T/lte/live.json"
eq "lte: valid JSON" "$(jq -e . "$OUTF" >/dev/null 2>&1 && echo yes)" yes
eq "lte: rat/state" "$(j '[.rat,.state]')" '["LTE","NOCONN"]'
eq "lte: nr null" "$(j .nr)" null
eq "lte: serving" "$(j '[.lte.band,.lte.pci,.lte.bw_mhz,.lte.rsrp,.lte.sinr]')" '[1,104,10,-75,4]'
eq "lte: no nr5g command issued" "$(grep -c 'nr5g\|ssb_beam' "$T/lte/calls.log")" 0
eq "lte: mcs from lte_csi" "$(j .lte.mcs)" 8

# ---- 3. SA ---------------------------------------------------------------------
QCMD="" run_case sa 1 RF_KEEP=1 RF_QENG=qeng_sa.txt
OUTF="$T/sa/live.json"
eq "sa: valid JSON" "$(jq -e . "$OUTF" >/dev/null 2>&1 && echo yes)" yes
eq "sa: rat, lte null" "$(j '[.rat,.lte]')" '["SA",null]'
eq "sa: nr serving" "$(j '[.nr.band,.nr.arfcn,.nr.pci,.nr.bw_mhz,.nr.scs_khz,.nr.rsrp,.nr.rsrq,.nr.sinr]')" '[41,509070,47,50,30,-62,-11,25]'
eq "sa: no lte_ command" "$(grep -c 'lte_' "$T/sa/calls.log")" 0

# ---- 4. Batch fallback on an AT ERROR ----------------------------------------
QCMD="" run_case err 2 RF_KEEP=1 RF_ERRKEY=nr5g_dlMCS
OUTF="$T/err/live.json"
eq "err: still valid JSON" "$(jq -e . "$OUTF" >/dev/null 2>&1 && echo yes)" yes
eq "err: other keys survive the failing batch" "$(j '[.nr.cqi,.nr.ul_mcs,.lte.ul_mcs]')" '[15,25,5]'
single=$(grep -c '^AT+QNWCFG="[a-z0-9_/]*"$' "$T/err/calls.log")
[ "$single" -gt 4 ] && ok || bad "err: falls back to one key per call" "$single" ">4"

# ---- 5. Broker busy / scan: error snapshot --------------------------------------
QCMD="" run_case busy 1 RF_KEEP=1 RF_FAIL=modem_busy
OUTF="$T/busy/live.json"
eq "busy: error snapshot" "$(j '[.available,.error]')" '[true,"busy"]'
QCMD="" run_case scan 1 RF_KEEP=1 RF_FAIL=scan_in_progress
OUTF="$T/scan/live.json"
eq "scan: error snapshot" "$(j .error)" '"scan"'
eq "busy: only the serving read was attempted" "$(wc -l < "$T/busy/calls.log" | tr -d ' ')" 1

# ---- 6. Lease logic ---------------------------------------------------------------
mkdir -p "$T/stale/run"; echo "100.00 0.00" > "$T/stale/uptime"; echo 80 > "$T/stale/run/rf_live.lease"
QCMD="" run_case stale 5 RF_KEEP=1
eq "lease: 20 s old -> exits at once, no AT" "$(wc -l < "$T/stale/calls.log" | tr -d ' ')" 0
eq "lease: expired exit code" "$RC" 0
eq "lease: nothing published" "$([ -f "$T/stale/live.json" ] && echo yes || echo no)" no
eq "lease: pid file removed" "$([ -f "$T/stale/run/rf_live.pid" ] && echo yes || echo no)" no

mkdir -p "$T/nolease2/run"; echo "100.00 0.00" > "$T/nolease2/uptime"; echo junk > "$T/nolease2/run/rf_live.lease"
QCMD="" run_case nolease2 5 RF_KEEP=1
eq "lease: garbage stamp -> exits at once" "$(wc -l < "$T/nolease2/calls.log" | tr -d ' ')" 0

# expiry mid-run: every AT call advances the clock 3 s; stamp 100 -> dead after >10 s
mkdir -p "$T/expire/run"; echo "100.00 0.00" > "$T/expire/uptime"; echo 100 > "$T/expire/run/rf_live.lease"
QCMD="$HERE/fake_qcmd_adv.sh" run_case expire 50 RF_KEEP=1 RF_ADV_CS=300 RF_ADV_BYTES=0
n=$(wc -l < "$T/expire/calls.log" | tr -d ' ')
[ "$n" -ge 3 ] && [ "$n" -le 9 ] && ok || bad "lease: expires mid-run (calls made)" "$n" "3..9"
eq "lease: mid-run expiry exit code" "$RC" 0

# fresh lease keeps it alive for the full tick budget
mkdir -p "$T/alive/run"; echo "100.00 0.00" > "$T/alive/uptime"; echo 100 > "$T/alive/run/rf_live.lease"
QCMD="" run_case alive 4 RF_KEEP=1
OUTF="$T/alive/live.json"
eq "lease: fresh stamp runs the tick budget (seq 4)" "$(j .seq)" 4

# ---- 7. Default-route traffic --------------------------------------------------
mkdir -p "$T/net/net/rmnet_mhi0.1/statistics" "$T/net/net/rmnet_mhi0/statistics" "$T/net/run"
printf 'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n' > "$T/net/route"
printf 'rmnet_mhi0.1\t00000000\t01020304\t0003\t0\t0\t0\t00000000\t0\t0\t0\n' >> "$T/net/route"
printf 'br-lan\t0058A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n' >> "$T/net/route"
echo 1000000 > "$T/net/net/rmnet_mhi0.1/statistics/rx_bytes"; echo 5000 > "$T/net/net/rmnet_mhi0.1/statistics/tx_bytes"
echo 9999999 > "$T/net/net/rmnet_mhi0/statistics/rx_bytes"; echo 9999999 > "$T/net/net/rmnet_mhi0/statistics/tx_bytes"
echo "100.00 0.00" > "$T/net/uptime"; echo 100 > "$T/net/run/rf_live.lease"
# one call = 25 cs and 31250 rx bytes -> 31250*800/25 = 1 000 000 bit/s whatever the call count
QCMD="$HERE/fake_qcmd_adv.sh" run_case net 2 RF_KEEP=1 RF_ADV_CS=25 RF_ADV_BYTES=31250 RF_RXFILE="$T/net/net/rmnet_mhi0.1/statistics/rx_bytes"
OUTF="$T/net/live.json"
eq "traffic: default-route iface only" "$(j .traffic.iface)" '"rmnet_mhi0.1"'
eq "traffic: rx_bps from counter delta / uptime delta" "$(j .traffic.rx_bps)" 1000000
eq "traffic: tx_bps (counter flat -> 0)" "$(j .traffic.tx_bps)" 0

# ---- 8. Exit removes the snapshot (the page must never read a dead sampler's file)
mkdir -p "$T/gone/run"; echo "100.00 0.00" > "$T/gone/uptime"; echo 100 > "$T/gone/run/rf_live.lease"
QCMD="" run_case gone 2
eq "exit: snapshot removed" "$([ -f "$T/gone/live.json" ] && echo yes || echo no)" no
eq "exit: pid file removed" "$([ -f "$T/gone/run/rf_live.pid" ] && echo yes || echo no)" no

# ---- 9. Singleton: a second instance exits at the flock --------------------------
if [ "$REAL_FLOCK" = 1 ]; then
    mkdir -p "$T/one/run"; echo "100.00 0.00" > "$T/one/uptime"; echo 100 > "$T/one/run/rf_live.lease"
    ( exec 9>> "$T/one/run/rf_live.lock"; flock -n 9; QCMD="" run_case one 3 RF_KEEP=1 ) 
    eq "singleton: second instance made no AT call while the lock is held" "$(wc -l < "$T/one/calls.log" | tr -d ' ')" 0
fi

printf '%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
