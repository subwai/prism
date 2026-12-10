import {
  buildPcpMapResponse,
  lanInterfaces,
  TEST_PCP_NONCE,
} from '#discovery/remote/__tests__/router-fakes';
import type { UdpExchange } from '#discovery/remote/pcp-natpmp';
import { RouterPortMapper, startPrismHost } from '#index';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import {
  generateDeviceIdentity,
  HOST_API_PATHS,
  HostStatusSchema,
  Http2SyncClient,
} from '@prism/sync';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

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

describe('PrismHost remote access lifecycle', () => {
  it('waits until the first owner pairs before opening a router port, advertises publicAddress in /status, and unmaps on ownership reset and shutdown', async () => {
    const dataDir = makeTrackedTempDir(tempDirs);
    const lifetimes: number[] = [];
    const portMapper = makeFakeRouterMapper({
      externalIp: '203.0.113.55',
      lifetimes,
      port: 8443,
    });

    const host = await startPrismHost({
      announce: false,
      dataDir,
      host: '127.0.0.1',
      port: 0,
      portMapper,
      remoteAccess: true,
    });

    const ownerIdentity = generateDeviceIdentity({ commonName: 'Owner Mac' });

    try {
      // Before any owner pairs, NO router port mapping is opened.
      expect(lifetimes).toEqual([]);
      expect(host.publicAddress).toBeNull();
      expect(host.remoteReachability).toEqual({ kind: 'awaiting-owner' });

      const paired = await pairClientOverHttp2({
        clientIdentity: ownerIdentity,
        code: host.initialSetupCode ?? '',
        deviceId: 'owner-1',
        deviceName: 'Owner MacBook',
        origin: host.origin,
      });
      expect(paired.kind).toBe('paired');

      await host.waitForRemoteAccessSync();
      expect(lifetimes).toEqual([3600]);
      expect(host.publicAddress).toBe('203.0.113.55');
      expect(host.remoteReachability).toMatchObject({
        externalAddress: '203.0.113.55',
        kind: 'mapped',
        protocol: 'pcp',
      });

      const ownerClient = await Http2SyncClient.connect({
        clientIdentity: ownerIdentity,
        mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
        origin: host.origin,
      });
      try {
        const status = await ownerClient.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.status,
          schema: HostStatusSchema,
        });
        expect(status.body.publicAddress).toBe('203.0.113.55');
      } finally {
        await ownerClient.close();
      }

      // Resetting ownership drops active owners to 0 -> router port is unmapped immediately.
      const reset = host.resetOwnership();
      await host.waitForRemoteAccessSync();
      expect(lifetimes).toEqual([3600, 0]);
      expect(host.publicAddress).toBeNull();
      expect(host.remoteReachability).toEqual({ kind: 'awaiting-owner' });

      // Pairing a new owner opens the router port again.
      const replacementOwner = generateDeviceIdentity({ commonName: 'Owner 2' });
      const rePaired = await pairClientOverHttp2({
        clientIdentity: replacementOwner,
        code: reset.code,
        deviceId: 'owner-2',
        deviceName: 'Owner MacBook 2',
        origin: host.origin,
      });
      expect(rePaired.kind).toBe('paired');
      await host.waitForRemoteAccessSync();
      expect(lifetimes).toEqual([3600, 0, 3600]);
      expect(host.publicAddress).toBe('203.0.113.55');
    } finally {
      await host.close();
    }

    // Closing the host removes the active router port mapping cleanly.
    expect(lifetimes).toEqual([3600, 0, 3600, 0]);

    // Restarting with an existing owner in host.db opens remote access immediately on startup.
    const restartLifetimes: number[] = [];
    const restarted = await startPrismHost({
      announce: false,
      dataDir,
      host: '127.0.0.1',
      port: 0,
      portMapper: makeFakeRouterMapper({
        externalIp: '203.0.113.77',
        lifetimes: restartLifetimes,
        port: 8443,
      }),
      remoteAccess: true,
    });
    try {
      expect(restartLifetimes).toEqual([3600]);
      expect(restarted.publicAddress).toBe('203.0.113.77');
    } finally {
      await restarted.close();
    }
    expect(restartLifetimes).toEqual([3600, 0]);
  });
});
