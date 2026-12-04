// IPv4 helpers for the DHCP pool readout. Pure, so they are unit-testable.

function toInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^[0-9]{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    n = n * 256 + octet;
  }
  return n;
}

function toDotted(n: number): string {
  return [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join(".");
}

/**
 * The first and last address of a DHCP pool given as dnsmasq/odhcpd do: an
 * offset from the network address and a count. Null when the LAN address is
 * unreadable or the pool leaves the subnet.
 */
export function poolRange(
  lanIp: string,
  prefix: number,
  start: number,
  limit: number,
): { first: string; last: string } | null {
  const ip = toInt(lanIp);
  if (ip === null || !(prefix >= 1 && prefix <= 30)) return null;
  const size = 2 ** (32 - prefix);
  const network = ip - (ip % size);
  const lastOffset = start + limit - 1;
  if (start < 1 || limit < 1 || lastOffset > size - 2) return null;
  return { first: toDotted(network + start), last: toDotted(network + lastOffset) };
}

/** Sort key for an IPv4 address; addressless devices sort last. */
export function ipSortKey(ip: string): number {
  return toInt(ip) ?? Number.MAX_SAFE_INTEGER;
}

/** True when `ip` is a usable host address in the LAN subnet (not the network
 *  or broadcast address). Mirrors network/dhcp.sh's reservation check. */
export function inSubnet(lanIp: string, prefix: number, ip: string): boolean {
  const lan = toInt(lanIp);
  const addr = toInt(ip);
  if (lan === null || addr === null || !(prefix >= 1 && prefix <= 30)) return false;
  const size = 2 ** (32 - prefix);
  if (lan - (lan % size) !== addr - (addr % size)) return false;
  const offset = addr % size;
  return offset >= 1 && offset <= size - 2;
}
