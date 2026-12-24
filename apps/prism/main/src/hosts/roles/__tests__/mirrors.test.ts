import { pairWithTwoHosts } from '#hosts/__tests__/pair-with-two-hosts';
import { followPrimary, makeHostMirror, updateMirrorPrimaryAddress } from '#hosts/roles/mirrors';
import { expect, test } from 'vitest';

test('makes a host a mirror, with a code from the primary and every address it has', async () => {
  const { manager, mirror, primary } = await pairWithTwoHosts('/srv/Family Photos');
  await makeHostMirror(manager.apiDeps(), {
    hostId: 'mirror',
    isExistingCopy: false,
    location: '/disk',
    primaryHostId: 'primary',
  });

  expect(mirror.mirrorRequest).toEqual({
    code: primary.pairingWindow?.formattedCode,
    folderName: 'Family Photos',
    isExistingCopy: false,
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
  // Opening the library from the primary now brings the mirror along, to read from without it.
  const { otherHosts } = await manager.getLaunchInfo('primary');
  expect(otherHosts.map(({ hostId }) => hostId)).toEqual(['mirror']);
});

test('closes the primary’s pairing window when the host refuses', async () => {
  const { manager, mirror, primary } = await pairWithTwoHosts('/srv/photos');
  await expect(
    makeHostMirror(manager.apiDeps(), {
      hostId: 'mirror',
      isExistingCopy: false,
      location: '/taken',
      primaryHostId: 'primary',
    }),
  ).rejects.toThrow('already a folder');
  expect(mirror.mirrorRequest).toBeNull();
  expect(primary.pairingWindow).toBeNull();
  expect((await manager.store.getSavedHost('mirror'))?.libraryId).toBeNull();
  expect((await manager.getLaunchInfo('primary')).otherHosts).toEqual([]);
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
    isExistingCopy: false,
    location: '/disk',
    primaryHostId: 'primary',
  });
  expect(mirror.mirrorRequest).toMatchObject({ folderName: 'Photos' });
});

test('has the old primary follow the new one, with a code from the new one', async () => {
  const { manager, mirror: oldPrimary, primary } = await pairWithTwoHosts('/srv/photos');
  await followPrimary(manager.apiDeps(), { hostId: 'mirror', primaryHostId: 'primary' });

  expect(oldPrimary.followRequest).toMatchObject({
    code: primary.pairingWindow?.formattedCode,
    primaryKey: primary.identity.fingerprint,
  });
  expect((await manager.store.getSavedHost('mirror'))?.hostRole).toBe('mirror');
});
