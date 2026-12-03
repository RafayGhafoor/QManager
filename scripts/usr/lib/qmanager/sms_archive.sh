#!/bin/sh
# sms_archive.sh — received SMS kept on flash instead of in the modem.
#
# The modem's message store is small (ME 255 slots) and a full store makes the
# modem refuse every new message (measured 2026-12-03: ME 255/255, nothing
# stored for three weeks, no error anywhere but the settings dialog). So
# received messages are MOVED here: sms_archive_sync copies every settled
# message from ME + SM into SMS_ARCHIVE_FILE, then deletes it from the modem,
# and the archive keeps the newest `quecmanager.sms.archive_keep` (default 200).
#
#   SMS_ARCHIVE_FILE (default /usrdata/qmanager/sms_archive.json): a JSON array
#   of {id, sender, content, timestamp, time, parts}, multi-part already
#   joined. `timestamp` is the modem's "MM/DD/YY HH:MM:SS" (device local),
#   `time` its UTC epoch, `id` a counter that never repeats.
#
# Order of a sync: list the modem -> write the archive durably -> delete from
# the modem. A crash between the last two leaves a message in both places;
# the next sync recognises it (same sender + timestamp + content) and only
# deletes it, and the inbox hides the modem copy meanwhile.
#
# A message is moved once it is SMS_ARCHIVE_HOLD_SEC old (the SMS forwarder
# polls the modem every 15 s and fingerprints what it sees there), and a
# multi-part message once every part has arrived, or SMS_ARCHIVE_PARTIAL_SEC
# after its first part when one never does.
#
# Every write is read-modify-write under SMS_ARCHIVE_LOCK (its own flock, never
# the modem lock: qsms takes that inside the broker) and lands through a
# same-dir temp + rename. A missing or corrupt file reads as [].
#
# Override SMS_ARCHIVE_FILE / SMS_ARCHIVE_LOCK before sourcing to test against
# a scratch path.

[ -n "$_QM_SMS_ARCHIVE_LOADED" ] && return 0
_QM_SMS_ARCHIVE_LOADED=1

[ -f /usr/lib/qmanager/safe_tmp.sh ] && . /usr/lib/qmanager/safe_tmp.sh

: "${SMS_ARCHIVE_FILE:=/usrdata/qmanager/sms_archive.json}"
: "${SMS_ARCHIVE_LOCK:=/var/run/qmanager/sms_archive.lock}"
: "${SMS_ARCHIVE_QSMS:=/usr/bin/qsms}"
SMS_ARCHIVE_HOLD_SEC=600
SMS_ARCHIVE_PARTIAL_SEC=3600
SMS_ARCHIVE_LOCK_WAIT=5
SMS_ARCHIVE_KEEP_DEFAULT=200

# sms_archive_keep — how many messages the archive keeps (20..2000).
sms_archive_keep() {
    _sak=$(uci -q get quecmanager.sms.archive_keep 2>/dev/null)
    case "$_sak" in
        ''|*[!0-9]*) _sak=$SMS_ARCHIVE_KEEP_DEFAULT ;;
    esac
    [ "$_sak" -lt 20 ] && _sak=20
    [ "$_sak" -gt 2000 ] && _sak=2000
    printf '%s' "$_sak"
}

# sms_archive_utc_offset — device UTC offset in seconds (modem timestamps are
# device-local wall clock without a zone).
sms_archive_utc_offset() {
    _sao=$(date +%z 2>/dev/null | awk '{
        s = substr($0, 1, 1); h = substr($0, 2, 2) + 0; m = substr($0, 4, 2) + 0
        o = h * 3600 + m * 60; if (s == "-") o = -o; print o }')
    case "$_sao" in
        ''|-|*[!0-9-]*) _sao=0 ;;
    esac
    printf '%s' "$_sao"
}

# sms_archive_read — print the archive as a JSON array ([] when missing/corrupt).
sms_archive_read() {
    _sar_out=""
    if [ -s "$SMS_ARCHIVE_FILE" ]; then
        _sar_out=$(jq -c 'if type == "array" then [.[] | select(type == "object" and (.id | type) == "number")] else empty end' "$SMS_ARCHIVE_FILE" 2>/dev/null)
    fi
    [ -n "$_sar_out" ] || _sar_out="[]"
    printf '%s\n' "$_sar_out"
}

