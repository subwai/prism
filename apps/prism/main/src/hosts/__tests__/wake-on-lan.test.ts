import {
  collectWakeBroadcastTargets,
  computeIpv4BroadcastAddress,
  HostWakeSender,
  isUnreachableHostError,
  sendWakeOnLanPacket,
  type WakeUdpSocket,
} from '#hosts/wake-on-lan';
import type { SavedHost } from '@prism/shared';
import { buildWakeOnLanPacket, MAGIC_PACKET_LENGTH, SyncTransportError } from '@prism/sync';
import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

interface SentDatagram {
  address: string;
  packet: Uint8Array;
  port: number;
}

function createFakeUdpSocket(options: { failTargets?: ReadonlySet<string> } = {}): {
  boundPort: () => number | null;
  broadcastEnabled: () => boolean;
  closed: () => boolean;
  sent: SentDatagram[];
  socket: WakeUdpSocket;
} {
  let bound: number | null = null;
  let broadcast = false;
  let isClosed = false;
  const sent: SentDatagram[] = [];

  const socket: WakeUdpSocket = {
    bind: (port, callback) => {
      bound = port;
      callback?.();
    },
    close: (callback) => {
      isClosed = true;
      callback?.();
    },
    off: () => null,
    once: () => null,
    send: (msg, port, address, callback) => {
      if (options.failTargets?.has(address)) {
        callback(new Error(`ENETUNREACH ${address}`));
        return;
      }
      sent.push({ address, packet: new Uint8Array(msg), port });
      callback(null);
    },
    setBroadcast: (flag) => {
      broadcast = flag;
    },
  };

  return {
    boundPort: () => bound,
    broadcastEnabled: () => broadcast,
    closed: () => isClosed,
    sent,
    socket,
  };
}

function makeIpv4(address: string, netmask: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    cidr: `${address}/24`,
    family: 'IPv4',
    internal,
    mac: 'aa:bb:cc:dd:ee:ff',
    netmask,
  };
}

function makeSavedHost(overrides: Partial<SavedHost> = {}): SavedHost {
  return {
    addresses: { custom: null, local: '192.168.1.42', public: null },
    displayName: 'Studio PC',
    fingerprint: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    hostId: 'host-studio',
    hostRole: 'primary',
    lanMacAddress: 'a8:a1:59:11:22:33',
    lastConnectedMs: 1_700_000_000_000,
    libraryId: 'lib-1',
    libraryName: 'Photos',
    pairedAtMs: 1_700_000_000_000,
    port: 8443,
    role: 'owner',
    ...overrides,
  };
}

