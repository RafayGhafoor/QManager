// LAN DHCP server + client list (with internet block) contracts.
// Backends: network/dhcp.sh, network/lan_clients.sh.

/** GET/POST network/dhcp.sh — the LAN's IPv4 DHCP server. */
export interface DhcpSettings {
  enabled: boolean;
  /** First pool offset inside the LAN subnet (e.g. 10 -> .10 on a /24). */
  start: number;
  /** Number of addresses in the pool. */
  limit: number;
  /** dnsmasq lease time, e.g. "2h", "30m", "1d". */
  leasetime: string;
}

export interface DhcpStatus extends DhcpSettings {
  success: true;
  lan_ip: string;
  prefix: number;
  /** Pool bounds as addresses; "" when the LAN address is unreadable. */
  range_first: string;
  range_last: string;
  /** Highest usable offset in the subnet (254 on a /24). */
  max_end: number;
  /** True while DNS failover holds unsaved DHCP changes: saving is refused. */
  busy: boolean;
  /** Fixed addresses handed to one device each. */
  reservations: DhcpReservation[];
}

/** A DHCP reservation: this MAC always gets this address. */
export interface DhcpReservation {
  mac: string;
  ip: string;
  /** "" when the reservation sets no name. */
  name: string;
}

/** One device on the LAN, merged from leases, ARP, static hosts and the block list. */
export interface LanClient {
  mac: string;
  /** "" when the device has neither a lease nor an ARP entry (blocked, offline). */
  ip: string;
  /** "" when the device sent no name. */
  hostname: string;
  /** A complete ARP entry on the LAN bridge right now. */
  online: boolean;
  /** Lease expiry, epoch seconds; null for static-IP or lease-less devices. */
  lease_expires: number | null;
  /** On the internet block list. */
  blocked: boolean;
  /** The device this page is being viewed from. */
  self: boolean;
  /** The address reserved for this device, or null. It may differ from `ip`
   *  until the device renews its lease or reconnects. */
  reserved_ip: string | null;
  /** Manufacturer from the MAC's vendor prefix; null until looked up, or unknown. */
  vendor: string | null;
  /** A randomised ("private") MAC: it carries no manufacturer. */
  private_mac: boolean;
}

export interface LanClientsStatus {
  success: true;
  /** Router clock, epoch seconds (for lease countdowns). */
  now: number;
  /** The firewall enforces the current block list. */
  block_active: boolean;
  devices: LanClient[];
}