# Write stdin to SMS_ARCHIVE_FILE durably (it is the only copy once the modem
# copy is deleted, so a power cut must not leave it 0 bytes).
_sms_archive_store() {
    _sas_dir=$(dirname "$SMS_ARCHIVE_FILE")
    [ -d "$_sas_dir" ] || mkdir -p "$_sas_dir" 2>/dev/null
    if command -v qm_durable_write >/dev/null 2>&1; then
        qm_durable_write "$SMS_ARCHIVE_FILE" 0644
        return $?
    fi
    _sas_tmp="${SMS_ARCHIVE_FILE}.tmp.$$"
    if cat > "$_sas_tmp" && sync && mv -f "$_sas_tmp" "$SMS_ARCHIVE_FILE" && sync; then
        return 0
    fi
    rm -f "$_sas_tmp" 2>/dev/null
    return 1
}

# _sms_archive_lock — open FD 7 on the lock and take it (poll -n, BusyBox flock
# has no -w). Call inside a subshell so the lock releases however it exits.
_sms_archive_lock() {
    _sal_dir=$(dirname "$SMS_ARCHIVE_LOCK")
    if [ "$_sal_dir" = "/var/run/qmanager" ] && command -v qm_run_dir >/dev/null 2>&1; then
        qm_run_dir >/dev/null || return 1
    else
        [ -d "$_sal_dir" ] || mkdir -p "$_sal_dir" 2>/dev/null
    fi
    exec 7>"$SMS_ARCHIVE_LOCK" || return 1
    _sal_i=0
    _sal_n=$((SMS_ARCHIVE_LOCK_WAIT * 10))
    until flock -x -n 7 2>/dev/null; do
        _sal_i=$((_sal_i + 1))
        [ "$_sal_i" -ge "$_sal_n" ] && return 1
        sleep 0.1
    done
    return 0
}

# _sms_archive_locked <jq filter> [jq args...] — apply a filter to the archive
# under the lock and store the result. rc 1 on lock timeout or write error.
_sms_archive_locked() {
    (
        _sms_archive_lock || exit 1
        _sal_filter="$1"
        shift
        _sal_new=$(sms_archive_read | jq -c "$@" "$_sal_filter" 2>/dev/null)
        [ -n "$_sal_new" ] || exit 1
        printf '%s\n' "$_sal_new" | _sms_archive_store
    )
}

# sms_archive_delete_ids <comma-separated ids> — ids already gone count as deleted.
sms_archive_delete_ids() {
    case "$1" in ''|*[!0-9,]*) return 1 ;; esac
    _sms_archive_locked '[.[] | select((.id | tostring) as $i | ($ids | index($i)) == null)]' \
        --argjson ids "$(printf '%s' "$1" | jq -Rc 'split(",") | map(select(. != ""))')"
}

# sms_archive_delete_sender <sender> — drop every message from sender.
sms_archive_delete_sender() {
    [ -e "$SMS_ARCHIVE_FILE" ] || return 0
    _sms_archive_locked '[.[] | select(.sender != $s)]' --arg s "$1"
}

# sms_archive_clear — empty the archive (no-op when it does not exist yet).
sms_archive_clear() {
    [ -e "$SMS_ARCHIVE_FILE" ] || return 0
    _sms_archive_locked '[]'
}

# The sync model: input is [<qsms msg array>, <archive>]. Joins multi-part
# messages the same way cellular/sms.sh does (sender + reference + storage +
# total, a repeated part number starts a new message), decides which are
# settled, adds the new ones to the archive and trims it to $keep.
# Output: {archive, changed, moved, delete: {"ME": "i,j", "SM": "k"}}.
SMS_ARCHIVE_JQ_SYNC='
def tsort: .[6:8] + .[0:2] + .[3:5] + .[8:];
def epoch: (try (("20" + .[6:8] + "-" + .[0:2] + "-" + .[3:5] + "T" + .[9:17] + "Z")
             | fromdateiso8601) catch null) as $e | if $e == null then 0 else $e - $off end;
