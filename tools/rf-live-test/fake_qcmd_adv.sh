#!/bin/sh
# fake_qcmd_adv.sh - fake_qcmd.sh that also advances the fake clock and the fake
# default-route counters on EVERY call, so rates and lease expiry are testable.
# Env: RF_UPTIME (file) RF_ADV_CS (centiseconds per call) RF_RXFILE RF_ADV_BYTES
u=$(cut -d' ' -f1 "$RF_UPTIME"); ip=${u%%.*}; fp=${u#*.}
cs=$((ip * 100 + $(echo "$fp" | sed 's/^0*//; s/^$/0/') + RF_ADV_CS))
printf '%s.%02d 0.00\n' $((cs / 100)) $((cs % 100)) > "$RF_UPTIME"
if [ -n "$RF_RXFILE" ]; then
    rx=$(cat "$RF_RXFILE"); echo $((rx + RF_ADV_BYTES)) > "$RF_RXFILE"
fi
exec "$(dirname "$0")/fake_qcmd.sh" "$@"
