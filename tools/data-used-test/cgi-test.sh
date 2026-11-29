#!/bin/sh
# cgi-test.sh - dev-only test of network/data_used.sh (GET with daily + quota,
# POST set_quota). Runs the real CGI against a stub cgi_base.sh, a file-backed
# uci stub and scratch files; nothing on the host is touched.
#   usage: sh cgi-test.sh /path/to/network/data_used.sh
CGI="${1:?path to the data_used.sh CGI}"
T="${TMPDIR:-/tmp}/du_cgi.$$"
rm -rf "$T"
mkdir -p "$T/bin" "$T/lib" "$T/state"
trap 'rm -rf "$T"' EXIT

# --- stub library (the CGI sources an absolute path: rewrite it in a copy) -----
cat > "$T/lib/cgi_base.sh" <<'LIB'
qlog_init() { :; }
qlog_info() { :; }
qlog_warn() { :; }
cgi_headers() { :; }
cgi_handle_options() { :; }
cgi_read_post() { POST_DATA=$(cat); }
cgi_error() { jq -cn --arg e "$1" --arg d "${2:-}" '{success:false,error:$e,detail:$d}'; }
cgi_method_not_allowed() { echo '{"success":false,"error":"method_not_allowed"}'; exit 0; }
LIB
sed "s#/usr/lib/qmanager/cgi_base.sh#$T/lib/cgi_base.sh#" "$CGI" > "$T/cgi.sh"

# --- uci stub: "key=value" lines; a section is the key with its type as value ---
cat > "$T/bin/uci" <<'UCI'
#!/bin/sh
DB="$UCI_DB"; touch "$DB"
q=0; [ "$1" = "-q" ] && { q=1; shift; }
cmd="$1"; shift
case "$cmd" in
    get) v=$(grep "^$1=" "$DB" | head -n 1 | cut -d= -f2-); [ -n "$v" ] || exit 1; echo "$v" ;;
    set) k="${1%%=*}"; v="${1#*=}"; grep -v "^$k=" "$DB" > "$DB.n"; echo "$k=$v" >> "$DB.n"; mv "$DB.n" "$DB" ;;
    delete) grep -v "^$1=" "$DB" > "$DB.n"; mv "$DB.n" "$DB" ;;
    commit) echo "$1" >> "$DB.commits" ;;
    *) exit 1 ;;
esac
UCI
chmod +x "$T/bin/uci"

export UCI_DB="$T/uci.db"
export QM_DU_MIRROR="$T/mirror.json"
export QM_DU_DAILY="$T/state/data_used_daily.txt"
export PATH="$T/bin:$PATH"

fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: want '$2' got '$3'"; fails=$((fails + 1)); fi; }
get() { REQUEST_METHOD=GET sh "$T/cgi.sh"; }
post() { printf '%s' "$1" | REQUEST_METHOD=POST CONTENT_LENGTH=${#1} sh "$T/cgi.sh"; }
j() { jq -r "$1"; }

MIRROR_JSON='{"schema":1,"rx_bytes":5000,"tx_bytes":600,"since":1792000000,"updated":1792500000,"iface":"rmnet_mhi0.1","source":"netdev","iface_present":true,"iface_resets":0,"boot_id":"b","prev_rx":1,"prev_tx":1,"day":"2026-11-29","day_rx":300,"day_tx":30}'

# --- GET: nothing yet ---------------------------------------------------------------
out=$(get)
check "no mirror: available false" false "$(echo "$out" | j .available)"
check "no mirror: daily empty" "[]" "$(echo "$out" | jq -c .daily)"
check "no mirror: quota defaults" '{"monthly_gb":null,"reset_day":1}' "$(echo "$out" | jq -c .quota)"
check "no mirror: success" true "$(echo "$out" | j .success)"

# --- GET: mirror + closed days ------------------------------------------------------
echo "$MIRROR_JSON" > "$QM_DU_MIRROR"
printf '2026-11-27 100 10\n2026-11-28 200 20\n' > "$QM_DU_DAILY"
out=$(get)
check "available" true "$(echo "$out" | j .available)"
check "totals" "5000/600" "$(echo "$out" | j '"\(.rx_bytes)/\(.tx_bytes)"')"
check "source default netdev" netdev "$(echo "$out" | j .source)"
check "daily = closed + today, oldest first" '[["2026-11-27",100,10],["2026-11-28",200,20],["2026-11-29",300,30]]' "$(echo "$out" | jq -c .daily)"

# today also present in the file (crash replay): the mirror wins, no duplicate
printf '2026-11-28 200 20\n2026-11-29 250 25\n' > "$QM_DU_DAILY"
check "today not duplicated" '[["2026-11-28",200,20],["2026-11-29",300,30]]' "$(get | jq -c .daily)"

# malformed lines are skipped
printf 'garbage\n2026-11-28 200 20\n2026-13 5 5\n2026-11-28 x 1\n2026-11-28 1 2 3\n\n' > "$QM_DU_DAILY"
check "malformed lines skipped" '[["2026-11-28",200,20],["2026-11-29",300,30]]' "$(get | jq -c .daily)"

# mirror without a day: closed days only
jq 'del(.day,.day_rx,.day_tx)' "$QM_DU_MIRROR" > "$T/m2" && mv "$T/m2" "$QM_DU_MIRROR"
check "no open day" '[["2026-11-28",200,20]]' "$(get | jq -c .daily)"
echo "$MIRROR_JSON" > "$QM_DU_MIRROR"

# 400-day cap on GET (450 stored lines -> 399 closed + today = 400)
i=0; : > "$QM_DU_DAILY"
while [ "$i" -lt 450 ]; do
    printf '2025-01-%02d %s 1\n' $(( i % 28 + 1 )) "$i" >> "$QM_DU_DAILY"
    i=$((i + 1))
done
out=$(get)
check "cap: 400 entries" 400 "$(echo "$out" | jq '.daily | length')"
check "cap: today is last" 2026-11-29 "$(echo "$out" | jq -r '.daily[-1][0]')"
check "cap: oldest kept is line 52" 51 "$(echo "$out" | jq -r '.daily[0][1]')"
rm -f "$QM_DU_DAILY"

# unreadable mirror: still answers
echo "not json" > "$QM_DU_MIRROR"
check "bad mirror: available false" false "$(get | j .available)"
echo "$MIRROR_JSON" > "$QM_DU_MIRROR"

# --- POST set_quota -------------------------------------------------------------------
out=$(post '{"action":"set_quota","monthly_gb":50,"reset_day":15}')
check "set: success" true "$(echo "$out" | j .success)"
check "set: echoes quota" '{"monthly_gb":50,"reset_day":15}' "$(echo "$out" | jq -c .quota)"
check "set: uci monthly_gb" "quecmanager.data_used.monthly_gb=50" "$(grep monthly_gb "$UCI_DB")"
check "set: uci section type" "quecmanager.data_used=data_used" "$(grep '^quecmanager.data_used=' "$UCI_DB")"
check "set: committed" quecmanager "$(tail -n 1 "$UCI_DB.commits")"
check "GET reads it back" '{"monthly_gb":50,"reset_day":15}' "$(get | jq -c .quota)"

out=$(post '{"action":"set_quota","monthly_gb":12.5}')
check "decimal quota" '{"monthly_gb":12.5,"reset_day":15}' "$(echo "$out" | jq -c .quota)"
check "omitted reset_day unchanged" 15 "$(echo "$out" | jq .quota.reset_day)"
out=$(post '{"action":"set_quota","reset_day":28}')
check "reset_day alone" '{"monthly_gb":12.5,"reset_day":28}' "$(echo "$out" | jq -c .quota)"
out=$(post '{"action":"set_quota","monthly_gb":100000,"reset_day":1}')
check "upper bound accepted" 100000 "$(echo "$out" | jq .quota.monthly_gb)"
out=$(post '{"action":"set_quota","monthly_gb":null}')
check "null clears the quota" '{"monthly_gb":null,"reset_day":1}' "$(echo "$out" | jq -c '.quota | .reset_day = 1')"
check "null removes the uci option" 0 "$(grep -c monthly_gb "$UCI_DB")"

# rejections leave UCI untouched
post '{"action":"set_quota","monthly_gb":7,"reset_day":3}' >/dev/null
before=$(cat "$UCI_DB")
rej() { # name body error
    out=$(post "$2")
    check "$1: error code" "$3" "$(echo "$out" | j .error)"
    check "$1: success false" false "$(echo "$out" | j .success)"
    check "$1: uci unchanged" "$before" "$(cat "$UCI_DB")"
}
rej "zero" '{"action":"set_quota","monthly_gb":0}' invalid_monthly_gb
rej "negative" '{"action":"set_quota","monthly_gb":-5}' invalid_monthly_gb
rej "too big" '{"action":"set_quota","monthly_gb":100000.5}' invalid_monthly_gb
rej "string" '{"action":"set_quota","monthly_gb":"50"}' invalid_monthly_gb
rej "bool" '{"action":"set_quota","monthly_gb":true}' invalid_monthly_gb
rej "exponent form" '{"action":"set_quota","monthly_gb":1e-7}' invalid_monthly_gb
rej "reset_day 0" '{"action":"set_quota","reset_day":0}' invalid_reset_day
rej "reset_day 29" '{"action":"set_quota","reset_day":29}' invalid_reset_day
rej "reset_day fraction" '{"action":"set_quota","reset_day":1.5}' invalid_reset_day
rej "reset_day string" '{"action":"set_quota","reset_day":"5"}' invalid_reset_day
rej "reset_day null" '{"action":"set_quota","reset_day":null}' invalid_reset_day
rej "valid gb + bad day writes nothing" '{"action":"set_quota","monthly_gb":99,"reset_day":40}' invalid_reset_day
rej "nothing to set" '{"action":"set_quota"}' nothing_to_set
rej "unknown action" '{"action":"reset"}' unknown_action
rej "no action" '{"monthly_gb":5}' missing_action
rej "not json" 'hello' missing_action
rej "array body" '[1]' missing_action

# a hostile hand-edited UCI value never reaches the UI
printf 'quecmanager.data_used.monthly_gb=abc\nquecmanager.data_used.reset_day=99\n' > "$UCI_DB"
check "bad uci falls back" '{"monthly_gb":null,"reset_day":1}' "$(get | jq -c .quota)"
printf 'quecmanager.data_used.monthly_gb=999999\nquecmanager.data_used.reset_day=0\n' > "$UCI_DB"
check "out-of-range uci falls back" '{"monthly_gb":null,"reset_day":1}' "$(get | jq -c .quota)"

out=$(REQUEST_METHOD=PUT sh "$T/cgi.sh")
check "other method refused" method_not_allowed "$(echo "$out" | j .error)"

echo "fails=$fails"
[ "$fails" -eq 0 ]
