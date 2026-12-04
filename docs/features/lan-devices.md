# Devices & DHCP (`/local-network/devices`)

One page, two cards:

1. **Connected devices**: every device the router knows about, grouped Online /
   Recently seen, with a per-device **internet block**.
2. **DHCP server**: on/off, address pool (first offset + size), lease time.

Sidebar: Local Network → Settings → Devices & DHCP.

## Files

| Layer | File |
|---|---|
| Block library | `scripts/usr/lib/qmanager/lan_block.sh` |
| Block CLI | `scripts/usr/bin/qmanager_lan_block` (`status`, `list`, `sync`, `block <mac>`, `unblock <mac>`) |
| fw3 include | `scripts/usr/lib/qmanager/lan_block.fwinclude` (runs `qmanager_lan_block sync`) |
| CGI | `network/lan_clients.sh` (GET list; POST `{action: block\|unblock, mac}`) |
| CGI | `network/dhcp.sh` (GET; POST `{enabled, start, limit, leasetime}`) |
| Hooks | `use-lan-clients.ts` (15 s poll via `startVisibleInterval`, `pendingMac`), `use-dhcp-settings.ts` |
| Types | `types/lan-clients.ts` (`LanClient`, `LanClientsStatus`, `DhcpSettings`, `DhcpStatus`) |
| UI | `components/local-network/devices/` (`lan-devices.tsx`, `devices-card.tsx`, `dhcp-card.tsx`, `address.ts` + test, `shapes.ts`) |

Not to be confused with `network/lan_devices.sh` / `use-lan-devices.ts` /
`types/lan-devices.ts`, the read-only device picker of IP Passthrough.

## Invariants

### Blocking is internet-only, by MAC

- State: UCI list `quecmanager.lan_block.mac` (lowercase, colon form, max 64).
  The firewall is derived from it; never edit the chain by hand.
- Chain `QMANAGER_LAN_BLOCK` (filter), two rules per MAC: a `tcp-reset` REJECT for
  TCP and an `icmp-admin-prohibited` REJECT for the rest. Clients fail fast instead
  of hanging on timeouts.
- Two jumps, both at position 1, both `-i <lan device>`:
  - `FORWARD -j QMANAGER_LAN_BLOCK`: everything routed to the WAN.
  - `INPUT -m conntrack --ctstate DNAT -j QMANAGER_LAN_BLOCK`: traffic the Video
    Optimizer's `tpws` REDIRECT turns into local input. Without this jump a blocked
    device still reached HTTP/HTTPS sites through the proxy.
- Both jumps must sit **above** fw3's `RELATED,ESTABLISHED` accept, or a block
  would not cut connections that are already open. `sync` checks the order and
  re-inserts a jump that drifted below it.
- Not blocked, by design: the router itself (DNS, the UI, DHCP) and LAN-to-LAN
  traffic. LAN-to-LAN never reaches iptables on boards without `br_netfilter`
  (no `/proc/sys/net/bridge`), so it could not be blocked here anyway.
- The fw3 include `firewall.qm_lan_block` exists **only while the list is
  non-empty**. Unblocking the last device removes the chain, both jumps and the
  include, which leaves `/etc/config/firewall` with the include sections it had
  before.
- The CGI refuses `block_self` (the requester's MAC, looked up from
  `REMOTE_ADDR` in the LAN ARP table) and `block_router` (any of the router's own
  interface MACs). The UI hides Block on the "This device" row. A requester
  arriving over a VPN has no LAN MAC, so nothing is "self" for it.
- `lan_block_norm_mac` accepts `-` or `:` in any case and rejects all-zero and
  multicast MACs (rc 2). `02:00:00:00:00:00` is a valid locally administered
  address, not all-zero.
- CLI exit codes: 0 ok, 1 the firewall did not reach the state, 2 bad MAC, 3 list
  full. The CGI maps them to `block_apply_failed`, `invalid_mac` and
  `block_list_full`.

### The device list

- Merged by MAC from four sources, as tagged records in one awk pass (no `jq`):
  the lease file (`dhcp.@dnsmasq[0].leasefile`, default `/tmp/dhcp.leases`: IP,
  hostname, expiry), the LAN ARP table (`online` = flags `0x2`, plus static-IP
  devices), static hosts in `dhcp` (names), and the block list (so a blocked
  device that went offline can still be unblocked).
- `online` follows ARP, so it can lag a device that has left by a few minutes.
- `lease_expires` is epoch seconds or `null`. The UI counts down from the
  response's `now` (the router clock), never the browser clock.
- `block_active: false` while the list is non-empty means the firewall does not
  match the list. The card shows a warning line; `sync` or any block/unblock
  repairs it.

### DHCP settings

- Reads and writes `dhcp.lan.{ignore,start,limit,leasetime}`, then
  `/etc/init.d/dnsmasq reload` (about a second of DNS/DHCP restart; nothing else
  restarts). An unchanged POST does not commit or reload.
- **Busy guard:** net-health's DNS failover keeps its servers as an
  **uncommitted** `dhcp` delta (see `net-health.md`). `uci commit dhcp` here
  would make that delta permanent, so a save is refused with `dhcp_busy` while
  `uci changes dhcp` is non-empty. GET reports it as `busy`, and the card's foot
  says so before the user tries.
- The pool must fit offsets `1 .. 2^(32-prefix)-2` of the LAN subnet; lease time
  must be 2 min to 7 days (`dhcp_invalid_pool`, `dhcp_invalid_leasetime`).
  `address.ts` `poolRange` mirrors the backend's range maths for the live readout.
- Turning the server off asks for confirmation: devices keep their address until
  their lease runs out, then lose it unless they are statically addressed.

## Lifecycle

- `install.sh` copies `usr/lib/qmanager` and `usr/bin` wholesale, so no install
  hook is needed. Nothing is seeded: an absent list means nothing is blocked.
- `uninstall.sh` runs `lan_block_remove` and deletes `firewall.qm_lan_block`, in
  lockstep with the Force TCP cleanup beside it.
- The list survives reboots and firewall reloads through the fw3 include. Measured:
  after `/etc/init.d/firewall reload` the block was active again with both jumps
  above the ESTABLISHED accept.
