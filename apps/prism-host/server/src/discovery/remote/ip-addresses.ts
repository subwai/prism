/* oxlint-disable no-bitwise -- IPv4 subnet masks and IPv6 prefix checks use bit masks. */
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';

/** Reachability category of an IPv4 address reported by a router or interface. */
export type Ipv4AddressKind = 'public' | 'cgnat' | 'private' | 'invalid';

/** Parses a strict dotted-quad IPv4 string into its four octets, or `null` if invalid. */
export function parseIpv4Octets(address: string): [number, number, number, number] | null {
  const parts = address.trim().split('.');
  if (parts.length !== 4 || !parts.every((part) => /^(?:0|[1-9]\d{0,2})$/u.test(part))) {
    return null;
  }
  const nums = parts.map(Number);
  if (nums.some((octet) => octet > 255)) {
    return null;
  }
  const [o0 = 0, o1 = 0, o2 = 0, o3 = 0] = nums;
  return [o0, o1, o2, o3];
}

/** Formats four IPv4 octets as a dotted-quad string. */
export function formatIpv4Octets(octets: readonly [number, number, number, number]): string {
  return `${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]}`;
}

function isPrivateOrSpecialIpv4(octets: readonly [number, number, number, number]): boolean {
  const [o0, o1, o2] = octets;
  return (
    o0 === 0 ||
    o0 === 10 ||
    o0 === 127 ||
    o0 >= 224 ||
    (o0 === 169 && o1 === 254) ||
    (o0 === 172 && o1 >= 16 && o1 <= 31) ||
    (o0 === 192 && (o1 === 168 || (o1 === 0 && o2 === 0))) ||
    (o0 === 198 && (o1 === 18 || o1 === 19))
  );
}

/**
 * Classifies an IPv4 address so Prism Host never advertises a private LAN or ISP carrier-grade
 * NAT (CGNAT) address as a public internet address.
 */
export function classifyIpv4Address(address: string): Ipv4AddressKind {
  const octets = parseIpv4Octets(address);
  if (!octets) {
    return 'invalid';
  }
  const [o0, o1] = octets;
  // RFC 6598 Shared Address Space (100.64.0.0/10): used by ISPs for carrier-grade NAT.
  if (o0 === 100 && o1 >= 64 && o1 <= 127) {
    return 'cgnat';
  }
  return isPrivateOrSpecialIpv4(octets) ? 'private' : 'public';
}

function parseIpv6GroupList(tokens: readonly string[]): number[] | null {
  const values: number[] = [];
  for (const token of tokens) {
    if (!/^[0-9a-fA-F]{1,4}$/u.test(token)) {
      return null;
    }
    values.push(Number.parseInt(token, 16));
  }
  return values;
}

/**
 * Parses a bare IPv6 literal (including `::` compression and embedded IPv4 tails like
 * `::ffff:192.0.2.1`) into 16 bytes, or returns `null` if invalid.
 */
export function parseIpv6Bytes(rawAddress: string): Uint8Array | null {
  const trimmed = rawAddress.trim();
  if (trimmed.length === 0 || trimmed.includes('%')) {
    return null;
  }
  const halves = trimmed.split('::');
  if (halves.length > 2) {
    return null;
  }

  const leftRaw = halves[0] ? halves[0].split(':') : [];
  const rightRaw = halves[1] ? halves[1].split(':') : [];
  let embeddedGroups: number[] = [];
  const tailList = halves.length === 2 ? rightRaw : leftRaw;
  const lastToken = tailList.at(-1);
  if (lastToken?.includes('.')) {
    const octets = parseIpv4Octets(lastToken);
    if (!octets) {
      return null;
    }
    tailList.pop();
    embeddedGroups = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
  }

  const leftValues = parseIpv6GroupList(leftRaw);
  const rightValues = parseIpv6GroupList(rightRaw);
  if (!leftValues || !rightValues) {
    return null;
  }
  if (halves.length === 2) {
    rightValues.push(...embeddedGroups);
  } else {
    leftValues.push(...embeddedGroups);
  }

  const missingGroups = 8 - (leftValues.length + rightValues.length);
  if (halves.length === 1 ? missingGroups !== 0 : missingGroups < 1) {
    return null;
  }
  const groups = [...leftValues, ...Array.from({ length: missingGroups }, () => 0), ...rightValues];
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  for (const [index, value] of groups.entries()) {
    view.setUint16(index * 2, value);
  }
  return bytes;
}

function joinHexGroups(slice: number[]): string {
  return slice.map((group) => group.toString(16)).join(':');
}

