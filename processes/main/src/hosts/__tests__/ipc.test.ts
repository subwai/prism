import { createHostIpcHandlers, requireRendererSender, type SenderCheckEvent } from '#hosts/ipc';
import { HostManager } from '#hosts/manager';
import { HOST_CHANNELS } from '@prism/shared';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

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
    const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-ipc-'));
    onTestFinished(() => rm(dir, { force: true, recursive: true }));

    const manager = new HostManager({ dataDirectory: dir, prismVersion: '0.20.2' });
    onTestFinished(() => manager.close());

    const handlers = createHostIpcHandlers(manager, allowAppSender);
    const validEvent = makeEvent();

    // Valid read-only calls work.
    const localDevice = await handlers[HOST_CHANNELS.localDevice](validEvent);
    expect(localDevice).toMatchObject({ deviceId: expect.any(String) });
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
  });
});
