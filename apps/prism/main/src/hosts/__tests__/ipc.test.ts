import { createHostIpcHandlers, requireRendererSender, type SenderCheckEvent } from '#hosts/ipc';
import type { HostManager } from '#hosts/manager';
import { parseNullableHostPath } from '#hosts/validate';
import {
  HOST_CHANNELS,
  type SavedHost,
  type UpdateHostAddressesInput,
  type WakeHostResult,
} from '@prism/shared';
import { describe, expect, test, vi } from 'vitest';

function makeEvent(
  options: {
    isMainFrame?: boolean;
    url?: string;
  } = {},
): SenderCheckEvent {
  const frame = { url: options.url ?? 'app://app/library' };
  const otherFrame = { url: 'https://evil.example/' };
  return {
    sender: {
      mainFrame: options.isMainFrame === false ? otherFrame : frame,
    },
    senderFrame: frame,
  };
}

function isAppUrl(url: string): boolean {
  return url.startsWith('app://app/');
}

function allowAppSender(event: SenderCheckEvent): void {
  requireRendererSender(event, isAppUrl);
}

function makeStubManager() {
  const savedHost: SavedHost = {
    addresses: { custom: null, local: '192.168.1.20', public: null },
    displayName: 'Home NAS',
    fingerprint: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    hostId: 'host-1',
    hostRole: null,
    lastConnectedMs: null,
    libraryId: null,
    libraryName: null,
    pairedAtMs: 1_700_000_000_000,
    port: 8443,
    role: 'owner',
  };
  const hosts = new Map<string, SavedHost>();
  const wakeHost = vi.fn((hostId: string): Promise<WakeHostResult> => {
    const host = hosts.get(hostId);
    if (!host?.lanMacAddress) {
      return Promise.resolve({ kind: 'unavailable', reason: 'No LAN MAC address saved.' });
    }
    return Promise.resolve({
      kind: 'sent',
      macAddress: host.lanMacAddress,
      targets: ['255.255.255.255'],
    });
  });

  const manager = {
    localDevice: vi.fn(() =>
      Promise.resolve({
        deviceId: 'device-1',
        deviceName: 'Test Mac',
        fingerprint: 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
      }),
    ),
    savedHosts: vi.fn(() => Promise.resolve([...hosts.values()])),
    updateAddresses: vi.fn((input: UpdateHostAddressesInput) => {
      const host = hosts.get(input.hostId);
      if (!host) {
        return Promise.reject(new Error(`Unknown saved host: ${input.hostId}`));
      }
      const updated: SavedHost = {
        ...host,
        addresses: {
          ...host.addresses,
          custom: input.customAddress === undefined ? host.addresses.custom : input.customAddress,
        },
        port: input.port ?? host.port,
      };
      hosts.set(input.hostId, updated);
      return Promise.resolve(updated);
    }),
    wakeHost,
  } as unknown as HostManager;

  return { hosts, manager, savedHost, wakeHost };
}

