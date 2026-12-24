import {
  findLogWriter,
  keepReceivedPrimaryRecords,
  readNewestPrimaryRecord,
} from '#auth/primary-records';
import { openHostDatabase } from '#database/open';
import { signOwnersHandoverRecord } from '#operations/__tests__/test-operations';
import { generateDeviceIdentity, signFirstPrimaryRecord } from '@prism/sync';
import { expect, it } from 'vitest';

const LIBRARY_ID = 'library-1';
const primaryHost = generateDeviceIdentity({ commonName: 'Primary' });
const nextHost = generateDeviceIdentity({ commonName: 'Next' });
const owner = {
  deviceId: 'owner-mac',
  identity: generateDeviceIdentity({ commonName: 'Owner Mac' }),
};

/** The record a host signs for itself when someone at the host makes it the primary. */
const firstRecord = signFirstPrimaryRecord({
  confirmedAtMs: 1_765_000_000_000,
  hostKey: primaryHost.fingerprint,
  libraryId: LIBRARY_ID,
  signer: { deviceId: 'primary-host', identity: primaryHost },
});

it('trusts a primary made at its own host, and lets only an owner move the role from it', () => {
  const db = openHostDatabase(':memory:');
  const owners = [{ deviceId: owner.deviceId, publicKeyFingerprint: owner.identity.fingerprint }];
  const receive = (signer: typeof owner) =>
    keepReceivedPrimaryRecords(db, {
      libraryId: LIBRARY_ID,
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
    'an owner who isn’t paired with this mirror',
  );
  expect(findLogWriter(db, primaryHost.fingerprint)).toEqual({ epoch: 1, primaryNumber: 1 });

  expect(receive(owner)).toBeNull();
  expect(readNewestPrimaryRecord(db)?.primaryHostKey).toBe(nextHost.fingerprint);
});
