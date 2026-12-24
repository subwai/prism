import { keepReceivedPrimaryRecords, readNewestPrimaryRecord } from '#auth/primary-records';
import { closeHostDatabase, openHostDatabase } from '#database/open';
import {
  type FakeFile,
  FakePrimary,
  LIBRARY_ID,
  owner,
  OWNERS,
} from '#mirror/__tests__/fake-primary';
import { MIRROR_KEY, NOW_MS } from '#mirror/__tests__/test-mirror';
import type { MirrorProblem } from '#mirror/mirror-problem';
import { readMirrorStatus } from '#mirror/mirror-status';
import { promoteMirror } from '#mirror/take-over/promote-mirror';
import { signOwnersPromotionRecord } from '#operations/__tests__/test-operations';
import { insertHostIdentity, readHostIdentity } from '#repositories/host-identity';
import {
  saveCaughtUpTime,
  saveComparison,
  saveLastAppliedEntry,
} from '#repositories/mirror-progress';
import { findMirrorSource, saveMirrorSource } from '#repositories/mirror-source';
import { countMissingFiles, saveMissingFile } from '#repositories/missing-files';
import { findOperationLogHead } from '#repositories/operation-log-head';
import type { SignedPrimaryRecord } from '@prism/sync';
import { expect, onTestFinished, test } from 'vitest';

const BEACH: FakeFile = { content: 'a photo of a beach', modifiedTimeMs: 1_700_000_000_123 };
const FOREST: FakeFile = { content: 'a photo of a forest', modifiedTimeMs: 1_700_000_100_000 };
const LAKE: FakeFile = { content: 'a photo of a lake', modifiedTimeMs: 1_700_000_200_000 };
const UNREACHABLE: MirrorProblem = { kind: 'unreachable', message: 'Nothing answers.' };

const roleOf = (db: ReturnType<typeof openHostDatabase>) => readHostIdentity(db)?.role;

/** The record by which the owner makes `hostKey` the primary in place of `primary`. */
function promotionOf(primary: FakePrimary, hostKey: string): SignedPrimaryRecord {
  const previous = primary.records.at(-1);
  if (!previous) {
    throw new Error('The primary has no record.');
  }
  return signOwnersPromotionRecord({ continuesAfter: primary.logEnd, hostKey, owner, previous });
}

/** An in-memory mirror DB that applied two log entries and still lacks `Trips/forest.jpg`. */
function makeMirrorLackingFile() {
  const db = openHostDatabase(':memory:');
  onTestFinished(() => closeHostDatabase(db));
  insertHostIdentity(db, {
    certificatePem: 'CERT',
    hostId: 'mirror-1',
    libraryId: LIBRARY_ID,
    libraryRootFileId: null,
    libraryRootPath: '/mirror',
    libraryVolumeId: null,
    name: 'Mirror',
    privateKeyPem: 'KEY',
    role: 'mirror',
    spkiFingerprint: MIRROR_KEY,
  });
  const primary = new FakePrimary();
  saveMirrorSource(db, { hostKey: primary.peerFingerprint, origin: 'https://127.0.0.1:1' });
  expect(
    keepReceivedPrimaryRecords(db, {
      libraryId: LIBRARY_ID,
      owners: OWNERS,
      received: primary.records,
    }),
  ).toBeNull();
  primary.addFile('beach.jpg', BEACH);
  primary.addFile('Trips/forest.jpg', FOREST);
  saveComparison(db, { comparedAtMs: NOW_MS, logEnd: null });
  if (primary.logEnd) {
    saveLastAppliedEntry(db, { ...primary.logEnd, epoch: primary.epoch });
  }
  saveCaughtUpTime(db, NOW_MS);
  saveMissingFile(db, {
    contentHash: null,
    loggedSequence: 2,
    modifiedTimeMs: FOREST.modifiedTimeMs,
    path: 'Trips/forest.jpg',
    sizeBytes: FOREST.content.length,
  });
  return { db, primary };
}

function promote(
  db: ReturnType<typeof openHostDatabase>,
  signedRecord: SignedPrimaryRecord,
  problem = UNREACHABLE,
) {
  const [signer = { deviceId: '', publicKeyFingerprint: '' }] = OWNERS;
  return promoteMirror(db, {
    hostKey: MIRROR_KEY,
    libraryId: LIBRARY_ID,
    problem,
    signedRecord,
    signer,
  });
}

test('names what the mirror lacks, and makes it the primary with a log in a new epoch', () => {
  const { db, primary } = makeMirrorLackingFile();
  expect(readMirrorStatus(db, UNREACHABLE)).toMatchObject({
    caughtUpAtMs: NOW_MS,
    firstMissingFiles: ['Trips/forest.jpg'],
    missingFiles: 1,
  });

  expect(promote(db, promotionOf(primary, MIRROR_KEY))).toEqual({ kind: 'promoted' });
  expect(roleOf(db)).toBe('primary');
  expect(readNewestPrimaryRecord(db)).toMatchObject({
    epoch: 2,
    primaryHostKey: MIRROR_KEY,
    primaryNumber: 2,
  });
  expect(findOperationLogHead(db)).toMatchObject({
    lastHash: primary.logEnd?.hash,
    lastSequence: 2,
  });
  expect(countMissingFiles(db)).toBe(0);
  // It still has to tell the old primary, should that come back.
  expect(findMirrorSource(db)?.hostKey).toBe(primary.peerFingerprint);
});

test('stays a mirror while it reaches the primary, or when the record doesn’t fit', () => {
  const { db, primary } = makeMirrorLackingFile();
  const record = promotionOf(primary, MIRROR_KEY);
  const [signer = { deviceId: '', publicKeyFingerprint: '' }] = OWNERS;
  const options = { hostKey: MIRROR_KEY, libraryId: LIBRARY_ID, signedRecord: record, signer };
  expect(promoteMirror(db, { ...options, problem: null })).toMatchObject({
    kind: 'refused',
  });
  expect(promote(db, record, { kind: 'folder-missing' })).toMatchObject({ kind: 'refused' });
  expect(promote(db, promotionOf(primary, primary.peerFingerprint))).toMatchObject({
    kind: 'bad-record',
  });
  // Signed before the mirror applied its last entry.
  primary.addFile('lake.jpg', LAKE);
  if (primary.logEnd) {
    saveLastAppliedEntry(db, { ...primary.logEnd, epoch: primary.epoch });
  }
  expect(promote(db, record)).toMatchObject({ kind: 'refused' });
  expect(roleOf(db)).toBe('mirror');
});
