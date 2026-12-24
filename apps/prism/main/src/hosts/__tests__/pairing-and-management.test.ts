import { startFakeHost } from '#hosts/__tests__/fake-host-server';
import { HostManager } from '#hosts/manager';
import { fingerprintsEqual, generateDeviceIdentity } from '@prism/sync';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

async function createManager(): Promise<HostManager> {
  const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-mgr-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  const manager = new HostManager({
    connectTimeoutMs: 3000,
    dataDirectory: dir,
    prismVersion: '0.20.2',
    requestTimeoutMs: 3000,
  });
  onTestFinished(() => manager.close());
  return manager;
}

describe('PAKE pairing, connection pool, and host management', () => {
  test('pairs end-to-end with PAKE, reuses one pinned HTTP/2 connection, and runs host management calls', async () => {
    const fakeHost = await startFakeHost({
      lanMacAddress: 'A8-A1-59-11-22-33',
      publicAddress: '198.51.100.25',
    });
    const manager = await createManager();

    const pairResult = await manager.pair({
      address: '127.0.0.1',
      code: fakeHost.pairingWindow?.formattedCode ?? '',
      deviceName: 'Adam MacBook',
      port: fakeHost.port,
    });

    expect(pairResult.kind).toBe('paired');
    if (pairResult.kind !== 'paired') {
      return;
    }
    expect(pairResult.host.hostId).toBe('host-test-1');
    expect(fingerprintsEqual(pairResult.host.fingerprint, fakeHost.identity.fingerprint)).toBe(
      true,
    );
    expect(pairResult.host.role).toBe('owner');

    // First management call opens a pinned HTTP/2 connection and learns the host's public IP.
    const status = await manager.getStatus('host-test-1');
    expect(status).toMatchObject({
      kind: 'online',
      status: { hostId: 'host-test-1', publicAddress: '198.51.100.25' },
    });
    expect(manager.pool.hasActiveConnection('host-test-1')).toBe(true);

    const firstClient = await manager.pool.getClient('host-test-1');
    const savedAfterStatus = await manager.store.getSavedHost('host-test-1');
    expect(savedAfterStatus?.addresses.public).toBe('198.51.100.25');
    expect(savedAfterStatus?.lanMacAddress).toBe('a8:a1:59:11:22:33');

    // Browse host disk folders and set library root over the SAME pooled connection.
    const rootListing = await manager.browseFolders('host-test-1', null);
    expect(rootListing.entries[0]?.path).toBe('/srv/photos');

    const setRoot = await manager.setLibraryRoot({
      hostId: 'host-test-1',
      path: '/srv/photos',
    });
    expect(setRoot).toEqual({
      hostId: 'host-test-1',
      libraryId: 'lib-photos-1',
      libraryName: 'photos',
    });
    expect((await manager.store.getSavedHost('host-test-1'))?.libraryId).toBe('lib-photos-1');

    // Open and close a pairing window for a second device.
    const windowInfo = await manager.openPairingWindow({
      hostId: 'host-test-1',
      role: 'viewer',
      ttlMs: 60_000,
    });
    expect(windowInfo.role).toBe('viewer');
    expect(windowInfo.code).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/u);
    await manager.closePairingWindow('host-test-1');
    expect(fakeHost.pairingWindow).toBeNull();

    // List, rename, change role, and revoke paired devices.
    const devices = await manager.listDevices('host-test-1');
    expect(devices).toHaveLength(1);
    const localDevice = await manager.localDevice();

    const renamed = await manager.renameDevice({
      deviceId: localDevice.deviceId,
      hostId: 'host-test-1',
      name: 'Studio MacBook Pro',
    });
    expect(renamed.name).toBe('Studio MacBook Pro');

    const updatedRole = await manager.updateDeviceRole({
      deviceId: localDevice.deviceId,
      hostId: 'host-test-1',
      role: 'member',
    });
    expect(updatedRole.role).toBe('member');
    // The host's status says the role this Mac has now, so Library Hosts and the next opening do too.
    await manager.getStatus('host-test-1');
    await expect(manager.store.getSavedHost('host-test-1')).resolves.toMatchObject({
      role: 'member',
    });
    // An older host doesn't say this Mac's role, and the one Prism knows stays.
    await manager.rememberRoles('host-test-1', { hostRole: 'primary' });
    await expect(manager.store.getSavedHost('host-test-1')).resolves.toMatchObject({
      hostRole: 'primary',
      role: 'member',
    });
    await manager.rememberRoles('host-test-1', { deviceRole: 'viewer', hostRole: 'primary' });
    await expect(manager.store.getSavedHost('host-test-1')).resolves.toMatchObject({
      role: 'viewer',
    });

    // Confirm every call reused the exact same HTTP/2 connection instance.
    expect(await manager.pool.getClient('host-test-1')).toBe(firstClient);

    // Revoking this device immediately stops its key from being authorized.
    await manager.revokeDevice({
      deviceId: localDevice.deviceId,
      hostId: 'host-test-1',
    });
    await expect(manager.getStatus('host-test-1')).resolves.toEqual({ kind: 'not-paired' });
  });

  test('rejects bad pairing code before /pairing/finish and saves nothing', async () => {
    const fakeHost = await startFakeHost();
    const manager = await createManager();

    const result = await manager.pair({
      address: '127.0.0.1',
      code: 'WRONG-CODE',
      port: fakeHost.port,
    });

    expect(result.kind).toBe('failed');
    expect(fakeHost.finishCalls).toBe(0);
    await expect(manager.savedHosts()).resolves.toEqual([]);
  });

  test('rejects a host whose reported fingerprint disagrees with its TLS certificate', async () => {
    const fakeHost = await startFakeHost({ lieAboutFingerprint: true });
    const manager = await createManager();

    const result = await manager.pair({
      address: '127.0.0.1',
      code: fakeHost.pairingWindow?.formattedCode ?? '',
      port: fakeHost.port,
    });

    expect(result.kind).toBe('failed');
    expect(fakeHost.finishCalls).toBe(0);
    await expect(manager.savedHosts()).resolves.toEqual([]);
  });

  test('rejects pairing when the host requires a newer API version', async () => {
    const fakeHost = await startFakeHost({ apiVersions: [99] });
    const manager = await createManager();

    const result = await manager.pair({
      address: '127.0.0.1',
      code: fakeHost.pairingWindow?.formattedCode ?? '',
      port: fakeHost.port,
    });

    expect(result.kind).toBe('failed');
    if (result.kind === 'failed') {
      expect(result.error).toMatch(/Update Prism/iu);
    }
    await expect(manager.savedHosts()).resolves.toEqual([]);
  });

  test('connects using pinned public key even when the host certificate is expired, and rejects key mismatch', async () => {
    const expiredIdentity = generateDeviceIdentity({
      commonName: 'expired-host',
      notAfter: new Date(Date.now() - 24 * 60 * 60 * 1000),
      notBefore: new Date(Date.now() - 48 * 60 * 60 * 1000),
    });
    const fakeHost = await startFakeHost({ identity: expiredIdentity });
    const manager = await createManager();

    const paired = await manager.pair({
      address: '127.0.0.1',
      code: fakeHost.pairingWindow?.formattedCode ?? '',
      port: fakeHost.port,
    });
    expect(paired.kind).toBe('paired');

    // Pinned mTLS ignores certificate expiry dates so paired devices are never locked out.
    const status = await manager.getStatus('host-test-1');
    expect(status).toMatchObject({ kind: 'online', status: { hostId: 'host-test-1' } });

    // Now point the saved host at an impostor server with a different key.
    const impostorHost = await startFakeHost({ hostId: 'impostor' });
    await manager.updateAddresses({
      customAddress: null,
      hostId: 'host-test-1',
      port: impostorHost.port,
    });

    await expect(manager.getStatus('host-test-1')).resolves.toEqual({ kind: 'different-host' });
  });

  test('sends a rate-limited best-effort WoL packet when retrying an offline LAN host', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-wol-retry-'));
    onTestFinished(() => rm(dir, { force: true, recursive: true }));

    let now = 50_000;
    const sendPacket = vi.fn(({ macAddress }: { macAddress: string }) =>
      Promise.resolve({ macAddress, targets: ['255.255.255.255'] }),
    );
    const manager = new HostManager({
      connectTimeoutMs: 500,
      dataDirectory: dir,
      prismVersion: '0.20.2',
      requestTimeoutMs: 500,
      wake: { cooldownMs: 15_000, nowMs: () => now, sendPacket },
    });
    onTestFinished(() => manager.close());

    const fakeHost = await startFakeHost({ lanMacAddress: 'a8:a1:59:aa:bb:cc' });
    const paired = await manager.pair({
      address: '127.0.0.1',
      code: fakeHost.pairingWindow?.formattedCode ?? '',
      port: fakeHost.port,
    });
    expect(paired.kind).toBe('paired');
    expect((await manager.store.getSavedHost('host-test-1'))?.lanMacAddress).toBe(
      'a8:a1:59:aa:bb:cc',
    );

    // Shut down the fake host so the next status retry fails with connection refused.
    await manager.pool.closeHost('host-test-1');
    await fakeHost.server.close();

    await expect(manager.getStatus('host-test-1')).resolves.toMatchObject({ kind: 'unreachable' });
    await expect.poll(() => sendPacket.mock.calls.length).toBe(1);
    expect(sendPacket).toHaveBeenCalledWith({ macAddress: 'a8:a1:59:aa:bb:cc' });

    // Immediate retry within cooldown does not spam another Magic Packet.
    now += 2000;
    await expect(manager.getStatus('host-test-1')).resolves.toMatchObject({ kind: 'unreachable' });
    expect(sendPacket).toHaveBeenCalledTimes(1);

    // Retrying after cooldown sends one more packet.
    now += 20_000;
    await expect(manager.getStatus('host-test-1')).resolves.toMatchObject({ kind: 'unreachable' });
    await expect.poll(() => sendPacket.mock.calls.length).toBe(2);
  });
});
