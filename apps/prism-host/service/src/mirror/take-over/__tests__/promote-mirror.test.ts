import { loadOrCreateHostIdentity } from '#auth/identity';
import { readNewestPrimaryRecord } from '#auth/primary-records';
import {
  type FakeFile,
  FakePrimary,
  LIBRARY_ID,
  owner,
  OWNERS,
} from '#mirror/__tests__/fake-primary';
import {
  checkOnce,
  makeTestMirror,
  MIRROR_KEY,
  readKeptFiles,
  readLibrary,
} from '#mirror/__tests__/test-mirror';
import type { Mirror } from '#mirror/mirror';
import type { MirrorProblem } from '#mirror/mirror-problem';
import { readMirrorStatus } from '#mirror/mirror-status';
import { promoteMirror } from '#mirror/take-over/promote-mirror';
import { signOwnersPromotionRecord } from '#operations/__tests__/test-operations';
import { updateHostRole } from '#repositories/host-identity';
import { findMirrorProgress } from '#repositories/mirror-progress';
import { findMirrorSource, saveMirrorSource } from '#repositories/mirror-source';
import { countMissingFiles } from '#repositories/missing-files';
import { findOperationLogHead } from '#repositories/operation-log-head';
import type { SignedPrimaryRecord } from '@prism/sync';
import { expect, test } from 'vitest';

const BEACH: FakeFile = { content: 'a photo of a beach', modifiedTimeMs: 1_700_000_000_123 };
const FOREST: FakeFile = { content: 'a photo of a forest', modifiedTimeMs: 1_700_000_100_000 };
const LAKE: FakeFile = { content: 'a photo of a lake', modifiedTimeMs: 1_700_000_200_000 };
const UNREACHABLE: MirrorProblem = { kind: 'unreachable', message: 'Nothing answers.' };

const roleOf = (mirror: Mirror) => loadOrCreateHostIdentity(mirror.db).role;

/** The record by which the owner makes `hostKey` the primary in place of `primary`. */
function promotionOf(primary: FakePrimary, hostKey: string): SignedPrimaryRecord {
  const previous = primary.records.at(-1);
  if (!previous) {
    throw new Error('The primary has no record.');
  }
  return signOwnersPromotionRecord({ continuesAfter: primary.logEnd, hostKey, owner, previous });
}

/** A mirror that copied one photo of its primary, and knows of another it couldn't copy. */
async function makeMirrorLackingFile() {
  const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
  loadOrCreateHostIdentity(mirror.db);
  updateHostRole(mirror.db, 'mirror');
  saveMirrorSource(mirror.db, { hostKey: primary.peerFingerprint, origin: 'https://127.0.0.1:1' });
  primary.addFile('beach.jpg', BEACH);
  await checkOnce(mirror, primary);
  primary.addFile('Trips/forest.jpg', FOREST);
  primary.failingPaths.set('Trips/forest.jpg', 503);
  await checkOnce(mirror, primary);
  return { mirror, primary };
}

function promote(mirror: Mirror, signedRecord: SignedPrimaryRecord, problem = UNREACHABLE) {
  const [signer = { deviceId: '', publicKeyFingerprint: '' }] = OWNERS;
  return promoteMirror(mirror.db, {
    hostKey: MIRROR_KEY,
    libraryId: LIBRARY_ID,
    problem,
    signedRecord,
    signer,
  });
}

test('names what the mirror lacks, and makes it the primary with a log in a new epoch', async () => {
  const { mirror, primary } = await makeMirrorLackingFile();
  expect(readMirrorStatus(mirror.db, UNREACHABLE)).toMatchObject({
    caughtUpAtMs: mirror.nowMs(),
    firstMissingFiles: ['Trips/forest.jpg'],
    missingFiles: 1,
  });

  expect(promote(mirror, promotionOf(primary, MIRROR_KEY))).toEqual({ kind: 'promoted' });
  expect(roleOf(mirror)).toBe('primary');
  expect(readNewestPrimaryRecord(mirror.db)).toMatchObject({
    epoch: 2,
    primaryHostKey: MIRROR_KEY,
    primaryNumber: 2,
  });
  expect(findOperationLogHead(mirror.db)).toMatchObject({
    lastHash: primary.logEnd?.hash,
    lastSequence: 2,
  });
  expect(countMissingFiles(mirror.db)).toBe(0);
  // It still has to tell the old primary, should that come back.
  expect(findMirrorSource(mirror.db)?.hostKey).toBe(primary.peerFingerprint);
});

test('stays a mirror while it reaches the primary, or when the record doesn’t fit', async () => {
  const { mirror, primary } = await makeMirrorLackingFile();
  const record = promotionOf(primary, MIRROR_KEY);
  const [signer = { deviceId: '', publicKeyFingerprint: '' }] = OWNERS;
  const options = { hostKey: MIRROR_KEY, libraryId: LIBRARY_ID, signedRecord: record, signer };
  expect(promoteMirror(mirror.db, { ...options, problem: null })).toMatchObject({
    kind: 'refused',
  });
  expect(promote(mirror, record, { kind: 'folder-missing' })).toMatchObject({ kind: 'refused' });
  expect(promote(mirror, promotionOf(primary, primary.peerFingerprint))).toMatchObject({
    kind: 'bad-record',
  });
  // Signed before the mirror applied its last entry.
  primary.addFile('lake.jpg', LAKE);
  await checkOnce(mirror, primary);
  expect(promote(mirror, record)).toMatchObject({ kind: 'refused' });
  expect(roleOf(mirror)).toBe('mirror');
});

test('another mirror that got further than the promoted one matches it, keeping what it had', async () => {
  const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
  const promoted = new FakePrimary();
  promoted.peerFingerprint = MIRROR_KEY;
  for (const host of [primary, promoted]) {
    host.addFile('beach.jpg', BEACH);
  }
  promoted.records = [...primary.records, promotionOf(primary, MIRROR_KEY)];
  promoted.epoch = 2;
  primary.addFile('forest.jpg', FOREST);
  await checkOnce(mirror, primary);

  promoted.addFile('lake.jpg', LAKE);
  expect(await checkOnce(mirror, promoted)).toBeNull();
  expect(await readLibrary(mirror)).toEqual({
    'beach.jpg': BEACH.content,
    'lake.jpg': LAKE.content,
  });
  expect(await readKeptFiles(mirror)).toEqual({ 'forest.jpg': FOREST.content });
  expect(findMirrorProgress(mirror.db).lastApplied).toMatchObject({ epoch: 2, sequence: 2 });
});
