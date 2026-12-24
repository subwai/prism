import type { SavedHost } from '@prism/shared';
import { isIPv6 } from 'node:net';

// Where to connect to a paired host, as `https://` origins. Main and the host worker each keep a
// connection of their own, and both try a host's addresses in the order given here.

const MAX_PORT = 65_535;

/** Where a host on this network announces it can be reached now, over mDNS. */
export interface LiveHostEndpoint {
  address: string;
  port: number;
}

/** Reads the port after an address, or returns `null` if it isn't one, such as `0` or `080`. */
export function parseExplicitPort(text: string): number | null {
  if (!/^[1-9]\d{0,4}$/u.test(text)) {
    return null;
  }
  const port = Number(text);
  return port <= MAX_PORT ? port : null;
}

/** Splits `address:port`, or `[IPv6]:port`, returning a `null` port where the address has none. */
function splitPort(address: string): { host: string; port: number | null } {
  // A bracketed IPv6 address ends at its bracket; any other address with a port has one colon.
  const bracket = address.startsWith('[') ? address.indexOf(']') : -1;
  const colon = bracket === -1 ? address.indexOf(':') : bracket + 1;
  if (bracket === -1 && (colon === -1 || address.includes(':', colon + 1))) {
    return { host: address, port: null };
  }
  const port = address[colon] === ':' ? parseExplicitPort(address.slice(colon + 1)) : null;
  return { host: port === null && bracket === -1 ? address : address.slice(0, colon), port };
}

/**
 * The `https://` origin of an IPv4 address, an IPv6 address with or without brackets, or a
 * hostname. A port written after the address wins over `defaultPort`.
 */
export function formatHostOrigin(address: string, defaultPort: number): string {
  const { host, port } = splitPort(address.trim());
  // An IPv6 address needs brackets in a URL, which tell its colons from the port's.
  const needsBrackets = !host.startsWith('[') && (isIPv6(host) || host.includes(':'));
  return `https://${needsBrackets ? `[${host}]` : host}:${port ?? defaultPort}`;
}

/**
 * The origins to try for a host, in order and without repeats: where it announces itself on this
 * network now, its saved local address, its custom hostname, and its public address.
 */
export function hostOrigins(
  host: Pick<SavedHost, 'addresses' | 'port'>,
  liveEndpoint: LiveHostEndpoint | null = null,
): string[] {
  const { addresses, port } = host;
  const saved = [addresses.local, addresses.custom, addresses.public].map((address) => ({
    address,
    port,
  }));
  // Keyed in lower case, since a hostname is the same in either.
  const origins = new Map<string, string>();
  for (const endpoint of liveEndpoint ? [liveEndpoint, ...saved] : saved) {
    const address = endpoint.address?.trim();
    if (address) {
      const origin = formatHostOrigin(address, endpoint.port);
      const key = origin.toLowerCase();
      origins.set(key, origins.get(key) ?? origin);
    }
  }
  return [...origins.values()];
}
