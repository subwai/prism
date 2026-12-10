import {
  buildNatPmpExternalAddressResponse,
  buildNatPmpTcpMapResponse,
  buildNatPmpUnsupportedVersionResponse,
  buildPcpMapResponse,
  ipv6Interface,
  lanInterfaces,
  SAMPLE_IGD_XML,
  TEST_PCP_NONCE,
} from '#discovery/remote/__tests__/router-fakes';
import type { UdpExchange } from '#discovery/remote/pcp-natpmp';
import {
  NATPMP_OPCODE_EXTERNAL_ADDRESS,
  NATPMP_OPCODE_MAP_TCP,
  NATPMP_VERSION,
  PCP_VERSION,
} from '#discovery/remote/pcp-wire';
import { RouterPortMapper } from '#discovery/remote/port-mapper';
import type { HttpRequestTransport, SsdpSearchTransport } from '#discovery/remote/upnp-igd';
import { afterEach, describe, expect, it, vi } from 'vitest';

const SPOOFED_AND_LOCAL_SSDP: SsdpSearchTransport = () =>
  Promise.resolve([
    'HTTP/1.1 200 OK\r\nLOCATION: http://203.0.113.200/evil.xml\r\n\r\n',
    'HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.1:5000/rootDesc.xml\r\n\r\n',
  ]);

