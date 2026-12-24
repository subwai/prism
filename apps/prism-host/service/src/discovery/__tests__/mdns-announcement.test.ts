import {
  buildLocalHostname,
  buildMdnsAnnouncementPacket,
  buildServiceInstanceLabel,
  isQueryAboutHost,
  type MdnsServiceRecord,
} from '#discovery/mdns-announcement';
import { decodeDnsResponse, MdnsHostBrowser, PRISM_MDNS_SERVICE_TYPE } from '@prism/sync';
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

describe('announcing a host over mDNS', () => {
  it('builds sanitized local hostnames and instance labels', () => {
    expect(buildLocalHostname('Living Room NAS!', 'id-1')).toBe('living-room-nas.local');
    expect(buildLocalHostname('   ', 'ABCDEF123456')).toBe('prism-abcdef12.local');
    expect(buildServiceInstanceLabel('Home.Photos', 'id-1')).toBe('Home Photos');
  });

  it('announces the service, its address and what the host says about itself', () => {
    const name = `Living Room NAS.${PRISM_MDNS_SERVICE_TYPE}`;
    expect(decodeDnsResponse(buildMdnsAnnouncementPacket(SAMPLE_SERVICE))).toEqual([
      {
        kind: 'ptr',
        name: '_services._dns-sd._udp.local',
        target: PRISM_MDNS_SERVICE_TYPE,
        ttl: 4500,
      },
      { kind: 'ptr', name: PRISM_MDNS_SERVICE_TYPE, target: name, ttl: 4500 },
      { kind: 'srv', name, port: 8443, target: 'living-room-nas.local', ttl: 120 },
      {
        entries: Object.fromEntries([
          ['v', '1'],
          ['id', 'host-abc-123'],
          ['name', 'Living Room NAS'],
          ['fp', 'sha256:0123456789abcdef'],
          ['role', 'read-only'],
          ['pairing', '1'],
        ]),
        kind: 'txt',
        name,
        ttl: 120,
      },
      { address: '192.168.1.42', kind: 'a', name: 'living-room-nas.local', ttl: 120 },
      { address: 'fe80:0:0:0:0:0:0:1', kind: 'aaaa', name: 'living-room-nas.local', ttl: 120 },
    ]);
  });

  it('says goodbye with no time left on any record, so devices drop the host right away', () => {
    const records = decodeDnsResponse(
      buildMdnsAnnouncementPacket(SAMPLE_SERVICE, { goodbye: true }),
    );
    expect(records?.map((record) => record.ttl)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('answers queries about its service or its own name, and no others', () => {
    expect(isQueryAboutHost([PRISM_MDNS_SERVICE_TYPE], SAMPLE_SERVICE)).toBe(true);
    expect(isQueryAboutHost(['LIVING-ROOM-NAS.local'], SAMPLE_SERVICE)).toBe(true);
    expect(isQueryAboutHost(['_http._tcp.local'], SAMPLE_SERVICE)).toBe(false);
    expect(isQueryAboutHost([], SAMPLE_SERVICE)).toBe(false);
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
