import { pairWithTwoHosts } from '#hosts/__tests__/pair-with-two-hosts';
import { movePrimary } from '#hosts/roles/move-primary';
import { promoteMirror } from '#hosts/roles/promote-mirror';
import { getRecordSigner } from '#hosts/roles/record-signer';
import { type DeviceRole, PrimaryRecordSchema, signFirstPrimaryRecord } from '@prism/sync';
import { parse } from 'valibot';
import { expect, test } from 'vitest';

const LAST_APPLIED = { hash: `sha256:${'e'.repeat(64)}`, sequence: 41 };
const MOVE = { hostId: 'mirror', primaryHostId: 'primary' };

/** This Mac, an owner of a primary and paired with the mirror that has a copy of every file. */
async function pairWithPrimaryAndMirror(mirrorRole?: DeviceRole) {
  const { manager, mirror, primary } = await pairWithTwoHosts('/srv/photos', mirrorRole);
  const deps = manager.apiDeps();
  const first = signFirstPrimaryRecord({
    confirmedAtMs: 1,
    hostKey: primary.identity.fingerprint,
    libraryId: 'lib-photos-1',
    signer: await getRecordSigner(deps.store),
  });
  primary.hostRole = 'primary';
  primary.primaryRecords.push(first);
  mirror.hostRole = 'mirror';
  mirror.mirrorStatus = {
    caughtUpAtMs: 1_700_000_000_000,
    firstMissingFiles: [],
    hasCompared: true,
    keptDays: 30,
    lastApplied: LAST_APPLIED,
    missingFiles: 0,
    primaryKey: primary.identity.fingerprint,
    problem: null,
  };
  return { deps, manager, mirror, primary };
}

test('has the primary stop after the last change the mirror has, and remembers both roles', async () => {
  const { deps, manager, mirror, primary } = await pairWithPrimaryAndMirror();
  const push = primary.primaryRecords.push.bind(primary.primaryRecords);
  primary.primaryRecords.push = (record) => {
    // The mirror finds the record on its next check, and takes over.
    mirror.hostRole = 'primary';
    return push(record);
  };
  await movePrimary(deps, MOVE);

  const record = parse(
    PrimaryRecordSchema,
    JSON.parse(primary.primaryRecords.at(-1)?.recordText ?? ''),
  );
  expect(record).toMatchObject({
    continuesAfter: LAST_APPLIED,
    primaryHostKey: mirror.identity.fingerprint,
    primaryNumber: 2,
    reason: 'handover',
  });
  expect((await manager.store.getSavedHost('primary'))?.hostRole).toBe('read-only');
  expect((await manager.store.getSavedHost('mirror'))?.hostRole).toBe('primary');
});

test('leaves the primary alone while the mirror lacks files', async () => {
  const { deps, mirror, primary } = await pairWithPrimaryAndMirror();
  mirror.mirrorStatus = { ...mirror.mirrorStatus, missingFiles: 3 };
  await expect(movePrimary(deps, MOVE)).rejects.toThrow('doesn’t have the whole library yet');
  expect(primary.hostRole).toBe('primary');
});

test('leaves the primary alone when this Mac isn’t an owner of the mirror', async () => {
  const { deps, primary } = await pairWithPrimaryAndMirror('member');
  await expect(movePrimary(deps, MOVE)).rejects.toThrow('Only an owner can do this');
  expect(primary.hostRole).toBe('primary');
});

test('says so when the mirror hasn’t taken over in time', async () => {
  const { deps, primary } = await pairWithPrimaryAndMirror();
  await expect(movePrimary(deps, MOVE, 1)).rejects.toThrow('hasn’t taken over yet');
  expect(primary.hostRole).toBe('read-only');
});

test('replaces a primary that is gone, with a record in a new epoch', async () => {
  const { deps, manager, mirror, primary } = await pairWithPrimaryAndMirror();
  mirror.primaryRecords.push(...primary.primaryRecords);
  await expect(promoteMirror(deps, MOVE)).rejects.toThrow('still answers this Mac');
  expect(mirror.hostRole).toBe('mirror');

  await primary.server.close();
  // Leaves only the address on this computer, where a closed port answers at once.
  await deps.store.updateHostAddresses('primary', { custom: null, public: null });
  await promoteMirror(deps, MOVE);
  const record = parse(
    PrimaryRecordSchema,
    JSON.parse(mirror.primaryRecords.at(-1)?.recordText ?? ''),
  );
  expect(record).toMatchObject({
    continuesAfter: LAST_APPLIED,
    epoch: 2,
    primaryHostKey: mirror.identity.fingerprint,
    reason: 'emergency-promotion',
  });
  expect((await manager.store.getSavedHost('primary'))?.hostRole).toBe('read-only');
  expect((await manager.store.getSavedHost('mirror'))?.hostRole).toBe('primary');
});
