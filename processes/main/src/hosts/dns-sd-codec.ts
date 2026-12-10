/* oxlint-disable no-bitwise -- DNS-SD wire packets encode header flags and name pointers in bit fields. */

// mDNS (multicast DNS, the protocol behind Bonjour) lets devices on the same home network find
// each other without a central server by sending small UDP packets to 224.0.0.251:5353. DNS-SD
// (DNS Service Discovery) rides on top of it using four record kinds: PTR lists available hosts,
// SRV gives the port and `.local` hostname, TXT carries short `key=value` metadata, and A/AAAA
// give the IPv4/IPv6 addresses.

/** DNS-SD service type Prism Host advertises on the local network. */
export const PRISM_MDNS_SERVICE_TYPE = '_prism._tcp.local';

const DNS_HEADER_BYTES = 12;
const MAX_POINTER_JUMPS = 16;
const DNS_CLASS_IN = 1;
const DNS_TYPE_A = 1;
const DNS_TYPE_PTR = 12;
const DNS_TYPE_TXT = 16;
const DNS_TYPE_AAAA = 28;
const DNS_TYPE_SRV = 33;
const DNS_FLAG_RESPONSE = 0x84_00;

/** Decoded DNS-SD resource record from an mDNS response packet. */
export type DnsRecord =
  | { kind: 'ptr'; name: string; target: string; ttl: number }
  | { kind: 'srv'; name: string; port: number; target: string; ttl: number }
  | { entries: Record<string, string>; kind: 'txt'; name: string; ttl: number }
  | { address: string; kind: 'a'; name: string; ttl: number }
  | { address: string; kind: 'aaaa'; name: string; ttl: number };

/** Decoded mDNS packet containing its response flag and recognized resource records. */
export interface DecodedDnsPacket {
  isResponse: boolean;
  records: DnsRecord[];
}

function encodeDomainName(domain: string): Buffer {
  const trimmed = domain.replace(/\.+$/u, '');
  if (trimmed.length === 0) {
    return Buffer.from([0]);
  }
  const labels = trimmed.split('.');
  const chunks: Buffer[] = [];
  for (const label of labels) {
    const bytes = Buffer.from(label, 'utf8');
    if (bytes.length === 0 || bytes.length > 63) {
      throw new Error(`Invalid DNS label length in "${domain}".`);
    }
    chunks.push(Buffer.from([bytes.length]), bytes);
  }
  chunks.push(Buffer.from([0]));
  return Buffer.concat(chunks);
}

/** Reads a DNS domain name starting at `offset`, following RFC 1035 compression pointers safely. */
function readDomainName(
  buffer: Buffer,
  offset: number,
): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let cursor = offset;
  let nextOffset = -1;
  let jumps = 0;

  while (cursor < buffer.length) {
    const length = buffer[cursor] ?? 0;
    if (length === 0) {
      if (nextOffset === -1) {
        nextOffset = cursor + 1;
      }
      return { name: labels.join('.'), nextOffset };
    }
    if ((length & 0xc0) === 0xc0) {
      if (cursor + 1 >= buffer.length) {
        return null;
      }
      jumps += 1;
      if (jumps > MAX_POINTER_JUMPS) {
        return null;
      }
      const pointer = ((length & 0x3f) << 8) | (buffer[cursor + 1] ?? 0);
      if (pointer >= buffer.length) {
        return null;
      }
      if (nextOffset === -1) {
        nextOffset = cursor + 2;
      }
      cursor = pointer;
      continue;
    }
    if ((length & 0xc0) !== 0) {
      return null;
    }
    const labelStart = cursor + 1;
    const labelEnd = labelStart + length;
    if (labelEnd > buffer.length) {
      return null;
    }
    labels.push(buffer.subarray(labelStart, labelEnd).toString('utf8'));
    cursor = labelEnd;
  }
  return null;
}

function decodeTxtEntries(rdata: Buffer): Record<string, string> {
  const entries: Record<string, string> = {};
  let cursor = 0;
  while (cursor < rdata.length) {
    const length = rdata[cursor] ?? 0;
    cursor += 1;
    if (cursor + length > rdata.length) {
      break;
    }
    const raw = rdata.subarray(cursor, cursor + length).toString('utf8');
    cursor += length;
    const equalsIndex = raw.indexOf('=');
    const key = equalsIndex > 0 ? raw.slice(0, equalsIndex).trim() : '';
    if (key.length > 0) {
      entries[key] = raw.slice(equalsIndex + 1);
    }
  }
  return entries;
}

function decodeIpv4(rdata: Buffer): string | null {
  return rdata.length === 4 ? `${rdata[0]}.${rdata[1]}.${rdata[2]}.${rdata[3]}` : null;
}

function decodeIpv6(rdata: Buffer): string | null {
  if (rdata.length !== 16) {
    return null;
  }
  const groups: string[] = [];
  for (let index = 0; index < 16; index += 2) {
    groups.push(rdata.readUInt16BE(index).toString(16));
  }
  return groups.join(':');
}

