#!/bin/sh
# fake_qcmd.sh - stand-in for qcmd: answers from fixtures, logs every call.
# Env: RF_FIX (fixtures dir) RF_QENG (fixture name) RF_CALLS (call log)
#      RF_ERRKEY (a QNWCFG key that answers ERROR) RF_FAIL (broker error code, all calls)
echo "$1" >> "$RF_CALLS"
if [ -n "$RF_FAIL" ]; then echo "ERROR: $RF_FAIL" >&2; exit 1; fi
case "$1" in
    'AT+QENG="servingcell"') cat "$RF_FIX/${RF_QENG:-qeng_nsa.txt}"; exit 0 ;;
    AT+QCAINFO) cat "$RF_FIX/qcainfo.txt"; exit 0 ;;
    AT+QRSRP) cat "$RF_FIX/qrsrp.txt"; exit 0 ;;
esac
# AT+QNWCFG="a";+QNWCFG="b" -> one fixture line per key, ERROR stops the line
echo "$1" | awk -v fix="$RF_FIX" -v errkey="$RF_ERRKEY" '
BEGIN { RS = ";" }
{
    k = $0; sub(/^AT/, "", k); sub(/^\+QNWCFG="/, "", k); sub(/".*$/, "", k); gsub(/\n/, "", k)
    if (k == errkey) { print "ERROR"; exit }
    for (i = 0; i < 2; i++) {
        f = (i == 0) ? fix "/qnwcfg.txt" : fix "/ssb.txt"
        while ((getline l < f) > 0) if (index(l, "+QNWCFG: \"" k "\",") == 1) print l
        close(f)
    }
}
END { print "OK" }'
exit 0
