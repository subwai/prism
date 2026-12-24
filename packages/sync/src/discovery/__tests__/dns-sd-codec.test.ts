import { truncateDnsLabel } from '#discovery/dns-names';
import {
  decodeDnsQuery,
  decodeDnsResponse,
  type DnsRecord,
  encodeDnsResponse,
  encodePtrQuery,
  PRISM_MDNS_SERVICE_TYPE,
} from '#discovery/dns-sd-codec';
import { describe, expect, test } from 'vitest';

const HEADER_BYTES = 12;

/** Builds a response header that promises `answerCount` records, for packets written by hand. */
function responseHeader(answerCount: number): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt16BE(0x84_00, 2);
  header.writeUInt16BE(answerCount, 6);
  return header;
}

/** Reads the class field of a record named `nas.local`, which no decoder returns. */
function readClass(record: DnsRecord): number {
  const packet = encodeDnsResponse([record]);
  // The name takes 11 bytes, then come 2 for the record's type.
  return packet.readUInt16BE(HEADER_BYTES + 11 + 2);
}

describe('dns-sd-codec', () => {
  test('reads the name a query asks about, and never takes a response for a query', () => {
    expect(PRISM_MDNS_SERVICE_TYPE).toBe('_prism._tcp.local');
    const query = encodePtrQuery();
    expect(decodeDnsQuery(query)).toEqual([PRISM_MDNS_SERVICE_TYPE]);
    expect(decodeDnsResponse(query)).toBeNull();

    // The same packet with its response flag set.
    query.writeUInt16BE(0x84_00, 2);
    expect(decodeDnsQuery(query)).toEqual([]);
    expect(decodeDnsQuery(query.subarray(0, 5))).toEqual([]);
  });

  test('reads back every kind of record it writes', () => {
    const name = `Living Room.${PRISM_MDNS_SERVICE_TYPE}`;
    const records: DnsRecord[] = [
      { kind: 'ptr', name: PRISM_MDNS_SERVICE_TYPE, target: name, ttl: 4500 },
      { kind: 'srv', name, port: 8443, target: 'nas.local', ttl: 120 },
      { entries: { id: 'host-abc', name: 'Vardagsrum=å' }, kind: 'txt', name, ttl: 120 },
      { address: '192.168.1.50', kind: 'a', name: 'nas.local', ttl: 0 },
      { address: 'fe80:0:0:0:0:0:0:1', kind: 'aaaa', name: 'nas.local', ttl: 120 },
    ];
    const packet = encodeDnsResponse(records);
    // Flags: a response, from the device the records are about.
    expect(packet.readUInt16BE(2)).toBe(0x84_00);
    expect(decodeDnsResponse(packet)).toEqual(records);
  });

  test('asks receivers to replace older records, except the PTR ones hosts share', () => {
    expect(readClass({ kind: 'ptr', name: 'nas.local', target: 'a.local', ttl: 1 })).toBe(1);
    expect(readClass({ address: '10.0.0.1', kind: 'a', name: 'nas.local', ttl: 1 })).toBe(0x80_01);
  });

  test('drops the interface from an IPv6 address, and leaves out addresses that are not valid', () => {
    const packet = encodeDnsResponse([
      { address: 'fe80::1%en0', kind: 'aaaa', name: 'nas.local', ttl: 120 },
      { address: '300.1.1.1', kind: 'a', name: 'nas.local', ttl: 120 },
      { address: 'nonsense', kind: 'aaaa', name: 'nas.local', ttl: 120 },
    ]);
    expect(decodeDnsResponse(packet)).toEqual([
      { address: 'fe80:0:0:0:0:0:0:1', kind: 'aaaa', name: 'nas.local', ttl: 120 },
    ]);
  });

  test('shortens long names and texts without splitting a character', () => {
    // 62 one-byte letters leave one byte, too little for the two-byte `é`.
    const letters = 'a'.repeat(62);
    expect(truncateDnsLabel(`${letters}é`)).toBe(letters);
    const packet = encodeDnsResponse([
      { entries: { name: 'é'.repeat(200) }, kind: 'txt', name: `${letters}é.local`, ttl: 120 },
    ]);
    expect(decodeDnsResponse(packet)).toEqual([
      // 255 bytes at most, 5 of them for `name=`.
      { entries: { name: 'é'.repeat(125) }, kind: 'txt', name: `${letters}.local`, ttl: 120 },
    ]);
  });

  test('follows a name that points back to an earlier one', () => {
    const first = encodeDnsResponse([
      { address: '10.0.0.1', kind: 'a', name: PRISM_MDNS_SERVICE_TYPE, ttl: 1 },
    ]).subarray(HEADER_BYTES);
    const second = Buffer.concat([
      Buffer.from([3]),
      Buffer.from('nas', 'ascii'),
      // A pointer to byte 12, where the first record's name starts.
      Buffer.from([0xc0, HEADER_BYTES]),
      Buffer.from([0, 1, 0, 1, 0, 0, 0, 1, 0, 4, 10, 0, 0, 2]),
    ]);
    const records = decodeDnsResponse(Buffer.concat([responseHeader(2), first, second]));
    expect(records?.[1]).toEqual({
      address: '10.0.0.2',
      kind: 'a',
      name: `nas.${PRISM_MDNS_SERVICE_TYPE}`,
      ttl: 1,
    });
  });

  test('returns null for truncated packets and names that point at themselves', () => {
    expect(decodeDnsResponse(Buffer.from([0, 1, 2]))).toBeNull();
    const cyclic = Buffer.concat([responseHeader(1), Buffer.from([0xc0, HEADER_BYTES, 0, 0])]);
    expect(decodeDnsResponse(cyclic)).toBeNull();
  });
});
