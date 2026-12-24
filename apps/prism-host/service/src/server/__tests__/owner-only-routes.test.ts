import { createFakeRouteHarness } from '#server/__tests__/fake-route';
import {
  deviceNamePath,
  deviceRevokePath,
  deviceRolePath,
  HOST_API_PATHS,
  HOST_MANAGEMENT_PATHS,
} from '@prism/sync';
import { expect, onTestFinished, test } from 'vitest';

/** Starts a fake host that has a member's and a viewer's device paired. */
function fakeHostWithoutOwner() {
  const harness = createFakeRouteHarness();
  onTestFinished(() => harness.close());
  return {
    harness,
    member: harness.pairDevice({ deviceId: 'dad', role: 'member' }),
    viewer: harness.pairDevice({ deviceId: 'bee', role: 'viewer' }),
  };
}

const OWNER_REQUESTS = [
  ['GET', HOST_MANAGEMENT_PATHS.devices],
  ['PUT', deviceNamePath('mac-1')],
  ['PUT', deviceRolePath('mac-1')],
  ['POST', deviceRevokePath('mac-1')],
  ['POST', HOST_API_PATHS.foldersBrowse],
  ['POST', HOST_MANAGEMENT_PATHS.libraryMirror],
  ['POST', HOST_MANAGEMENT_PATHS.libraryMirrorApproval],
  ['PUT', HOST_MANAGEMENT_PATHS.libraryMirrorKeptDays],
  ['POST', HOST_MANAGEMENT_PATHS.libraryMirrorPrimary],
  ['PUT', HOST_MANAGEMENT_PATHS.libraryMirrorPrimaryAddress],
  ['POST', HOST_MANAGEMENT_PATHS.libraryPrimary],
  ['POST', HOST_MANAGEMENT_PATHS.libraryPrimaryMove],
  ['GET', HOST_MANAGEMENT_PATHS.libraryRoot],
  ['PUT', HOST_MANAGEMENT_PATHS.libraryRoot],
  ['POST', HOST_MANAGEMENT_PATHS.pairingWindow],
  ['DELETE', HOST_MANAGEMENT_PATHS.pairingWindow],
] as const;

test('lists every management route here', () => {
  const listed = new Set<string>(OWNER_REQUESTS.map(([, path]) => path));
  expect(Object.values(HOST_MANAGEMENT_PATHS).filter((path) => !listed.has(path))).toEqual([]);
});

test.for(OWNER_REQUESTS)('refuses %s %s to a member and a viewer', async ([method, path]) => {
  const { harness, member, viewer } = fakeHostWithoutOwner();
  for (const peerFingerprint of [member, viewer]) {
    // No body is sent, so a route that read it before checking who asks would answer 400.
    expect(await harness.call({ method, path, peerFingerprint })).toMatchObject({
      error: 'Owner permissions are required for this action.',
      status: 403,
    });
  }
});

test('tells a viewer how a mirror is doing, which needs no owner', async () => {
  const { harness, viewer } = fakeHostWithoutOwner();
  expect(
    await harness.call({
      method: 'GET',
      path: HOST_MANAGEMENT_PATHS.libraryMirror,
      peerFingerprint: viewer,
    }),
  ).toMatchObject({ error: 'This host isn’t a mirror.', status: 409 });
});
