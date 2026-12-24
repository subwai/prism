import { resetHostOwnership } from '#auth/devices';
import {
  buildPcpMapResponse,
  lanInterfaces,
  TEST_PCP_NONCE,
} from '#discovery/remote/__tests__/router-fakes';
import type { UdpExchange } from '#discovery/remote/pcp-natpmp';
import { RouterPortMapper } from '#discovery/remote/port-mapper';
import { countActiveOwners } from '#repositories/paired-devices';
import { createFakeRouteHarness } from '#server/__tests__/fake-route';
import { HOST_API_PATHS } from '@prism/sync';
import { describe, expect, it } from 'vitest';

function makeFakeRouterMapper(options: {
  externalIp: string;
  lifetimes: number[];
  port: number;
}): RouterPortMapper {
  const udpExchange: UdpExchange = ({ packet }) => {
    const lifetime = Buffer.from(packet).readUInt32BE(4);
    options.lifetimes.push(lifetime);
    return Promise.resolve(
      buildPcpMapResponse({
        externalIp: options.externalIp,
        externalPort: lifetime === 0 ? 0 : options.port,
        internalPort: options.port,
        lifetimeSeconds: lifetime,
      }),
    );
  };

  return new RouterPortMapper({
    detectGateway: () => Promise.resolve('192.168.1.1'),
    generateNonce: () => TEST_PCP_NONCE,
    getNetworkInterfaces: () => lanInterfaces(),
    internalPort: options.port,
    ssdpSearch: () => Promise.resolve([]),
    udpExchange,
  });
}

describe('host-to-port-mapper remote access wiring', () => {
  it('maps only while an active owner exists, advertises publicAddress in /status, and unmaps on reset and stop', async () => {
    const lifetimes: number[] = [];
    const portMapper = makeFakeRouterMapper({
      externalIp: '203.0.113.55',
      lifetimes,
      port: 8443,
    });
    const harness = createFakeRouteHarness({
      getPublicAddress: () => portMapper.publicAddress,
    });
    const syncRemoteAccess = () => portMapper.syncOwnerState(countActiveOwners(harness.db) > 0);

    try {
      // No owner yet -> awaits owner without opening a router port.
      await syncRemoteAccess();
      expect(lifetimes).toEqual([]);
      expect(portMapper.publicAddress).toBeNull();
      expect(portMapper.reachability).toEqual({ kind: 'awaiting-owner' });

      // First owner pairs -> opens router port and exposes publicAddress in /status.
      const ownerFp = harness.pairDevice({ deviceId: 'owner-1', role: 'owner' });
      await syncRemoteAccess();
      expect(lifetimes).toEqual([3600]);
      expect(portMapper.publicAddress).toBe('203.0.113.55');
      expect(portMapper.reachability).toMatchObject({
        externalAddress: '203.0.113.55',
        kind: 'mapped',
        protocol: 'pcp',
      });

      const status = await harness.call({
        method: 'GET',
        path: HOST_API_PATHS.status,
        peerFingerprint: ownerFp,
      });
      expect(status).toMatchObject({
        body: { publicAddress: '203.0.113.55' },
        status: 200,
      });

      // Resetting ownership drops active owners to 0 -> unmaps immediately.
      resetHostOwnership(harness.db, harness.context.pairingState, {
        nowMs: harness.context.nowMs(),
      });
      await syncRemoteAccess();
      expect(lifetimes).toEqual([3600, 0]);
      expect(portMapper.publicAddress).toBeNull();
      expect(portMapper.reachability).toEqual({ kind: 'awaiting-owner' });

      // Re-pairing an owner re-opens the router port.
      harness.pairDevice({ deviceId: 'owner-2', role: 'owner' });
      await syncRemoteAccess();
      expect(lifetimes).toEqual([3600, 0, 3600]);
      expect(portMapper.publicAddress).toBe('203.0.113.55');

      // Stopping removes the mapping cleanly.
      await portMapper.stop();
      expect(lifetimes).toEqual([3600, 0, 3600, 0]);
    } finally {
      await portMapper.stop();
      harness.close();
    }
  });
});
