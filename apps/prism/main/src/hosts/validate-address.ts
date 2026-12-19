import { isIPv4, isIPv6 } from 'node:net';

const MAX_HOSTNAME_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;
const MIN_PORT = 1;
const MAX_PORT = 65_535;
const DNS_LABEL_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/u;
const FORBIDDEN_ADDRESS_CHARS = /[\s/?#@\\]/u;

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.codePointAt(index) ?? 0;
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseExplicitPort(rawPort: string): number | null {
  if (!/^[1-9]\d{0,4}$/u.test(rawPort)) {
    return null;
  }
  const port = Number(rawPort);
  return port >= MIN_PORT && port <= MAX_PORT ? port : null;
}

function isValidDnsHostname(host: string): boolean {
  if (host.length === 0 || host.length > MAX_HOSTNAME_LENGTH) {
    return false;
  }
  const labels = host.split('.');
  const lastLabel = labels.at(-1);
  // Reject all-numeric last labels (such as `999.999.999.999` or `1.2.3`) that look like bad IPv4.
  if (!lastLabel || /^\d+$/u.test(lastLabel)) {
    return false;
  }
  return labels.every(
    (label) =>
      label.length > 0 && label.length <= MAX_LABEL_LENGTH && DNS_LABEL_PATTERN.test(label),
  );
}

function parseBracketedIpv6(trimmed: string, allowPort: boolean): string | null {
  const closeIndex = trimmed.indexOf(']');
  if (closeIndex === -1) {
    return null;
  }
  const ipv6 = trimmed.slice(1, closeIndex);
  if (!isIPv6(ipv6)) {
    return null;
  }
  const remainder = trimmed.slice(closeIndex + 1);
  if (remainder.length === 0) {
    return ipv6.toLowerCase();
  }
  if (!allowPort || !remainder.startsWith(':')) {
    return null;
  }
  const port = parseExplicitPort(remainder.slice(1));
  return port === null ? null : `[${ipv6.toLowerCase()}]:${port}`;
}

/**
 * Validates and normalizes a user-entered Prism Host address (IPv4, IPv6, bracketed IPv6, or DNS
 * hostname such as a router dynamic DNS name, with optional `:port` when `allowPort` is true).
 * Returns `null` for schemes, paths, whitespace, control characters, or malformed IPs/hostnames.
 */
export function normalizeNetworkAddress(
  rawAddress: string,
  options: { allowPort: boolean },
): string | null {
  const trimmed = rawAddress.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 265 ||
    FORBIDDEN_ADDRESS_CHARS.test(trimmed) ||
    hasControlCharacters(trimmed)
  ) {
    return null;
  }

  if (trimmed.startsWith('[')) {
    return parseBracketedIpv6(trimmed, options.allowPort);
  }

  if (isIPv6(trimmed)) {
    return trimmed.toLowerCase();
  }

  const colonIndex = trimmed.indexOf(':');
  let hostPart = trimmed;
  let explicitPort: number | null = null;
  if (colonIndex !== -1) {
    if (!options.allowPort || trimmed.includes(':', colonIndex + 1)) {
      return null;
    }
    hostPart = trimmed.slice(0, colonIndex);
    explicitPort = parseExplicitPort(trimmed.slice(colonIndex + 1));
    if (explicitPort === null) {
      return null;
    }
  }

  if (isIPv4(hostPart)) {
    return explicitPort === null ? hostPart : `${hostPart}:${explicitPort}`;
  }

  const strippedHost = hostPart.endsWith('.') ? hostPart.slice(0, -1) : hostPart;
  if (!isValidDnsHostname(strippedHost)) {
    return null;
  }
  const normalizedHost = strippedHost.toLowerCase();
  return explicitPort === null ? normalizedHost : `${normalizedHost}:${explicitPort}`;
}
