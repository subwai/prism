import { createFakeRoleDeps } from '#hosts/roles/__tests__/fake-role-deps';
import { followPrimary, makeHostMirror, updateMirrorPrimaryAddress } from '#hosts/roles/mirrors';
import { expect, test } from 'vitest';

test('makes a host a mirror, with a code from the primary and every address it has', async () => {
  const { deps, mirror, primary, store } = createFakeRoleDeps('/srv/Family Photos');
  await makeHostMirror(deps, {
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
    primaryKey: primary.fingerprint,
    primaryOrigins: [
      `https://127.0.0.1:${primary.port}`,
      `https://photos.example.net:${primary.port}`,
      `https://198.51.100.25:${primary.port}`,
    ],
  });
  expect(primary.pairingWindow?.role).toBe('viewer');
  expect(await store.getSavedHost('mirror')).toMatchObject({
    hostRole: 'mirror',
    libraryId: 'lib-photos-1',
    libraryName: 'Family Photos',
  });
});

test('closes the primary’s pairing window when the host refuses', async () => {
  const { deps, mirror, primary, store } = createFakeRoleDeps('/srv/photos');
  await expect(
    makeHostMirror(deps, {
      hostId: 'mirror',
      isExistingCopy: false,
      location: '/taken',
      primaryHostId: 'primary',
    }),
  ).rejects.toThrow('already a folder');
  expect(mirror.mirrorRequest).toBeNull();
  expect(primary.pairingWindow).toBeNull();
  expect((await store.getSavedHost('mirror'))?.libraryId).toBeNull();
});

test('tells a mirror where its primary is now, with the public address it has just learned', async () => {
  const { deps, mirror, primary } = createFakeRoleDeps('/srv/photos');
  await updateMirrorPrimaryAddress(deps, {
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
  const { deps, mirror } = createFakeRoleDeps('D:\\');
  await makeHostMirror(deps, {
    hostId: 'mirror',
    isExistingCopy: false,
    location: '/disk',
    primaryHostId: 'primary',
  });
  expect(mirror.mirrorRequest).toMatchObject({ folderName: 'Photos' });
});

test('has the old primary follow the new one, with a code from the new one', async () => {
  const { deps, mirror: oldPrimary, primary, store } = createFakeRoleDeps('/srv/photos');
  await followPrimary(deps, { hostId: 'mirror', primaryHostId: 'primary' });

  expect(oldPrimary.followRequest).toMatchObject({
    code: primary.pairingWindow?.formattedCode,
    primaryKey: primary.fingerprint,
  });
  expect((await store.getSavedHost('mirror'))?.hostRole).toBe('mirror');
});