def key: (.sender // "") + "|" + (.timestamp // "") + "|" + (.content // "");

(.[0]) as $raw | (.[1]) as $arch |
(
  [$raw[] | select(has("reference") | not) |
     {indexes: [.index], sender, content, timestamp, storage, complete: true, parts: 1}]
  +
  ([$raw[] | select(has("reference"))] |
     group_by(.sender + "|" + (.reference | tostring) + "|" + .storage + "|" + ((.total // 0) | tostring)) |
     [.[]
      | sort_by((.timestamp | tsort), .index)
      | reduce .[] as $p ([];
          if length > 0 and ((.[-1] | any(.[]; .part == $p.part)) | not)
          then .[:-1] + [.[-1] + [$p]]
          else . + [[$p]] end)
      | .[] | sort_by(.part) | {
         indexes: [.[].index],
         sender: .[0].sender,
         content: ([.[].content] | join("")),
         timestamp: .[0].timestamp,
         storage: .[0].storage,
         complete: (length >= (.[0].total // 0)),
         parts: length
     }])
) as $groups |
[$groups[] | (.timestamp | epoch) as $t | . + {time: $t}
   | select(($now - .time) >= $hold and (.complete or ($now - .time) >= $partial))
] as $settled |
([$arch[] | key] | map({(.): true}) | add // {}) as $have |
(([$arch[].id | numbers] | max) // 0) as $last |
([$settled[] | select($have[key] | not)]
  | reduce .[] as $m ({seen: {}, out: []};
      if .seen[$m | key] then . else .seen[$m | key] = true | .out += [$m] end)
  | .out) as $new |
([range(0; $new | length) as $i
   | $new[$i] | {id: ($last + 1 + $i), sender, content, timestamp, time, parts}]) as $added |
(($arch + $added) | sort_by(.time, .id) | .[-($keep):]) as $kept |
{
  archive: $kept,
  changed: (($added | length) > 0 or ($kept | length) != ($arch | length)),
  moved: ($settled | length),
  delete: ($settled | group_by(.storage)
           | map({key: .[0].storage, value: ([.[].indexes[] | tostring] | join(","))})
           | from_entries)
}
'

# sms_archive_sync — move settled messages from the modem into the archive.
# Prints one status line. rc 0 ok (also "nothing to move"), 1 failure,
# 2 modem busy, 3 another sync holds the lock.
sms_archive_sync() {
    (
        # Non-blocking: a second caller just skips; the holder does the work.
        SMS_ARCHIVE_LOCK_WAIT=0
        _sms_archive_lock || { echo "sync: already running"; exit 3; }

        _sy_list=$("$SMS_ARCHIVE_QSMS" list all 2>/dev/null)
        _sy_rc=$?
        if [ "$_sy_rc" -ne 0 ]; then
            _sy_code=$(printf '%s' "$_sy_list" | jq -r '.error // empty' 2>/dev/null)
            case "$_sy_code" in
                modem_busy|scan_in_progress) echo "sync: modem busy"; exit 2 ;;
            esac
            echo "sync: list failed (${_sy_code:-rc=$_sy_rc})"
            exit 1
        fi
        _sy_raw=$(printf '%s' "$_sy_list" | jq -c 'if (.msg | type) == "array" then [.msg[] | select(.error == null)] else [] end' 2>/dev/null)
        [ -n "$_sy_raw" ] || _sy_raw="[]"

        _sy_out=$( { printf '%s\n' "$_sy_raw"; sms_archive_read; } | jq -c -s \
            --argjson now "$(date +%s)" --argjson off "$(sms_archive_utc_offset)" \
            --argjson hold "$SMS_ARCHIVE_HOLD_SEC" --argjson partial "$SMS_ARCHIVE_PARTIAL_SEC" \
            --argjson keep "$(sms_archive_keep)" "$SMS_ARCHIVE_JQ_SYNC" 2>/dev/null)
        if [ -z "$_sy_out" ]; then
            echo "sync: model failed"
            exit 1
        fi

        _sy_moved=$(printf '%s' "$_sy_out" | jq -r '.moved')
        if [ "$(printf '%s' "$_sy_out" | jq -r '.changed')" = "true" ]; then
            _sy_arch=$(printf '%s' "$_sy_out" | jq -c '.archive')
            [ -n "$_sy_arch" ] || { echo "sync: model failed"; exit 1; }
            # The archive must be on flash before any modem copy is deleted.
            if ! printf '%s\n' "$_sy_arch" | _sms_archive_store; then
                echo "sync: archive write failed"
                exit 1
            fi
        fi

        _sy_fail=0
        for _sy_st in ME SM; do
            _sy_idx=$(printf '%s' "$_sy_out" | jq -r --arg s "$_sy_st" '.delete[$s] // empty')
            case "$_sy_idx" in
                '') continue ;;
                *[!0-9,]*) _sy_fail=1; continue ;;
            esac
            "$SMS_ARCHIVE_QSMS" delete "$_sy_st" "$_sy_idx" >/dev/null 2>&1 || _sy_fail=1
        done

        _sy_count=$(sms_archive_read | jq 'length')
        if [ "$_sy_fail" -ne 0 ]; then
            echo "sync: moved $_sy_moved, modem delete incomplete (archive $_sy_count)"
            exit 1
        fi
        echo "sync: moved $_sy_moved (archive $_sy_count)"
        exit 0
    )
}
