#!/bin/sh
# run.sh - run every speed test test. Usage: sh run.sh   (ST_SH=dash|sh|ash)
ST_HERE="$(cd "$(dirname "$0")" && pwd)"
export ST_HERE
rc=0
for t in "$ST_HERE"/t_*.sh; do
    ${ST_SH:-dash} "$t" || rc=1
done
[ "$rc" -eq 0 ] && echo "ALL PASS" || echo "SOME FAILED"
exit "$rc"
