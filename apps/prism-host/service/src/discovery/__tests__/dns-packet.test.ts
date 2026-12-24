/* oxlint-disable no-bitwise -- Decoding DNS wire flags and resource record headers uses bit masks. */
import {
  buildLocalHostname,
  buildMdnsAnnouncementPacket,
  buildServiceInstanceLabel,
  DNS_SD_ENUMERATION_NAME,
  formatMdnsTxtEntries,
  type MdnsServiceRecord,
  PRISM_MDNS_SERVICE_TYPE,
  shouldRespondToMdnsQuery,
} from '#discovery/dns-packet';
import {
  decodeDnsName,
  DNS_TYPE,
  encodeDnsName,
  parseMdnsQueryQuestions,
} from '#discovery/dns-wire';
import { MdnsHostBrowser } from '@prism/sync';
import { describe, expect, it } from 'vitest';

const SAMPLE_SERVICE: MdnsServiceRecord = {
  hostId: 'host-abc-123',
  hostName: 'Living Room NAS',
  hostnameLocal: 'living-room-nas.local',
  instanceName: 'Living Room NAS',
  ipv4Addresses: ['192.168.1.42'],
  ipv6Addresses: ['fe80::1%en0'],
  pairingOpen: true,
  port: 8443,
  role: 'read-only',
  spkiFingerprint: 'sha256:0123456789abcdef',
};

interface ParsedRecord {
  cacheFlush: boolean;
  name: string;
  rdata: Uint8Array;
  ttl: number;
  type: number;
}

function parseAnswerRecords(packet: Uint8Array): ParsedRecord[] {
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const answerCount = view.getUint16(6);
  const records: ParsedRecord[] = [];
  let offset = 12;

  for (let index = 0; index < answerCount; index += 1) {
    const decoded = decodeDnsName(packet, offset);
    expect(decoded).not.toBeNull();
    if (!decoded) {
      break;
    }
    const base = decoded.nextOffset;
    const type = view.getUint16(base);
    const rawClass = view.getUint16(base + 2);
    const ttl = view.getUint32(base + 4);
    const rdLength = view.getUint16(base + 8);
    const rdata = packet.subarray(base + 10, base + 10 + rdLength);
    records.push({
      cacheFlush: (rawClass & 0x80_00) !== 0,
      name: decoded.name,
      rdata,
      ttl,
      type,
    });
    offset = base + 10 + rdLength;
  }

  expect(offset).toBe(packet.byteLength);
  return records;
}

function buildQueryPacket(name: string, qtype: number, isResponse = false): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(isResponse ? 0x84_00 : 0x00_00, 2);
  header.writeUInt16BE(1, 4);
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(qtype, 0);
  tail.writeUInt16BE(1, 2);
  return Buffer.concat([header, encodeDnsName(name), tail]);
}

