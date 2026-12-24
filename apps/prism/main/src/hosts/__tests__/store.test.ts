import { HostStore } from '#hosts/store';
import { defaultDeviceName } from '#hosts/store-files';
import type { SavedHost } from '@prism/shared';
import { generateDeviceIdentity } from '@prism/sync';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

const TEST_IDENTITY = generateDeviceIdentity({ commonName: 'prism-store-test' });
const reuseIdentity = () => TEST_IDENTITY;

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-store-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

function makeSavedHost(overrides: Partial<SavedHost> = {}): SavedHost {
  return {
    addresses: { custom: null, local: '192.168.1.20', public: null },
    displayName: 'Home NAS',
    fingerprint: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    hostId: 'host-1',
    hostRole: null,
    lastConnectedMs: 1_700_000_000_000,
    libraryId: 'lib-1',
    libraryName: 'Family Photos',
    pairedAtMs: 1_700_000_000_000,
    port: 8443,
    role: 'owner',
    ...overrides,
  };
}

describe('HostStore', () => {
  test('generates, persists, and reloads the client TLS identity with private permissions', async () => {
    const dir = await createTempDir();
    const store1 = new HostStore(dir, { generateIdentity: reuseIdentity });
    const created = await store1.getOrCreateIdentity();

    expect(created.fingerprint).toMatch(/^sha256:[a-f\d]{64}$/u);
    expect(created.certificatePem).toContain('BEGIN CERTIFICATE');
    expect(created.privateKeyPem).toContain('BEGIN PRIVATE KEY');

    if (process.platform !== 'win32') {
      const info = await stat(path.join(dir, 'device-identity.json'));
      // oxlint-disable-next-line no-bitwise -- POSIX mode bits mask permission flags.
      expect(info.mode & 0o777).toBe(0o600);
    }

    const store2 = new HostStore(dir, { generateIdentity: reuseIdentity });
    const reloaded = await store2.getOrCreateIdentity();
    expect(reloaded).toEqual(created);
  });

  test('names a development build "(dev)" so a host lists it apart from the installed app', () => {
    const installedName = defaultDeviceName({ isDevelopmentBuild: false });
    const developmentName = defaultDeviceName({ isDevelopmentBuild: true });

    expect(developmentName).toBe(`${installedName} (dev)`);
  });

  test('rejects a tampered device identity whose certificate does not match its fingerprint', async () => {
    const dir = await createTempDir();
    const store = new HostStore(dir, { generateIdentity: reuseIdentity });
    const identity = await store.getOrCreateIdentity();

    await writeFile(
      path.join(dir, 'device-identity.json'),
      JSON.stringify({
        ...identity,
        fingerprint: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      }),
      'utf8',
    );

    const freshStore = new HostStore(dir, { generateIdentity: reuseIdentity });
    await expect(freshStore.getOrCreateIdentity()).rejects.toThrow(
      /certificate does not match its fingerprint/iu,
    );
  });

  test('persists, updates, and removes saved hosts atomically with serialized writes', async () => {
    const dir = await createTempDir();
    const store = new HostStore(dir, { generateIdentity: reuseIdentity });
    const updates: SavedHost[][] = [];
    store.onSavedHostsChange((hosts) => updates.push(hosts));

    const host1 = makeSavedHost({ hostId: 'host-1' });
    const host2 = makeSavedHost({ displayName: 'Cloud Mirror', hostId: 'host-2', role: 'viewer' });

    await Promise.all([store.upsertSavedHost(host1), store.upsertSavedHost(host2)]);
    await store.updateHostAddresses('host-1', {
      custom: 'photos.example.com',
      public: '203.0.113.10',
    });

    const files = await readdir(dir);
    expect(files.filter((name) => name.endsWith('.tmp'))).toEqual([]);

    const reloaded = new HostStore(dir, { generateIdentity: reuseIdentity });
    const saved = await reloaded.listSavedHosts();
    expect(saved).toHaveLength(2);
    expect(saved.find((host) => host.hostId === 'host-1')?.addresses).toEqual({
      custom: 'photos.example.com',
      local: '192.168.1.20',
      public: '203.0.113.10',
    });

    await expect(reloaded.removeSavedHost('host-2')).resolves.toBe(true);
    await expect(reloaded.listSavedHosts()).resolves.toHaveLength(1);
    expect(updates.length).toBeGreaterThanOrEqual(3);
  });

  test('throws clearly instead of silently wiping a corrupt saved-hosts file', async () => {
    const dir = await createTempDir();
    const filePath = path.join(dir, 'saved-hosts.json');
    await writeFile(filePath, '{not-valid-json', 'utf8');

    const store = new HostStore(dir, { generateIdentity: reuseIdentity });
    await expect(store.listSavedHosts()).rejects.toThrow(/saved-hosts\.json/iu);
    await expect(readFile(filePath, 'utf8')).resolves.toBe('{not-valid-json');
  });

  test('loads legacy saved-hosts files without lanMacAddress and validates MACs on read/write', async () => {
    const dir = await createTempDir();
    const legacyHost = makeSavedHost({ hostId: 'legacy-host' });
    await writeFile(
      path.join(dir, 'saved-hosts.json'),
      JSON.stringify({ hosts: [legacyHost], version: 1 }),
      'utf8',
    );

    const store = new HostStore(dir, { generateIdentity: reuseIdentity });
    const loaded = await store.getSavedHost('legacy-host');
    expect(loaded?.lanMacAddress).toBeUndefined();

    // Updating metadata normalizes and persists a valid MAC address, while keeping it on null.
    const updated = await store.updateHostMetadata('legacy-host', {
      lanMacAddress: 'A8-A1-59-11-22-33',
    });
    expect(updated?.lanMacAddress).toBe('a8:a1:59:11:22:33');
    const kept = await store.updateHostMetadata('legacy-host', { lanMacAddress: null });
    expect(kept?.lanMacAddress).toBe('a8:a1:59:11:22:33');

    const reloaded = new HostStore(dir, { generateIdentity: reuseIdentity });
    expect((await reloaded.getSavedHost('legacy-host'))?.lanMacAddress).toBe('a8:a1:59:11:22:33');

    // Invalid MACs are rejected on write.
    expect(() =>
      store.updateHostMetadata('legacy-host', { lanMacAddress: '00:00:00:00:00:00' }),
    ).toThrow(/Invalid LAN MAC address/u);
    expect(() =>
      store.upsertSavedHost(makeSavedHost({ hostId: 'bad-mac', lanMacAddress: 'not-a-mac' })),
    ).toThrow(/Invalid LAN MAC address/u);
  });
});
