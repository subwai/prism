import { loadOrCreateHostIdentity } from '#auth/identity';
import {
  findLogWriter,
  keepReceivedPrimaryRecords,
  readNewestPrimaryRecord,
} from '#auth/primary-records';
import { type HostDatabase, openHostDatabase } from '#database/open';
import { TEST_HOST_KEY } from '#notes/__tests__/primary-library';
import { makeNote, pairDevice, sendNotes } from '#notes/__tests__/test-notes';
import {
  keepTestPrimaryRecord,
  signOwnersHandoverRecord,
} from '#operations/__tests__/test-operations';
import { appendOperation } from '#operations/operation-log';
import { stepDown } from '#operations/step-down';
import { addChangesToLog } from '#operations/waiting-changes';
import { updateHostRole } from '#repositories/host-identity';
import { findOperationLogHead } from '#repositories/operation-log-head';
import { revokePairedDevice } from '#repositories/paired-devices';
import { insertUnfinishedFiling } from '#repositories/unfinished-filings';
import { generateDeviceIdentity, signFirstPrimaryRecord } from '@prism/sync';
import { describe, expect, test } from 'vitest';

/** A primary with one logged change and a paired mirror, and a way for its owner to move the role. */
function makePrimary() {
  const db = openHostDatabase(':memory:');
  loadOrCreateHostIdentity(db);
  updateHostRole(db, 'primary');
  const owner = pairDevice(db, 'owner-mac', 'owner');
  const mirror = pairDevice(db, 'mirror', 'viewer');
  const previous = keepTestPrimaryRecord(db, { hostKey: TEST_HOST_KEY, owner });
  logFolder(db, 'Trips');
  const move: Parameters<typeof signOwnersHandoverRecord>[0] = {
    continuesAfter: logEndOf(db),
    hostKey: mirror.identity.fingerprint,
    owner,
    previous,
  };
  const stepDownFor = (change: Partial<typeof move> = {}, outsideChangesWaiting = 0) =>
    stepDown(db, {
      hostKey: TEST_HOST_KEY,
      libraryId: 'test-library',
      outsideChangesWaiting,
      signedRecord: signOwnersHandoverRecord({ ...move, ...change }),
      signer: { deviceId: 'owner-mac', publicKeyFingerprint: owner.identity.fingerprint },
    });
  return { db, mirror, owner, stepDownFor };
}

function logFolder(db: HostDatabase, path: string): void {
  appendOperation(db, {
    change: { kind: 'add-folder', path },
    recordedAtMs: 0,
    source: 'prism',
    writer: { epoch: 1, primaryNumber: 1 },
  });
}

function logEndOf(db: HostDatabase): { hash: string; sequence: number } {
  const head = findOperationLogHead(db);
  return { hash: head?.lastHash ?? '', sequence: head?.lastSequence ?? 0 };
}

const roleOf = (db: HostDatabase) => loadOrCreateHostIdentity(db).role;

test('stops writing for good once the mirror an owner names has every change', () => {
  const { db, mirror, stepDownFor } = makePrimary();
  expect(stepDownFor()).toEqual({ kind: 'stepped-down' });
  expect(roleOf(db)).toBe('read-only');
  expect(readNewestPrimaryRecord(db)?.primaryHostKey).toBe(mirror.identity.fingerprint);
});

describe('stays the primary', () => {
  test('when the mirror lacks its newest change', () => {
    const { db, stepDownFor } = makePrimary();
    logFolder(db, 'Trips/Later');
    expect(stepDownFor()).toMatchObject({ kind: 'too-early' });
    expect(stepDownFor({ continuesAfter: null })).toMatchObject({ kind: 'too-early' });
    expect(roleOf(db)).toBe('primary');
    expect(readNewestPrimaryRecord(db)?.primaryNumber).toBe(1);
  });

  test('when an edit, an upload or a change waits to be written or logged', () => {
    const withEdit = makePrimary();
    const folder = { fileIdHint: null, path: 'Trips' };
    const note = makeNote(withEdit.owner, { folder, kind: 'rate-folder', rating: 3 });
    sendNotes(withEdit.db, withEdit.owner, [note]);
    expect(withEdit.stepDownFor()).toMatchObject({ kind: 'too-early' });

    const withFiling = makePrimary();
    insertUnfinishedFiling(withFiling.db, { fileId: '7', folderPath: 'Trips' });
    expect(withFiling.stepDownFor()).toMatchObject({ kind: 'too-early' });

    const withChange = makePrimary();
    addChangesToLog(withChange.db, {
      changes: [{ kind: 'folder-added', path: 'Trips/Later' }],
      readyAtMs: 0,
      source: 'outside',
    });
    expect(withChange.stepDownFor()).toMatchObject({ kind: 'too-early' });

    expect(makePrimary().stepDownFor({}, 1)).toMatchObject({ kind: 'too-early' });
  });

  test('when the record isn’t a move to a mirror paired with it', () => {
    const { db, mirror, owner, stepDownFor } = makePrimary();
    const stranger = `sha256:${'9'.repeat(64)}`;
    for (const hostKey of [TEST_HOST_KEY, stranger]) {
      expect(stepDownFor({ hostKey })).toMatchObject({ kind: 'bad-record' });
    }
    // Signed by another device than the owner's that sent it.
    expect(stepDownFor({ owner: mirror })).toMatchObject({ kind: 'bad-record' });
    // It follows another record than the one this host has.
    const previous = keepTestPrimaryRecord(openHostDatabase(':memory:'), {
      hostKey: stranger,
      owner,
    });
    expect(stepDownFor({ previous })).toMatchObject({ kind: 'bad-record' });
    revokePairedDevice(db, 'mirror', 0);
    expect(stepDownFor()).toMatchObject({ kind: 'bad-record' });
    expect(roleOf(db)).toBe('primary');
  });
});

test('persists received primary records only when signed by a paired owner and tracks log writers', () => {
  const db = openHostDatabase(':memory:');
  const primaryHost = generateDeviceIdentity({ commonName: 'Primary' });
  const nextHost = generateDeviceIdentity({ commonName: 'Next' });
  const owner = {
    deviceId: 'owner-mac',
    identity: generateDeviceIdentity({ commonName: 'Owner Mac' }),
  };
  const firstRecord = signFirstPrimaryRecord({
    confirmedAtMs: 1_765_000_000_000,
    hostKey: primaryHost.fingerprint,
    libraryId: 'library-1',
    signer: { deviceId: 'primary-host', identity: primaryHost },
  });
  const owners = [{ deviceId: owner.deviceId, publicKeyFingerprint: owner.identity.fingerprint }];
  const receive = (signer: typeof owner) =>
    keepReceivedPrimaryRecords(db, {
      libraryId: 'library-1',
      owners,
      received: [
        firstRecord,
        signOwnersHandoverRecord({
          continuesAfter: null,
          hostKey: nextHost.fingerprint,
          owner: signer,
          previous: firstRecord,
        }),
      ],
    });

  // The primary itself can't name the next one.
  expect(receive({ deviceId: 'primary-host', identity: primaryHost })).toContain(
    'an owner who isn’t paired with this host',
  );
  expect(findLogWriter(db, primaryHost.fingerprint)).toEqual({ epoch: 1, primaryNumber: 1 });

  expect(receive(owner)).toBeNull();
  expect(readNewestPrimaryRecord(db)?.primaryHostKey).toBe(nextHost.fingerprint);
});