/** Formats 16 IPv6 bytes into canonical RFC 5952 compressed lowercase hex text. */
export function formatIpv6Bytes(bytes: Uint8Array): string {
  if (bytes.byteLength !== 16) {
    throw new Error(`Expected 16 IPv6 bytes, received ${bytes.byteLength}.`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const groups = Array.from({ length: 8 }, (_unused, index) => view.getUint16(index * 2));

  // RFC 5952 §4.2: compress the longest run of two or more consecutive zero groups.
  let bestStart = -1;
  let bestLength = 0;
  let runStart = -1;
  for (let index = 0; index <= 8; index += 1) {
    if (index < 8 && groups[index] === 0) {
      runStart = runStart === -1 ? index : runStart;
    } else if (runStart !== -1) {
      const runLength = index - runStart;
      if (runLength >= 2 && runLength > bestLength) {
        bestStart = runStart;
        bestLength = runLength;
      }
      runStart = -1;
    }
  }

  return bestStart === -1
    ? joinHexGroups(groups)
    : `${joinHexGroups(groups.slice(0, bestStart))}::${joinHexGroups(groups.slice(bestStart + bestLength))}`;
}

/** Encodes an IPv4 address as a 16-byte IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) for PCP. */
export function ipv4ToMappedIpv6Bytes(ipv4: string): Uint8Array | null {
  const octets = parseIpv4Octets(ipv4);
  if (!octets) {
    return null;
  }
  const [o0, o1, o2, o3] = octets;
  return Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, o0, o1, o2, o3]);
}

/** Decodes a 16-byte PCP address field into an IPv4 string (if IPv4-mapped) or canonical IPv6. */
export function extractAddressFromPcpBytes(bytes: Uint8Array): string | null {
  if (bytes.byteLength !== 16 || bytes.every((byte) => byte === 0)) {
    return null;
  }
  const isIpv4Mapped =
    bytes[10] === 0xff && bytes[11] === 0xff && bytes.subarray(0, 10).every((byte) => byte === 0);
  if (isIpv4Mapped) {
    return formatIpv4Octets([bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0]);
  }
  return formatIpv6Bytes(bytes);
}

/**
 * Returns true when `address` is a globally routable unicast IPv6 address (`2000::/3`),
 * excluding loopback (`::1`), link-local (`fe80::/10`), unique-local (`fc00::/7`),
 * multicast (`ff00::/8`), and IPv4-mapped addresses.
 */
export function isGlobalUnicastIpv6(address: string): boolean {
  const bytes = parseIpv6Bytes(address);
  return bytes !== null && ((bytes[0] ?? 0) & 0xe0) === 0x20;
}

function isLanRouterIpv4(address: string): boolean {
  const octets = parseIpv4Octets(address);
  if (!octets) {
    return false;
  }
  const [o0, o1] = octets;
  return (
    o0 === 10 ||
    (o0 === 100 && o1 >= 64 && o1 <= 127) ||
    (o0 === 172 && o1 >= 16 && o1 <= 31) ||
    (o0 === 192 && o1 === 168)
  );
}

function isLanRouterIpv6(address: string): boolean {
  const zoneIndex = address.indexOf('%');
  const bare = zoneIndex === -1 ? address : address.slice(0, zoneIndex);
  const bytes = parseIpv6Bytes(bare);
  if (!bytes) {
    return false;
  }
  const [first = 0, second = 0] = bytes;
  // Allow only link-local (`fe80::/10`) and unique-local (`fc00::/7`); reject loopback (`::1`).
  return (first === 0xfe && (second & 0xc0) === 0x80) || (first & 0xfe) === 0xfc;
}

/** Collects deduplicated globally routable IPv6 addresses from non-internal network interfaces. */
export function collectGlobalIpv6Addresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== 'IPv6' || !isGlobalUnicastIpv6(entry.address)) {
        continue;
      }
      const bytes = parseIpv6Bytes(entry.address);
      if (!bytes) {
        continue;
      }
      const canonical = formatIpv6Bytes(bytes);
      if (!seen.has(canonical)) {
        seen.add(canonical);
        result.push(canonical);
      }
    }
  }
  return result;
}

function ipv4ToUint32(octets: readonly [number, number, number, number]): number {
  return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
}

function isOnSameSubnet(
  ipOctets: readonly [number, number, number, number],
  netmask: string,
  gatewayNum: number,
): boolean {
  const maskOctets = parseIpv4Octets(netmask);
  if (!maskOctets) {
    return false;
  }
  const maskNum = ipv4ToUint32(maskOctets);
  return (ipv4ToUint32(ipOctets) & maskNum) >>> 0 === (gatewayNum & maskNum) >>> 0;
}

/** Selects the host's LAN IPv4 address, preferring an interface on `gatewayIp`'s subnet. */
export function selectLocalIpv4Address(
  gatewayIp: string | null,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string | null {
  const gatewayOctets = gatewayIp ? parseIpv4Octets(gatewayIp) : null;
  const gatewayNum = gatewayOctets ? ipv4ToUint32(gatewayOctets) : null;
  let fallback: string | null = null;

  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== 'IPv4') {
        continue;
      }
      const ipOctets = parseIpv4Octets(entry.address);
      if (!ipOctets) {
        continue;
      }
      fallback ??= entry.address;
      if (gatewayNum !== null && isOnSameSubnet(ipOctets, entry.netmask, gatewayNum)) {
        return entry.address;
      }
    }
  }
  return fallback;
}

/**
 * Restricts SSDP-discovered router URLs to LAN/router HTTP(S) addresses (RFC 1918, RFC 6598,
 * IPv6 link-local, or IPv6 ULA), rejecting loopback, cloud metadata `169.254.0.0/16`, multicast,
 * unspecified, and public internet hosts to prevent SSRF.
 */
export function isLocalRouterUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const hostname = parsed.hostname.replaceAll(/^\[|\]$/gu, '');
  return isLanRouterIpv4(hostname) || isLanRouterIpv6(hostname);
}