describe('mDNS DNS-SD packet formatting and query matching', () => {
  it('encodes and decodes DNS names, including compression pointers', () => {
    const encoded = encodeDnsName(PRISM_MDNS_SERVICE_TYPE);
    const decoded = decodeDnsName(encoded, 0);
    expect(decoded).toEqual({ name: PRISM_MDNS_SERVICE_TYPE, nextOffset: encoded.byteLength });

    // Packet with compression pointer at offset `encoded.byteLength` pointing back to offset 0.
    const withPointer = Buffer.concat([
      encoded,
      Buffer.from([3]),
      Buffer.from('nas', 'ascii'),
      Buffer.from([0xc0, 0x00]),
    ]);
    const pointed = decodeDnsName(withPointer, encoded.byteLength);
    expect(pointed).toEqual({
      name: `nas.${PRISM_MDNS_SERVICE_TYPE}`,
      nextOffset: withPointer.byteLength,
    });

    // Self-referential pointer loop returns null instead of looping forever.
    const loopPacket = Buffer.from([0xc0, 0x00]);
    expect(decodeDnsName(loopPacket, 0)).toBeNull();
  });

  it('builds sanitized local hostnames, instance labels, and RFC 6763 TXT records', () => {
    expect(buildLocalHostname('Living Room NAS!', 'id-1')).toBe('living-room-nas.local');
    expect(buildLocalHostname('   ', 'ABCDEF123456')).toBe('prism-abcdef12.local');
    expect(buildServiceInstanceLabel('Home.Photos', 'id-1')).toBe('Home Photos');

    const txt = formatMdnsTxtEntries(SAMPLE_SERVICE);
    expect(txt).toEqual([
      'v=1',
      'id=host-abc-123',
      'name=Living Room NAS',
      'fp=sha256:0123456789abcdef',
      'role=read-only',
      'pairing=1',
    ]);
  });

  it('serializes complete announcement and TTL=0 goodbye packets', () => {
    const packet = buildMdnsAnnouncementPacket(SAMPLE_SERVICE);
    // Authoritative response header (QR=1, AA=1).
    expect(packet.readUInt16BE(2)).toBe(0x84_00);
    const records = parseAnswerRecords(packet);
    expect(records).toHaveLength(6);

    const ptrEnum = records.find(
      (record) => record.type === DNS_TYPE.PTR && record.name === DNS_SD_ENUMERATION_NAME,
    );
    expect(ptrEnum?.cacheFlush).toBe(false);
    expect(ptrEnum?.ttl).toBeGreaterThan(0);
    expect(decodeDnsName(ptrEnum?.rdata ?? new Uint8Array(), 0)?.name).toBe(
      PRISM_MDNS_SERVICE_TYPE,
    );

    const srv = records.find((record) => record.type === DNS_TYPE.SRV);
    expect(srv?.cacheFlush).toBe(true);
    expect(srv?.name).toBe(`Living Room NAS.${PRISM_MDNS_SERVICE_TYPE}`);
    expect(srv ? Buffer.from(srv.rdata).readUInt16BE(4) : 0).toBe(8443);

    const aRecord = records.find((record) => record.type === DNS_TYPE.IPV4);
    expect(aRecord?.name).toBe('living-room-nas.local');
    expect([...(aRecord?.rdata ?? [])]).toEqual([192, 168, 1, 42]);

    const aaaaRecord = records.find((record) => record.type === DNS_TYPE.AAAA);
    expect(aaaaRecord?.rdata.byteLength).toBe(16);
    expect(aaaaRecord?.rdata[0]).toBe(0xfe);
    expect(aaaaRecord?.rdata[1]).toBe(0x80);
    expect(aaaaRecord?.rdata[15]).toBe(0x01);

    // Goodbye packet sets TTL=0 on every record so clients drop the host right away.
    const goodbye = buildMdnsAnnouncementPacket(SAMPLE_SERVICE, { goodbye: true });
    const goodbyeRecords = parseAnswerRecords(goodbye);
    expect(goodbyeRecords.every((record) => record.ttl === 0)).toBe(true);
  });

  it('matches incoming queries for Prism services and ignores responses or unrelated queries', () => {
    const matchingQuery = buildQueryPacket(PRISM_MDNS_SERVICE_TYPE, DNS_TYPE.PTR);
    const questions = parseMdnsQueryQuestions(matchingQuery);
    expect(questions).toHaveLength(1);
    expect(shouldRespondToMdnsQuery(questions, SAMPLE_SERVICE)).toBe(true);

    const hostQuery = buildQueryPacket('LIVING-ROOM-NAS.local', DNS_TYPE.IPV4);
    expect(shouldRespondToMdnsQuery(parseMdnsQueryQuestions(hostQuery), SAMPLE_SERVICE)).toBe(true);

    const unrelatedQuery = buildQueryPacket('_http._tcp.local', DNS_TYPE.PTR);
    expect(shouldRespondToMdnsQuery(parseMdnsQueryQuestions(unrelatedQuery), SAMPLE_SERVICE)).toBe(
      false,
    );

    // Packets with QR=1 (responses) are never treated as queries.
    const responsePacket = buildQueryPacket(PRISM_MDNS_SERVICE_TYPE, DNS_TYPE.PTR, true);
    expect(parseMdnsQueryQuestions(responsePacket)).toEqual([]);
  });
});

it('announces a host so that another host or a Mac finds its address and key', () => {
  const browser = new MdnsHostBrowser();
  browser.handlePacket(buildMdnsAnnouncementPacket(SAMPLE_SERVICE), '192.168.1.42');
  expect(browser.list()).toMatchObject([
    {
      address: '192.168.1.42',
      fingerprint: SAMPLE_SERVICE.spkiFingerprint,
      hostId: 'host-abc-123',
      port: 8443,
    },
  ]);
});
