# net-health-verify-snippet.sh - lines to paste into the runbook's
# scripts/verify.sh (suncomm-x75/scripts/verify.sh), after the smartdns section.
# Uses verify.sh's own ok/warn/info/hdr helpers. Read-only: no uci writes, no
# service calls, no probes - it reads the watchdog's own state and event log.
# Process check by /proc name scan (no `ps | grep`: see the self-match trap).

hdr "net-health watchdog (auto-heal: smartdns/dnsmasq, tpws redirect, Force-TCP)"
NH_JSON=/var/run/qmanager/net_health.json
NH_EVENTS=/usrdata/qmanager/net_health/events.jsonl
if [ ! -x /etc/init.d/net-health ]; then
    info "net-health not installed (no /etc/init.d/net-health)"
else
    ok "init script present"
    if ls /etc/rc.d/ 2>/dev/null | grep -q 'net-health'; then
        ok "enabled at boot ($(ls /etc/rc.d/ | grep 'net-health' | tr '\n' ' '))"
    else
        warn "net-health installed but NOT enabled at boot"
    fi
    NH_PIDS=""
    for p in /proc/[0-9]*; do
        tr '\0' ' ' < "$p/cmdline" 2>/dev/null | grep -q '[/]usr/bin/net_health' \
            && NH_PIDS="$NH_PIDS ${p#/proc/}"
    done
    NH_UCI=$(uci -q get quecmanager.net_health.enabled)
    if [ -n "$NH_PIDS" ]; then ok "net_health running (pid$NH_PIDS)"
    else warn "net_health is not running"; fi
    if [ "$NH_UCI" = "0" ]; then info "quecmanager.net_health.enabled=0 - idle by operator choice"; fi
    if [ -r "$NH_JSON" ]; then
        NH_LINE=$(cat "$NH_JSON")
        NH_MONO=$(printf '%s' "$NH_LINE" | sed -n 's/.*"mono":\([0-9]*\).*/\1/p')
        NH_UP=$(cut -d. -f1 /proc/uptime)
        NH_AGE=$(( NH_UP - ${NH_MONO:-0} ))
        if [ "$NH_AGE" -lt 180 ]; then ok "state file fresh (${NH_AGE} s old)"
        else warn "state file stale (${NH_AGE} s old) - the loop is not ticking"; fi
        NH_F() { printf '%s' "$NH_LINE" | sed -n "s/.*\"$1\":\"\{0,1\}\([^,\"}]*\).*/\1/p"; }
        if [ "$(NH_F failover)" = "1" ]; then
            info "DNS FAILOVER ACTIVE: dnsmasq is bypassing smartdns (uncommitted uci delta; a reboot or 10 healthy probes undo it)"
        else
            ok "no DNS failover active (phase $(NH_F phase))"
        fi
        [ "$(NH_F dry_run)" = "1" ] && info "dry_run=1: logging only, no heal actions"
        info "last tick: wan=$(NH_F wan) smartdns=$(NH_F smartdns) lan=$(NH_F lan) dnsmasq=$(NH_F dnsmasq) tpws=$(NH_F tpws) force_tcp=$(NH_F force_tcp) config=$(NH_F config) heals_last_hour=$(NH_F heals_last_hour) neg_episodes=$(NH_F neg_episodes)"
        [ "$(NH_F budget_exhausted)" = "1" ] && warn "heal budget exhausted - something keeps breaking; read $NH_EVENTS"
        [ "$(NH_F tpws)" = "blackhole" ] && warn "tpws redirect present with no listener (guard acts on the 2nd tick)"
    else
        warn "no state file at $NH_JSON"
    fi
    if [ -r "$NH_EVENTS" ]; then
        NH_NOW=$(date +%s)
        NH_DAY=$(awk -v cut=$((NH_NOW - 86400)) -F'"ts":' '{ split($2, a, ","); if (a[1] + 0 >= cut) n++ } END { print n + 0 }' "$NH_EVENTS")
        NH_ACT=$(awk -v cut=$((NH_NOW - 86400)) -F'"ts":' '
            { split($2, a, ",") }
            a[1] + 0 >= cut && /"event":"(smartdns_restart|failover|failback|dnsmasq_restart|tpws_rules_removed|dpi_restart|force_tcp_resynced|config_restored|rewired|boot_rewire)"/ { n++ }
            END { print n + 0 }' "$NH_EVENTS")
        info "events in last 24 h: $NH_DAY (heal actions: $NH_ACT), log $(wc -l < "$NH_EVENTS") lines"
    else
        info "no event log yet ($NH_EVENTS)"
    fi
fi