function makeMapper(overrides: Partial<ConstructorParameters<typeof RouterPortMapper>[0]> = {}) {
  return new RouterPortMapper({
    detectGateway: () => Promise.resolve('192.168.1.1'),
    generateNonce: () => TEST_PCP_NONCE,
    getNetworkInterfaces: () => lanInterfaces(),
    internalPort: 8443,
    ssdpSearch: () => Promise.resolve([]),
    ...overrides,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('RouterPortMapper', () => {
  it('never contacts the router before an owner exists, and immediately unmaps when ownership is cleared', async () => {
    const udpCalls: Uint8Array[] = [];
    const udpExchange: UdpExchange = ({ packet }) => {
      udpCalls.push(packet);
      const lifetime = Buffer.from(packet).readUInt32BE(4);
      return Promise.resolve(
        buildPcpMapResponse({
          externalIp: '203.0.113.10',
          externalPort: 8443,
          internalPort: 8443,
          lifetimeSeconds: lifetime,
        }),
      );
    };

    const mapper = makeMapper({ udpExchange });

    // Security invariant: 0 active owners -> zero router traffic.
    await mapper.syncOwnerState(false);
    expect(udpCalls).toHaveLength(0);
    expect(mapper.publicAddress).toBeNull();
    expect(mapper.reachability).toEqual({ kind: 'awaiting-owner' });

    // Owner pairs -> opens PCP mapping.
    await mapper.syncOwnerState(true);
    expect(udpCalls).toHaveLength(1);
    const [firstPacket] = udpCalls;
    expect(firstPacket ? Buffer.from(firstPacket).readUInt32BE(4) : -1).toBe(3600);
    expect(mapper.publicAddress).toBe('203.0.113.10');
    expect(mapper.reachability).toMatchObject({
      externalPort: 8443,
      kind: 'mapped',
      protocol: 'pcp',
    });

    // Ownership reset -> immediately sends lifetime=0 unmap and clears publicAddress.
    await mapper.syncOwnerState(false);
    expect(udpCalls).toHaveLength(2);
    const [, secondPacket] = udpCalls;
    expect(secondPacket ? Buffer.from(secondPacket).readUInt32BE(4) : -1).toBe(0);
    expect(mapper.publicAddress).toBeNull();
    expect(mapper.reachability).toEqual({ kind: 'awaiting-owner' });
    await mapper.stop();
  });

  it('supports PCP external port remapping, automatic lease renewal, and unmapping on stop', async () => {
    vi.useFakeTimers();
    let now = 1_700_000_000_000;
    const requestedLifetimes: number[] = [];

    const udpExchange: UdpExchange = ({ packet }) => {
      const lifetime = Buffer.from(packet).readUInt32BE(4);
      requestedLifetimes.push(lifetime);
      const externalIp = requestedLifetimes.length >= 2 ? '203.0.113.99' : '203.0.113.10';
      return Promise.resolve(
        buildPcpMapResponse({
          externalIp,
          externalPort: lifetime === 0 ? 0 : 9443,
          internalPort: 8443,
          lifetimeSeconds: lifetime === 0 ? 0 : 120,
        }),
      );
    };

    const mapper = makeMapper({ leaseSeconds: 120, nowMs: () => now, udpExchange });

    await mapper.syncOwnerState(true);
    expect(mapper.publicAddress).toBe('203.0.113.10:9443');
    expect(mapper.reachability).toMatchObject({
      externalAddress: '203.0.113.10',
      externalPort: 9443,
      kind: 'mapped',
      leaseExpiresAtMs: now + 120_000,
      protocol: 'pcp',
    });

    now += 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requestedLifetimes).toEqual([120, 120]);
    expect(mapper.publicAddress).toBe('203.0.113.99:9443');

    await mapper.stop();
    expect(requestedLifetimes).toEqual([120, 120, 0]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requestedLifetimes).toEqual([120, 120, 0]);
  });

  it('falls back from PCP UNSUPP_VERSION to NAT-PMP and unmaps on stop', async () => {
    const natPmpMapLifetimes: number[] = [];

    const udpExchange: UdpExchange = ({ packet }) => {
      const [version, opcode] = packet;
      if (version === PCP_VERSION) {
        return Promise.resolve(buildNatPmpUnsupportedVersionResponse());
      }
      if (version === NATPMP_VERSION && opcode === NATPMP_OPCODE_EXTERNAL_ADDRESS) {
        return Promise.resolve(buildNatPmpExternalAddressResponse('198.51.100.77'));
      }
      if (version === NATPMP_VERSION && opcode === NATPMP_OPCODE_MAP_TCP) {
        const lifetime = Buffer.from(packet).readUInt32BE(8);
        natPmpMapLifetimes.push(lifetime);
        return Promise.resolve(
          buildNatPmpTcpMapResponse({
            externalPort: lifetime === 0 ? 0 : 8443,
            internalPort: 8443,
            lifetimeSeconds: lifetime,
          }),
        );
      }
      return Promise.resolve(null);
    };

    const mapper = makeMapper({ udpExchange });

    await mapper.syncOwnerState(true);
    expect(mapper.publicAddress).toBe('198.51.100.77');
    expect(mapper.reachability).toMatchObject({
      externalAddress: '198.51.100.77',
      externalPort: 8443,
      kind: 'mapped',
      protocol: 'nat-pmp',
    });

    await mapper.stop();
    expect(natPmpMapLifetimes).toEqual([3600, 0]);
  });

  it('falls back to UPnP IGD (SSDP + SOAP), ignores external SSDP URLs, retries permanent leases (725), and deletes on stop', async () => {
    const soapActions: string[] = [];
    const seenUrls: string[] = [];
    let addAttempts = 0;

    const httpRequest: HttpRequestTransport = ({ body, headers, method, url }) => {
      seenUrls.push(url);
      if (method === 'GET' && url === 'http://192.168.1.1:5000/rootDesc.xml') {
        return Promise.resolve({ body: SAMPLE_IGD_XML, status: 200 });
      }
      const actionHeader = headers?.SOAPAction ?? '';
      soapActions.push(actionHeader);
      if (actionHeader.includes('#GetExternalIPAddress')) {
        return Promise.resolve({
          body: '<GetExternalIPAddressResponse><NewExternalIPAddress>203.0.113.88</NewExternalIPAddress></GetExternalIPAddressResponse>',
          status: 200,
        });
      }
      if (actionHeader.includes('#AddPortMapping')) {
        addAttempts += 1;
        if (addAttempts === 1 && body?.includes('<NewLeaseDuration>3600</NewLeaseDuration>')) {
          return Promise.resolve({
            body: '<UPnPError><errorCode>725</errorCode><errorDescription>OnlyPermanentLeasesSupported</errorDescription></UPnPError>',
            status: 500,
          });
        }
        return Promise.resolve({ body: '<AddPortMappingResponse/>', status: 200 });
      }
      if (actionHeader.includes('#DeletePortMapping')) {
        return Promise.resolve({ body: '<DeletePortMappingResponse/>', status: 200 });
      }
      return Promise.resolve({ body: '', status: 404 });
    };

    const mapper = makeMapper({
      httpRequest,
      ssdpSearch: SPOOFED_AND_LOCAL_SSDP,
      udpExchange: () => Promise.resolve(null),
    });

    await mapper.syncOwnerState(true);
    expect(seenUrls).not.toContain('http://203.0.113.200/evil.xml');
    expect(mapper.publicAddress).toBe('203.0.113.88');
    expect(mapper.reachability).toMatchObject({
      externalAddress: '203.0.113.88',
      externalPort: 8443,
      kind: 'mapped',
      leaseExpiresAtMs: null,
      protocol: 'upnp',
    });

    await mapper.stop();
    expect(soapActions.some((action) => action.includes('#DeletePortMapping'))).toBe(true);
  });

  it('filters out CGNAT and private WAN IPv4 addresses and cleans up useless mappings', async () => {
    const lifetimes: number[] = [];
    const udpExchange: UdpExchange = ({ packet }) => {
      const lifetime = Buffer.from(packet).readUInt32BE(4);
      lifetimes.push(lifetime);
      // 100.64.25.10 is in RFC 6598 CGNAT Shared Address Space.
      return Promise.resolve(
        buildPcpMapResponse({
          externalIp: '100.64.25.10',
          externalPort: 8443,
          internalPort: 8443,
          lifetimeSeconds: lifetime,
        }),
      );
    };

    const mapper = makeMapper({ udpExchange });

    await mapper.syncOwnerState(true);
    expect(lifetimes).toEqual([3600, 0]);
    expect(mapper.publicAddress).toBeNull();
    expect(mapper.reachability).toEqual({
      kind: 'cgnat',
      reason: 'cgnat',
      reportedAddress: '100.64.25.10',
    });

    await mapper.stop();
  });

  it('advertises a globally routable IPv6 address when IPv4 is behind CGNAT or router mapping is unavailable', async () => {
    const mapper = makeMapper({
      detectGateway: () => Promise.resolve(null),
      getNetworkInterfaces: () =>
        lanInterfaces([
          ipv6Interface('fe80::1'),
          ipv6Interface('fd00::1234'),
          ipv6Interface('2001:db8::cafe'),
        ]),
      udpExchange: () => Promise.resolve(null),
    });

    await mapper.syncOwnerState(true);
    expect(mapper.publicAddress).toBe('2001:db8::cafe');
    expect(mapper.reachability).toEqual({
      externalAddress: '2001:db8::cafe',
      externalPort: 8443,
      ipv4Status: 'unavailable',
      kind: 'ipv6-direct',
    });

    await mapper.stop();
  });
});
