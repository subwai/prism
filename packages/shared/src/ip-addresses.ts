/* oxlint-disable no-bitwise -- An IPv4 address inside an IPv6 one is packed into two 16-bit groups. */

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