describe('Host IPC security and Valibot validation', () => {
  test('rejects calls from non-renderer origins, subframes, or missing sender frames', () => {
    expect(() => requireRendererSender(makeEvent(), isAppUrl)).not.toThrow();
    expect(() =>
      requireRendererSender(makeEvent({ url: 'https://evil.example/page' }), isAppUrl),
    ).toThrow(/application window/iu);
    expect(() => requireRendererSender(makeEvent({ isMainFrame: false }), isAppUrl)).toThrow(
      /application window/iu,
    );
    expect(() =>
      requireRendererSender({ sender: { mainFrame: {} }, senderFrame: null }, isAppUrl),
    ).toThrow(/application window/iu);
  });

  test('validates every IPC argument with Valibot before reaching HostManager', async () => {
    const { hosts, manager, savedHost, wakeHost } = makeStubManager();
    const handlers = createHostIpcHandlers(manager, allowAppSender);
    const validEvent = makeEvent();

    // Valid read-only calls work.
    const localDevice = await handlers[HOST_CHANNELS.localDevice](validEvent);
    expect(localDevice).toMatchObject({ deviceId: 'device-1' });
    await expect(handlers[HOST_CHANNELS.savedHosts](validEvent)).resolves.toEqual([]);

    // Origin check blocks untrusted callers on every channel.
    expect(() =>
      handlers[HOST_CHANNELS.savedHosts](makeEvent({ url: 'https://untrusted.test/' })),
    ).toThrow(/application window/iu);

    // Invalid pair payloads are rejected.
    expect(() =>
      handlers[HOST_CHANNELS.pair](validEvent, { address: '127.0.0.1', code: 'ABCD', port: 0 }),
    ).toThrow(/Port must be between 1 and 65535/u);
    expect(() =>
      handlers[HOST_CHANNELS.pair](validEvent, {
        address: '127.0.0.1',
        code: '   ',
        port: 8443,
      }),
    ).toThrow(/pairing code/iu);

    // Invalid role and TTL on openPairingWindow are rejected.
    expect(() =>
      handlers[HOST_CHANNELS.openPairingWindow](validEvent, {
        hostId: 'host-1',
        role: 'superadmin',
      }),
    ).toThrow(/owner, member, or viewer/iu);
    expect(() =>
      handlers[HOST_CHANNELS.openPairingWindow](validEvent, {
        hostId: 'host-1',
        role: 'viewer',
        ttlMs: 100,
      }),
    ).toThrow(/too short/iu);

    // Invalid device rename / role / revoke / browse / library root inputs are rejected.
    expect(() =>
      handlers[HOST_CHANNELS.renameDevice](validEvent, {
        deviceId: 'dev-1',
        hostId: 'host-1',
        name: '   ',
      }),
    ).toThrow(/name/iu);
    expect(() =>
      handlers[HOST_CHANNELS.updateDeviceRole](validEvent, {
        deviceId: '',
        hostId: 'host-1',
        role: 'member',
      }),
    ).toThrow(/device ID/iu);
    expect(parseNullableHostPath(null)).toBeNull();
    expect(parseNullableHostPath('/photos')).toBe('/photos');
    expect(() => handlers[HOST_CHANNELS.browseFolders](validEvent, 'host-1', 123)).toThrow(
      /folder path/iu,
    );
    expect(() =>
      handlers[HOST_CHANNELS.setLibraryRoot](validEvent, { hostId: 'host-1', path: '' }),
    ).toThrow(/folder path/iu);
    expect(() =>
      handlers[HOST_CHANNELS.updateAddresses](validEvent, {
        customAddress: 'photos.example.com',
        hostId: 'host-1',
        port: 70_000,
      }),
    ).toThrow(/Port must be between 1 and 65535/u);

    // Malformed hostnames, URLs with schemes/paths, bad IPs, and invalid ports are rejected.
    const badAddresses = [
      'https://home.asuscomm.com',
      'home.asuscomm.com/admin',
      'user@home.asuscomm.com',
      'home asuscomm.com',
      'home.asuscomm.com\r\nX-Test: 1',
      '999.999.999.999',
      '-bad.example.com',
      'a..b.example.com',
      '2001:db8:::1',
      '[not-ipv6]:8443',
      'home.asuscomm.com:0',
      'home.asuscomm.com:70000',
    ];
    for (const badAddress of badAddresses) {
      expect(() =>
        handlers[HOST_CHANNELS.updateAddresses](validEvent, {
          customAddress: badAddress,
          hostId: 'host-1',
        }),
      ).toThrow(/valid hostname, IPv4, or IPv6/iu);
    }

    // Valid DDNS hostnames, IPv4, IPv6, bracketed IPv6, and explicit ports are accepted and normalized.
    hosts.set('host-1', savedHost);

    await expect(
      handlers[HOST_CHANNELS.updateAddresses](validEvent, {
        customAddress: '  Home.AsusComm.com.  ',
        hostId: 'host-1',
      }),
    ).resolves.toMatchObject({ addresses: { custom: 'home.asuscomm.com' } });

    await expect(
      handlers[HOST_CHANNELS.updateAddresses](validEvent, {
        customAddress: '[2001:DB8::1]',
        hostId: 'host-1',
      }),
    ).resolves.toMatchObject({ addresses: { custom: '2001:db8::1' } });

    await expect(
      handlers[HOST_CHANNELS.updateAddresses](validEvent, {
        customAddress: '[2001:DB8::1]:9443',
        hostId: 'host-1',
      }),
    ).resolves.toMatchObject({ addresses: { custom: '[2001:db8::1]:9443' } });

    await expect(
      handlers[HOST_CHANNELS.updateAddresses](validEvent, {
        customAddress: null,
        hostId: 'host-1',
      }),
    ).resolves.toMatchObject({ addresses: { custom: null } });

    // Wake channel enforces sender validation, hostId validation, and invokes HostManager.wakeHost.
    expect(() =>
      handlers[HOST_CHANNELS.wake](makeEvent({ url: 'https://untrusted.test/' }), 'host-1'),
    ).toThrow(/application window/iu);
    expect(() => handlers[HOST_CHANNELS.wake](validEvent, '   ')).toThrow(/host ID/iu);
    await expect(handlers[HOST_CHANNELS.wake](validEvent, 'host-1')).resolves.toMatchObject({
      kind: 'unavailable',
    });

    hosts.set('host-1', { ...savedHost, lanMacAddress: 'a8:a1:59:11:22:33' });
    await expect(handlers[HOST_CHANNELS.wake](validEvent, 'host-1')).resolves.toEqual({
      kind: 'sent',
      macAddress: 'a8:a1:59:11:22:33',
      targets: ['255.255.255.255'],
    });
    expect(wakeHost).toHaveBeenCalledWith('host-1');
  });
});
