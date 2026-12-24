/* oxlint-disable no-bitwise -- DNS-SD wire packets encode header flags and name pointers in bit fields. */

// mDNS (multicast DNS, the protocol behind Bonjour) lets devices on the same home network find
// each other without a central server by sending small UDP packets to 224.0.0.251:5353. DNS-SD
// (DNS Service Discovery) rides on top of it using four record kinds: PTR lists available hosts,
// SRV gives the port and `.local` hostname, TXT carries short `key=value` metadata, and A/AAAA
// give the IPv4/IPv6 addresses.

import { encodeDomainName, encodeText, readDomainName } from '#discovery/dns-names';
import { parseIpv4Octets, parseIpv6Bytes } from '@prism/shared';

/** DNS-SD service type Prism Host advertises on the local network. */
export const PRISM_MDNS_SERVICE_TYPE = '_prism._tcp.local';

const DNS_HEADER_BYTES = 12;
const MAX_TXT_ENTRY_BYTES = 255;
const DNS_CLASS_IN = 1;
/** Asks receivers to forget the older records of the same name and kind (RFC 6762 §10.2). */
const DNS_CLASS_CACHE_FLUSH = 0x80_00;
const DNS_TYPE_A = 1;
const DNS_TYPE_PTR = 12;
const DNS_TYPE_TXT = 16;
const DNS_TYPE_AAAA = 28;
const DNS_TYPE_SRV = 33;
/** Marks a packet as a response, not a query. */
const DNS_FLAG_RESPONSE = 0x80_00;
/** Marks a response as coming from the device the records are about, as mDNS requires. */
const DNS_FLAG_AUTHORITATIVE = 0x04_00;

/** Decoded DNS-SD resource record from an mDNS response packet. */
export type DnsRecord =
  | { kind: 'ptr'; name: string; target: string; ttl: number }
  | { kind: 'srv'; name: string; port: number; target: string; ttl: number }
  | { entries: Record<string, string>; kind: 'txt'; name: string; ttl: number }
  | { address: string; kind: 'a'; name: string; ttl: number }
  | { address: string; kind: 'aaaa'; name: string; ttl: number };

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

function encodeTxtEntries(entries: Record<string, string>): Buffer {
  const encoded = Object.entries(entries).map(([key, value]) =>
    encodeText(`${key}=${value}`, MAX_TXT_ENTRY_BYTES),
  );
  return encoded.length > 0 ? Buffer.concat(encoded) : Buffer.from([0]);
}

/** Encodes what a record says, or returns `null` when its address isn't a valid one. */
function encodeRecordPayload(record: DnsRecord): { rdata: Uint8Array; type: number } | null {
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
      return { rdata: encodeTxtEntries(record.entries), type: DNS_TYPE_TXT };
    }
    case 'a': {
      const octets = parseIpv4Octets(record.address);
      return octets && { rdata: Buffer.from(octets), type: DNS_TYPE_A };
    }
    case 'aaaa': {
      // The system may add the network interface to an address, as in `fe80::1%en0`.
      const rdata = parseIpv6Bytes(record.address.replace(/%.*$/u, ''));
      return rdata && { rdata, type: DNS_TYPE_AAAA };
    }
    // No default
  }
}

function encodeRecord(record: DnsRecord): Buffer | null {
  const payload = encodeRecordPayload(record);
  if (!payload) {
    return null;
  }
  // Every host answers with its own PTR record of the same name, so one must not flush the others.
  const recordClass = record.kind === 'ptr' ? DNS_CLASS_IN : DNS_CLASS_IN | DNS_CLASS_CACHE_FLUSH;
  const fixed = Buffer.alloc(10);
  fixed.writeUInt16BE(payload.type, 0);
  fixed.writeUInt16BE(recordClass, 2);
  fixed.writeUInt32BE(record.ttl, 4);
  fixed.writeUInt16BE(payload.rdata.length, 8);
  return Buffer.concat([encodeDomainName(record.name), fixed, payload.rdata]);
}

/** Encodes a response packet with `records`, leaving out any whose address isn't a valid one. */
export function encodeDnsResponse(records: readonly DnsRecord[]): Buffer {
  const answers = records.map((record) => encodeRecord(record)).filter((answer) => answer !== null);
  const header = Buffer.alloc(DNS_HEADER_BYTES);
  header.writeUInt16BE(DNS_FLAG_RESPONSE | DNS_FLAG_AUTHORITATIVE, 2);
  // Set ANCOUNT to the number of answer records.
  header.writeUInt16BE(answers.length, 6);
  return Buffer.concat([header, ...answers]);
}

function isResponse(packet: Buffer): boolean {
  return (packet.readUInt16BE(2) & DNS_FLAG_RESPONSE) !== 0;
}

/** Reads the names a packet asks about, and where its records start. */
function readQuestions(packet: Buffer): { names: string[]; nextOffset: number } | null {
  const questionCount = packet.readUInt16BE(4);
  const names: string[] = [];
  let cursor = DNS_HEADER_BYTES;
  for (let index = 0; index < questionCount; index += 1) {
    const question = readDomainName(packet, cursor);
    if (!question || question.nextOffset + 4 > packet.length) {
      return null;
    }
    names.push(question.name);
    cursor = question.nextOffset + 4;
  }
  return { names, nextOffset: cursor };
}

/** Returns the names a query packet asks about: none for a response or a malformed packet. */
export function decodeDnsQuery(packet: Buffer): string[] {
  if (packet.length < DNS_HEADER_BYTES || isResponse(packet)) {
    return [];
  }
  return readQuestions(packet)?.names ?? [];
}

/** Returns the records of a response packet that Prism reads, or `null` for any other packet. */
export function decodeDnsResponse(packet: Buffer): DnsRecord[] | null {
  if (packet.length < DNS_HEADER_BYTES || !isResponse(packet)) {
    return null;
  }
  const questions = readQuestions(packet);
  if (!questions) {
    return null;
  }
  const recordCount = packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10);
  const records: DnsRecord[] = [];
  let cursor = questions.nextOffset;
  for (let index = 0; index < recordCount; index += 1) {
    const parsedName = readDomainName(packet, cursor);
    if (!parsedName || parsedName.nextOffset + 10 > packet.length) {
      return null;
    }
    const offset = parsedName.nextOffset;
    const rdataLength = packet.readUInt16BE(offset + 8);
    const rdataStart = offset + 10;
    const rdataEnd = rdataStart + rdataLength;
    if (rdataEnd > packet.length) {
      return null;
    }
    const record = decodeRecord(packet, {
      name: parsedName.name,
      rdataLength,
      rdataStart,
      ttl: packet.readUInt32BE(offset + 4),
      type: packet.readUInt16BE(offset),
    });
    if (record) {
      records.push(record);
    }
    cursor = rdataEnd;
  }
  return records;
}