describe('Wake-on-LAN Magic Packet sender', () => {
  it('computes directed IPv4 subnet broadcast addresses accurately', () => {
    expect(computeIpv4BroadcastAddress('192.168.1.42', '255.255.255.0')).toBe('192.168.1.255');
    expect(computeIpv4BroadcastAddress('10.12.34.56', '255.255.0.0')).toBe('10.12.255.255');
    expect(computeIpv4BroadcastAddress('172.16.5.9', '255.255.240.0')).toBe('172.16.15.255');
    expect(computeIpv4BroadcastAddress('192.168.1.42', '255.255.255.255')).toBeNull();
    expect(computeIpv4BroadcastAddress('not-an-ip', '255.255.255.0')).toBeNull();
  });

  it('collects 255.255.255.255 plus deduplicated non-internal IPv4 subnet broadcasts', () => {
    const targets = collectWakeBroadcastTargets({
      Ethernet: [makeIpv4('192.168.1.10', '255.255.255.0')],
      Loopback: [makeIpv4('127.0.0.1', '255.0.0.0', true)],
      'Wi-Fi': [
        makeIpv4('192.168.1.20', '255.255.255.0'),
        makeIpv4('10.0.4.15', '255.255.0.0'),
        makeIpv4('169.254.1.2', '255.255.0.0'),
      ],
    });

    expect(targets).toEqual(['255.255.255.255', '192.168.1.255', '10.0.255.255']);
  });

  it('sends a 102-byte Magic Packet over UDP port 9 with SO_BROADCAST enabled and closes the socket', async () => {
    const fake = createFakeUdpSocket();
    const expectedPacket = buildWakeOnLanPacket('a8:a1:59:11:22:33');

    const result = await sendWakeOnLanPacket({
      createSocket: () => fake.socket,
      getNetworkInterfaces: () => ({
        Ethernet: [makeIpv4('192.168.1.10', '255.255.255.0')],
      }),
      macAddress: 'A8-A1-59-11-22-33',
    });

    expect(fake.boundPort()).toBe(0);
    expect(fake.broadcastEnabled()).toBe(true);
    expect(fake.closed()).toBe(true);
    expect(result).toEqual({
      macAddress: 'a8:a1:59:11:22:33',
      targets: ['255.255.255.255', '192.168.1.255'],
    });
    expect(fake.sent).toHaveLength(2);
    for (const item of fake.sent) {
      expect(item.port).toBe(9);
      expect(item.packet.byteLength).toBe(MAGIC_PACKET_LENGTH);
      expect(item.packet).toEqual(expectedPacket);
    }
  });

  it('tolerates partial interface send failures and closes the socket even when all targets fail', async () => {
    const partial = createFakeUdpSocket({ failTargets: new Set(['192.168.1.255']) });
    const partialResult = await sendWakeOnLanPacket({
      createSocket: () => partial.socket,
      macAddress: 'a8:a1:59:11:22:33',
      targets: ['255.255.255.255', '192.168.1.255'],
    });
    expect(partialResult.targets).toEqual(['255.255.255.255']);
    expect(partial.closed()).toBe(true);

    const totalFailure = createFakeUdpSocket({ failTargets: new Set(['255.255.255.255']) });
    await expect(
      sendWakeOnLanPacket({
        createSocket: () => totalFailure.socket,
        macAddress: 'a8:a1:59:11:22:33',
        targets: ['255.255.255.255'],
      }),
    ).rejects.toThrow(/ENETUNREACH/u);
    expect(totalFailure.closed()).toBe(true);
  });

  it('rate-limits automatic wake packets on retries and handles missing MAC addresses cleanly', async () => {
    let now = 10_000;
    const sendPacket = vi.fn(({ macAddress }: { macAddress: string }) =>
      Promise.resolve({ macAddress, targets: ['255.255.255.255'] }),
    );
    const sender = new HostWakeSender({
      cooldownMs: 15_000,
      nowMs: () => now,
      sendPacket,
    });

    const host = makeSavedHost();
    expect(sender.maybeWakeOfflineLanHost(host)).toBe(true);
    expect(sendPacket).toHaveBeenCalledTimes(1);

    // Within cooldown, repeated retries do not spam packets.
    now += 5000;
    expect(sender.maybeWakeOfflineLanHost(host)).toBe(false);
    expect(sendPacket).toHaveBeenCalledTimes(1);

    // After cooldown expires, another retry may send a packet.
    now += 15_000;
    expect(sender.maybeWakeOfflineLanHost(host)).toBe(true);
    expect(sendPacket).toHaveBeenCalledTimes(2);

    // Host without a MAC address or without a local LAN address is skipped.
    expect(sender.maybeWakeOfflineLanHost(makeSavedHost({ lanMacAddress: undefined }))).toBe(false);
    expect(
      sender.maybeWakeOfflineLanHost(
        makeSavedHost({ addresses: { custom: 'home.example.com', local: null, public: null } }),
      ),
    ).toBe(false);

    // Explicit wake reports unavailable cleanly when MAC is missing.
    await expect(
      sender.wakeHost(makeSavedHost({ lanMacAddress: undefined })),
    ).resolves.toMatchObject({
      kind: 'unavailable',
    });

    // Explicit wake sends immediately even within cooldown.
    await expect(sender.wakeHost(host)).resolves.toEqual({
      kind: 'sent',
      macAddress: 'a8:a1:59:11:22:33',
      targets: ['255.255.255.255'],
    });
    expect(sendPacket).toHaveBeenCalledTimes(3);
  });

  it('distinguishes unreachable network errors from auth, pin-mismatch, and HTTP responses', () => {
    expect(isUnreachableHostError(new Error('connect ECONNREFUSED'))).toBe(true);
    expect(isUnreachableHostError(new SyncTransportError('timeout', 'Timed out'))).toBe(true);
    expect(isUnreachableHostError(new SyncTransportError('connection-closed', 'Closed'))).toBe(
      true,
    );
    expect(isUnreachableHostError(new SyncTransportError('pin-mismatch', 'Wrong key'))).toBe(false);
    expect(isUnreachableHostError(new SyncTransportError('unauthorized', 'Denied'))).toBe(false);
    expect(isUnreachableHostError(new SyncTransportError('http-error', '500'))).toBe(false);
    expect(isUnreachableHostError(new SyncTransportError('aborted', 'Aborted'))).toBe(false);
  });
});
