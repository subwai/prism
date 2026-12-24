// Reading a Prism Host's address as someone types it, in Prism or in Prism Host.

/** Default TCP port Prism Host listens on when no port is specified. */
export const DEFAULT_HOST_PORT = 8443;

const MIN_PORT = 1;
const MAX_PORT = 65_535;

/** Result of validating an address and port entered by the user. */
export type ParsedHostAddress =
  | { kind: 'valid'; address: string; port: number }
  | { kind: 'invalid'; error: string };

/**
 * Strips an accidental URL scheme or trailing path from a pasted host address and splits out an
 * inline `:port` when present (preserving unbracketed IPv6 literals).
 */
export function splitInlinePort(raw: string): { host: string; inlinePort: string | null } {
  const withoutScheme = raw.replace(/^https?:\/\//iu, '').replace(/\/.*$/u, '');
  if (withoutScheme.startsWith('[')) {
    const closeBracket = withoutScheme.indexOf(']');
    if (closeBracket === -1) {
      return { host: withoutScheme, inlinePort: null };
    }
    const host = withoutScheme.slice(1, closeBracket);
    const rest = withoutScheme.slice(closeBracket + 1);
    if (rest.startsWith(':')) {
      return { host, inlinePort: rest.slice(1) };
    }
    return { host, inlinePort: null };
  }
  const firstColon = withoutScheme.indexOf(':');
  const lastColon = withoutScheme.lastIndexOf(':');
  // Multiple colons without brackets mean a bare IPv6 address with no inline port.
  if (firstColon !== -1 && firstColon === lastColon) {
    return {
      host: withoutScheme.slice(0, lastColon),
      inlinePort: withoutScheme.slice(lastColon + 1),
    };
  }
  return { host: withoutScheme, inlinePort: null };
}

/** Parses and validates a TCP port string, defaulting when `raw` is blank. */
export function parseHostPort(
  raw: string,
  fallback: number = DEFAULT_HOST_PORT,
): { kind: 'valid'; port: number } | { kind: 'invalid'; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { kind: 'valid', port: fallback };
  }
  if (!/^\d+$/u.test(trimmed)) {
    return { error: `Port must be a number between ${MIN_PORT} and ${MAX_PORT}.`, kind: 'invalid' };
  }
  const port = Number(trimmed);
  if (!Number.isSafeInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    return { error: `Port must be between ${MIN_PORT} and ${MAX_PORT}.`, kind: 'invalid' };
  }
  return { kind: 'valid', port };
}

/**
 * Validates a user-entered Prism Host address (hostname, IPv4, IPv6, or `host:port`) and port
 * field. An inline `:port` on the address wins when the separate port field is left blank or at
 * the default.
 */
export function parseHostAddressInput(rawAddress: string, rawPort = ''): ParsedHostAddress {
  const trimmed = rawAddress.trim();
  if (!trimmed) {
    return { error: 'Enter a hostname or IP address for Prism Host.', kind: 'invalid' };
  }
  if (/\s/u.test(trimmed)) {
    return { error: 'Host addresses cannot contain spaces.', kind: 'invalid' };
  }
  const { host, inlinePort } = splitInlinePort(trimmed);
  const cleanHost = host.trim();
  if (!cleanHost) {
    return { error: 'Enter a hostname or IP address for Prism Host.', kind: 'invalid' };
  }
  if (cleanHost.startsWith('[') || cleanHost.includes(']')) {
    return { error: 'Check the brackets around the IPv6 address.', kind: 'invalid' };
  }
  const portText = rawPort.trim();
  const effectivePortText =
    inlinePort !== null && (portText === '' || portText === String(DEFAULT_HOST_PORT))
      ? inlinePort
      : portText;
  const parsedPort = parseHostPort(effectivePortText);
  if (parsedPort.kind === 'invalid') {
    return parsedPort;
  }
  return { address: cleanHost, kind: 'valid', port: parsedPort.port };
}

/** Formats a hostname or IPv4/IPv6 address with its port for display. */
export function formatAddressWithPort(address: string, port: number): string {
  const host = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
  return `${host}:${port}`;
}

/** Reads an address typed as `host` or `host:port` into where to connect: `https://host:port`. */
export function parseHostOrigin(
  rawAddress: string,
): { kind: 'valid'; origin: string } | { kind: 'invalid'; error: string } {
  const parsed = parseHostAddressInput(rawAddress);
  return parsed.kind === 'valid'
    ? { kind: 'valid', origin: `https://${formatAddressWithPort(parsed.address, parsed.port)}` }
    : parsed;
}

/** Parses a strict dotted-quad IPv4 address into its four numbers, or `null` if it isn't one. */
export function parseIpv4Octets(address: string): [number, number, number, number] | null {
  const parts = address.trim().split('.');
  if (parts.length !== 4 || !parts.every((part) => /^(?:0|[1-9]\d{0,2})$/u.test(part))) {
    return null;
  }
  const octets = parts.map(Number);
  if (octets.some((octet) => octet > 255)) {
    return null;
  }
  const [first = 0, second = 0, third = 0, fourth = 0] = octets;
  return [first, second, third, fourth];
}