function decodeRecord(
  buffer: Buffer,
  options: { name: string; rdataLength: number; rdataStart: number; ttl: number; type: number },
): DnsRecord | null {
  const { name, rdataLength, rdataStart, ttl, type } = options;
  const rdata = buffer.subarray(rdataStart, rdataStart + rdataLength);

  switch (type) {
    case DNS_TYPE_PTR: {
      const target = readDomainName(buffer, rdataStart);
      return target ? { kind: 'ptr', name, target: target.name, ttl } : null;
    }
    case DNS_TYPE_SRV: {
      if (rdataLength < 7) {
        return null;
      }
      const port = buffer.readUInt16BE(rdataStart + 4);
      const target = readDomainName(buffer, rdataStart + 6);
      return target ? { kind: 'srv', name, port, target: target.name, ttl } : null;
    }
    case DNS_TYPE_TXT: {
      return { entries: decodeTxtEntries(rdata), kind: 'txt', name, ttl };
    }
    case DNS_TYPE_A: {
      const address = decodeIpv4(rdata);
      return address ? { address, kind: 'a', name, ttl } : null;
    }
    case DNS_TYPE_AAAA: {
      const address = decodeIpv6(rdata);
      return address ? { address, kind: 'aaaa', name, ttl } : null;
    }
    default: {
      return null;
    }
  }
}

/** Encodes a standard mDNS PTR query packet for `serviceType`. */
export function encodePtrQuery(serviceType: string = PRISM_MDNS_SERVICE_TYPE): Buffer {
  const header = Buffer.alloc(DNS_HEADER_BYTES);
  // Set QDCOUNT = 1.
  header.writeUInt16BE(1, 4);
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(DNS_TYPE_PTR, 0);
  tail.writeUInt16BE(DNS_CLASS_IN, 2);
  return Buffer.concat([header, encodeDomainName(serviceType), tail]);
}

function encodeRecordPayload(record: DnsRecord): { rdata: Buffer; type: number } {
  switch (record.kind) {
    case 'ptr': {
      return { rdata: encodeDomainName(record.target), type: DNS_TYPE_PTR };
    }
    case 'srv': {
      const prefix = Buffer.alloc(6);
      prefix.writeUInt16BE(record.port, 4);
      return {
        rdata: Buffer.concat([prefix, encodeDomainName(record.target)]),
        type: DNS_TYPE_SRV,
      };
    }
    case 'txt': {
      const chunks: Buffer[] = [];
      for (const [key, value] of Object.entries(record.entries)) {
        const entryBytes = Buffer.from(`${key}=${value}`, 'utf8');
        if (entryBytes.length <= 255) {
          chunks.push(Buffer.from([entryBytes.length]), entryBytes);
        }
      }
      return {
        rdata: chunks.length > 0 ? Buffer.concat(chunks) : Buffer.from([0]),
        type: DNS_TYPE_TXT,
      };
    }
    case 'a': {
      const octets = record.address.split('.').map(Number);
      if (octets.length !== 4 || octets.some((octet) => Number.isNaN(octet))) {
        throw new Error(`Invalid IPv4 address: ${record.address}`);
      }
      return { rdata: Buffer.from(octets), type: DNS_TYPE_A };
    }
    case 'aaaa': {
      const parts = record.address.split(':');
      if (parts.length !== 8) {
        throw new Error(`Expected full 8-group IPv6 address: ${record.address}`);
      }
      const rdata = Buffer.alloc(16);
      for (let index = 0; index < 8; index += 1) {
        rdata.writeUInt16BE(Number.parseInt(parts[index] ?? '0', 16), index * 2);
      }
      return { rdata, type: DNS_TYPE_AAAA };
    }
    // No default
  }
}

function encodeRecord(record: DnsRecord): Buffer {
  const { rdata, type } = encodeRecordPayload(record);
  const fixed = Buffer.alloc(10);
  fixed.writeUInt16BE(type, 0);
  fixed.writeUInt16BE(DNS_CLASS_IN, 2);
  fixed.writeUInt32BE(record.ttl, 4);
  fixed.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([encodeDomainName(record.name), fixed, rdata]);
}

/** Encodes a DNS-SD response packet carrying `records`. */
export function encodeDnsResponse(records: readonly DnsRecord[]): Buffer {
  const header = Buffer.alloc(DNS_HEADER_BYTES);
  header.writeUInt16BE(DNS_FLAG_RESPONSE, 2);
  // Set ANCOUNT to the number of answer records.
  header.writeUInt16BE(records.length, 6);
  return Buffer.concat([header, ...records.map((record) => encodeRecord(record))]);
}

/** Decodes an mDNS packet into recognized DNS-SD records, or `null` if malformed. */
export function decodeDnsPacket(buffer: Buffer): DecodedDnsPacket | null {
  if (buffer.length < DNS_HEADER_BYTES) {
    return null;
  }
  const isResponse = (buffer.readUInt16BE(2) & 0x80_00) !== 0;
  const qdCount = buffer.readUInt16BE(4);
  const recordCount = buffer.readUInt16BE(6) + buffer.readUInt16BE(8) + buffer.readUInt16BE(10);

  let cursor = DNS_HEADER_BYTES;
  for (let index = 0; index < qdCount; index += 1) {
    const question = readDomainName(buffer, cursor);
    if (!question || question.nextOffset + 4 > buffer.length) {
      return null;
    }
    cursor = question.nextOffset + 4;
  }

  const records: DnsRecord[] = [];
  for (let index = 0; index < recordCount; index += 1) {
    const parsedName = readDomainName(buffer, cursor);
    if (!parsedName || parsedName.nextOffset + 10 > buffer.length) {
      return null;
    }
    const offset = parsedName.nextOffset;
    const rdataLength = buffer.readUInt16BE(offset + 8);
    const rdataStart = offset + 10;
    const rdataEnd = rdataStart + rdataLength;
    if (rdataEnd > buffer.length) {
      return null;
    }
    const record = decodeRecord(buffer, {
      name: parsedName.name,
      rdataLength,
      rdataStart,
      ttl: buffer.readUInt32BE(offset + 4),
      type: buffer.readUInt16BE(offset),
    });
    if (record) {
      records.push(record);
    }
    cursor = rdataEnd;
  }
  return { isResponse, records };
}
