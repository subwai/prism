import { type FakeHost, startFakeHost } from '#hosts/__tests__/fake-host-server';
import { HostManager } from '#hosts/manager';
import { makeHostMirror, updateMirrorPrimaryAddress } from '#hosts/mirrors';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

/** This Mac, an owner of a primary whose library is at `libraryPath` and of a second host. */
async function pairWithTwoHosts(libraryPath: string) {
  const dir = await mkdtemp(path.join(tmpdir(), 'prism-mirrors-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  const manager = new HostManager({ dataDirectory: dir, prismVersion: '0.20.2' });
  onTestFinished(() => manager.close());
  const pair = (host: FakeHost) =>
    manager.pair({
      address: '127.0.0.1',
      code: host.pairingWindow?.formattedCode ?? '',
      port: host.port,
    });
  const primary = await startFakeHost({ hostId: 'primary', publicAddress: '198.51.100.25' });
  const mirror = await startFakeHost({ hostId: 'mirror' });
  await pair(primary);
  await pair(mirror);
  await manager.setLibraryRoot({ hostId: 'primary', path: libraryPath });
  await manager.updateAddresses({ customAddress: 'photos.example.net', hostId: 'primary' });
  return { manager, mirror, primary };
}

test('makes a host a mirror, with a code from the primary and every address it has', async () => {
  const { manager, mirror, primary } = await pairWithTwoHosts('/srv/Family Photos');
  await makeHostMirror(manager.apiDeps(), {
    hostId: 'mirror',
    location: '/disk',
    primaryHostId: 'primary',
  });

  expect(mirror.mirrorRequest).toEqual({
    code: primary.pairingWindow?.formattedCode,
    folderName: 'Family Photos',
    location: '/disk',
    primaryKey: primary.identity.fingerprint,
    primaryOrigins: [
      `https://127.0.0.1:${primary.port}`,
      `https://photos.example.net:${primary.port}`,
      `https://198.51.100.25:${primary.port}`,
    ],
  });
  expect(primary.pairingWindow?.role).toBe('viewer');
  expect(await manager.store.getSavedHost('mirror')).toMatchObject({
    hostRole: 'mirror',
    libraryId: 'lib-photos-1',
    libraryName: 'Family Photos',
  });
});

test('closes the primary’s pairing window when the host refuses', async () => {
  const { manager, mirror, primary } = await pairWithTwoHosts('/srv/photos');
  await expect(
    makeHostMirror(manager.apiDeps(), {
      hostId: 'mirror',
      location: '/taken',
      primaryHostId: 'primary',
    }),
  ).rejects.toThrow('already a folder');
  expect(mirror.mirrorRequest).toBeNull();
  expect(primary.pairingWindow).toBeNull();
  expect((await manager.store.getSavedHost('mirror'))?.libraryId).toBeNull();
});

test('tells a mirror where its primary is now, with the public address it has just learned', async () => {
  const { manager, mirror, primary } = await pairWithTwoHosts('/srv/photos');
  await updateMirrorPrimaryAddress(manager.apiDeps(), {
    hostId: 'mirror',
    primaryHostId: 'primary',
  });
  expect(mirror.newPrimaryOrigins).toEqual([
    `https://127.0.0.1:${primary.port}`,
    `https://photos.example.net:${primary.port}`,
    `https://198.51.100.25:${primary.port}`,
  ]);
});

test('calls the copy “Photos” when the library is a whole drive', async () => {
  const { manager, mirror } = await pairWithTwoHosts('D:\\');
  await makeHostMirror(manager.apiDeps(), {
    hostId: 'mirror',
    location: '/disk',
    primaryHostId: 'primary',
  });
  expect(mirror.mirrorRequest).toMatchObject({ folderName: 'Photos' });
});
