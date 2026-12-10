/* oxlint-disable no-bitwise -- DNS wire headers, record classes, and label pointers use bit masks. */

/** DNS record type numbers used for mDNS / DNS-SD announcements. */
export const DNS_TYPE = {
  AAAA: 28,
  ANY: 255,
  IPV4: 1,
  PTR: 12,
  SRV: 33,
  TXT: 16,
} as const;

const DNS_CLASS_IN = 1;
// RFC 6762 §10.2: top bit asks receivers to flush stale cached entries for unique records.
const DNS_CLASS_CACHE_FLUSH = 0x80_00;
const DNS_HEADER_QR_BIT = 0x80_00;
const DNS_QCLASS_MASK = 0x7f_ff;
export const MAX_DNS_LABEL_BYTES = 63;
export const MAX_TXT_ENTRY_BYTES = 255;
const MAX_POINTER_HOPS = 16;

export interface DnsQuestion {
  name: string;
  qclass: number;
  qtype: number;
}

/** Truncates UTF-8 text to at most `maxBytes` without splitting a multi-byte character. */
export function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.byteLength <= maxBytes) {
    return text;
  }
  let end = maxBytes;
  // Walk back past UTF-8 continuation bytes (`10xxxxxx`) so we never split a code point.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return bytes.subarray(0, end).toString('utf8');
}

/** Encodes a dot-separated DNS name into length-prefixed wire labels terminated by 0x00. */
export function encodeDnsName(name: string): Buffer {
  const trimmed = name.replace(/\.+$/u, '');
  if (trimmed.length === 0) {
    return Buffer.from([0]);
  }
  const labels = trimmed.split('.');
  const chunks: Buffer[] = [];
  for (const label of labels) {
    const labelBytes = Buffer.from(truncateUtf8(label, MAX_DNS_LABEL_BYTES), 'utf8');
    if (labelBytes.byteLength === 0) {
      continue;
    }
    chunks.push(Buffer.from([labelBytes.byteLength]), labelBytes);
  }
  chunks.push(Buffer.from([0]));
  return Buffer.concat(chunks);
}

/** Decodes a DNS wire name (supporting RFC 1035 compression pointers) starting at `offset`. */
export function decodeDnsName(
  packet: Uint8Array,
  offset: number,
): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let cursor = offset;
  let endOffset: number | null = null;
  let hops = 0;

  while (cursor < packet.byteLength) {
    const lengthByte = packet[cursor];
    if (lengthByte === undefined) {
      return null;
    }
    if (lengthByte === 0) {
      const nextOffset = endOffset ?? cursor + 1;
      return { name: labels.join('.'), nextOffset };
    }
    if ((lengthByte & 0xc0) === 0xc0) {
      const lowByte = packet[cursor + 1];
      if (lowByte === undefined) {
        return null;
      }
      hops += 1;
      if (hops > MAX_POINTER_HOPS) {
        return null;
      }
      if (endOffset === null) {
        endOffset = cursor + 2;
      }
      cursor = ((lengthByte & 0x3f) << 8) | lowByte;
      continue;
    }
    if ((lengthByte & 0xc0) !== 0) {
      return null;
    }
    const labelStart = cursor + 1;
    const labelEnd = labelStart + lengthByte;
    if (labelEnd > packet.byteLength) {
      return null;
    }
    labels.push(Buffer.from(packet.subarray(labelStart, labelEnd)).toString('utf8'));
    cursor = labelEnd;
  }

  return null;
}

/** Parses questions from an incoming mDNS query packet; returns `[]` for responses or malformed packets. */
export function parseMdnsQueryQuestions(packet: Uint8Array): DnsQuestion[] {
  if (packet.byteLength < 12) {
    return [];
  }
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const flags = view.getUint16(2);
  // QR bit is 0 for queries and 1 for responses.
  if ((flags & DNS_HEADER_QR_BIT) !== 0) {
    return [];
  }
  const questionCount = view.getUint16(4);
  const questions: DnsQuestion[] = [];
  let offset = 12;

  for (let index = 0; index < questionCount; index += 1) {
    const decoded = decodeDnsName(packet, offset);
    if (!decoded || decoded.nextOffset + 4 > packet.byteLength) {
      return [];
    }
    const qtype = view.getUint16(decoded.nextOffset);
    const qclass = view.getUint16(decoded.nextOffset + 2) & DNS_QCLASS_MASK;
    questions.push({ name: decoded.name, qclass, qtype });
    offset = decoded.nextOffset + 4;
  }

  return questions;
}

/** Encodes RFC 6763 length-prefixed TXT strings into DNS RDATA bytes. */
export function encodeTxtRdata(entries: readonly string[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const bytes = Buffer.from(truncateUtf8(entry, MAX_TXT_ENTRY_BYTES), 'utf8');
    chunks.push(Buffer.from([bytes.byteLength]), bytes);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : Buffer.from([0]);
}

/** Encodes a dotted-quad IPv4 address into 4 RDATA bytes, or returns `null` if invalid. */
export function encodeIpv4Rdata(address: string): Buffer | null {
  const parts = address.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) {
      return null;
    }
    const value = Number(part);
    if (value < 0 || value > 255) {
      return null;
    }
    octets.push(value);
  }
  return Buffer.from(octets);
}

/** Encodes an IPv6 address (stripping any `%zone` suffix) into 16 RDATA bytes, or returns `null`. */
export function encodeIpv6Rdata(rawAddress: string): Buffer | null {
  const zoneIndex = rawAddress.indexOf('%');
  const address = zoneIndex === -1 ? rawAddress : rawAddress.slice(0, zoneIndex);
  const halves = address.split('::');
  if (halves.length > 2) {
    return null;
  }
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const missingGroups = 8 - (left.length + right.length);
  if ((halves.length === 1 && missingGroups !== 0) || missingGroups < 0) {
    return null;
  }
  const groups = [...left, ...Array.from({ length: missingGroups }, () => '0'), ...right];
  if (groups.length !== 8) {
    return null;
  }
  const buffer = Buffer.alloc(16);
  for (const [index, group] of groups.entries()) {
    if (!/^[0-9a-fA-F]{1,4}$/u.test(group)) {
      return null;
    }
    buffer.writeUInt16BE(Number.parseInt(group, 16), index * 2);
  }
  return buffer;
}

/** Encodes a single DNS resource record (name, type, class, TTL, RDATA). */
export function encodeResourceRecord(options: {
  cacheFlush: boolean;
  name: string;
  rdata: Buffer;
  ttl: number;
  type: number;
}): Buffer {
  const encodedName = encodeDnsName(options.name);
  const fixed = Buffer.alloc(10);
  fixed.writeUInt16BE(options.type, 0);
  fixed.writeUInt16BE(options.cacheFlush ? DNS_CLASS_IN | DNS_CLASS_CACHE_FLUSH : DNS_CLASS_IN, 2);
  fixed.writeUInt32BE(options.ttl, 4);
  fixed.writeUInt16BE(options.rdata.byteLength, 8);
  return Buffer.concat([encodedName, fixed, options.rdata]);
}

/** Encodes SRV RDATA with priority 0, weight 0, TCP `port`, and `.local` target hostname. */
export function encodeSrvRdata(port: number, targetHostname: string): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt16BE(port, 4);
  return Buffer.concat([header, encodeDnsName(targetHostname)]);
}
