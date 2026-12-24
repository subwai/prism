import { fingerprintSpkiDer, generateDeviceIdentity } from '#auth';
import { signText } from '#auth/signed-text';
import {
  type CheckedPrimaryRecord,
  checkPrimaryRecord,
  hashPrimaryRecord,
  PRIMARY_RECORD_FORMAT_VERSION,
  type PrimaryRecord,
  readSignedPrimaryRecord,
  signFirstPrimaryRecord,
  signHandoverRecord,
  signPrimaryRecord,
  signPromotionRecord,
} from '#primary';
import { describe, expect, it } from 'vitest';

const OWNER_ID = 'device-owner-mac';
const owner = generateDeviceIdentity({ commonName: OWNER_ID });
const member = generateDeviceIdentity({ commonName: 'device-member' });
const owners = [{ deviceId: OWNER_ID, publicKeyFingerprint: owner.fingerprint }];

const hostA = generateDeviceIdentity({ commonName: 'host-a' });
const HOST_A = hostA.fingerprint;
const HOST_B = fingerprintSpkiDer(generateDeviceIdentity({ commonName: 'host-b' }).publicKeyDer);

const FIRST_RECORD: PrimaryRecord = {
  confirmedAtMs: 1_765_000_000_000,
  confirmedByDeviceId: OWNER_ID,
  continuesAfter: null,
  epoch: 1,
  formatVersion: PRIMARY_RECORD_FORMAT_VERSION,
  libraryId: 'library-1',
  previousRecordHash: null,
  primaryHostKey: HOST_A,
  primaryNumber: 1,
  reason: 'first-primary',
};

function checked(record: PrimaryRecord): CheckedPrimaryRecord {
  const signed = signPrimaryRecord({ identity: owner, record });
  return { hash: hashPrimaryRecord(signed.recordText), record };
}

/** The record after `previous`, for `reason`, moving the role to host B. */
function nextRecord(
  previous: CheckedPrimaryRecord,
  reason: 'handover' | 'emergency-promotion',
): PrimaryRecord {
  return {
    ...previous.record,
    continuesAfter: { hash: `sha256:${'e'.repeat(64)}`, sequence: 41 },
    epoch: reason === 'handover' ? previous.record.epoch : previous.record.epoch + 1,
    previousRecordHash: previous.hash,
    primaryHostKey: HOST_B,
    primaryNumber: previous.record.primaryNumber + 1,
    reason,
  };
}

describe('signed primary-number records', () => {
  it('reads back a record an owner signed', () => {
    const signed = signPrimaryRecord({ identity: owner, record: FIRST_RECORD });
    expect(readSignedPrimaryRecord({ owners, signedRecord: signed })).toEqual({
      hash: hashPrimaryRecord(signed.recordText),
      kind: 'valid',
      record: FIRST_RECORD,
    });
  });

  it('refuses a record signed by a device that is not an owner', () => {
    const signed = signPrimaryRecord({ identity: member, record: FIRST_RECORD });
    expect(readSignedPrimaryRecord({ owners, signedRecord: signed }).kind).toBe('not-an-owner');
  });

  it('takes a first record signed by the host it names, made at that host', () => {
    const signer = { deviceId: 'host-a', identity: hostA };
    const first = { confirmedAtMs: 1_765_000_000_000, libraryId: 'library-1', signer };
    const signed = signFirstPrimaryRecord({ ...first, hostKey: HOST_A });
    expect(readSignedPrimaryRecord({ owners, signedRecord: signed })).toMatchObject({
      kind: 'valid',
      record: { confirmedByDeviceId: 'host-a', primaryHostKey: HOST_A, primaryNumber: 1 },
    });

    const changed = { ...signed, recordText: signed.recordText.replace('library-1', 'library-2') };
    expect(readSignedPrimaryRecord({ owners, signedRecord: changed }).kind).toBe('bad-signature');
    const namesAnother = signFirstPrimaryRecord({ ...first, hostKey: HOST_B });
    expect(readSignedPrimaryRecord({ owners, signedRecord: namesAnother }).kind).toBe(
      'not-an-owner',
    );
  });

  it.each(['handover', 'emergency-promotion'] as const)(
    'refuses a %s signed by the host it names, which only an owner may decide',
    (reason) => {
      const record = {
        ...nextRecord(checked(FIRST_RECORD), reason),
        confirmedByDeviceId: 'host-a',
        primaryHostKey: HOST_A,
      };
      const signed = signPrimaryRecord({ identity: hostA, record });
      expect(readSignedPrimaryRecord({ owners, signedRecord: signed }).kind).toBe('not-an-owner');
    },
  );

  it.each([
    { reason: 'handover', sign: signHandoverRecord },
    { reason: 'emergency-promotion', sign: signPromotionRecord },
  ] as const)('signs the $reason that makes a mirror the primary', ({ reason, sign }) => {
    const first = checked(FIRST_RECORD);
    const wanted = nextRecord(first, reason);
    const signed = sign({
      confirmedAtMs: wanted.confirmedAtMs,
      continuesAfter: wanted.continuesAfter,
      hostKey: HOST_B,
      previous: signPrimaryRecord({ identity: owner, record: FIRST_RECORD }),
      signer: { deviceId: OWNER_ID, identity: owner },
    });
    expect(readSignedPrimaryRecord({ owners, signedRecord: signed })).toMatchObject({
      kind: 'valid',
      record: wanted,
    });
  });

  it('refuses a record changed after signing', () => {
    const signed = signPrimaryRecord({ identity: owner, record: FIRST_RECORD });
    const changed = { ...signed, recordText: signed.recordText.replace(HOST_A, HOST_B) };
    expect(readSignedPrimaryRecord({ owners, signedRecord: changed }).kind).toBe('bad-signature');
  });

  it('refuses a record that names another device than its signer', () => {
    const record = { ...FIRST_RECORD, confirmedByDeviceId: 'device-other' };
    const signed = signPrimaryRecord({ identity: owner, record });
    expect(readSignedPrimaryRecord({ owners, signedRecord: signed })).toEqual({
      kind: 'wrong-device',
      recordDeviceId: 'device-other',
    });
  });

  it('stops at a format it does not know', () => {
    const recordText = JSON.stringify({ ...FIRST_RECORD, formatVersion: 2, quorum: 3 });
    const signedRecord = {
      recordText,
      signature: signText({
        context: 'prism-primary-record\n',
        privateKeyPem: owner.privateKeyPem,
        text: recordText,
      }),
      signerKey: Buffer.from(owner.publicKeyDer).toString('base64'),
    };
    expect(readSignedPrimaryRecord({ owners, signedRecord })).toEqual({
      formatVersion: 2,
      kind: 'unknown-version',
    });
  });

  it('refuses envelopes with unknown fields', () => {
    const signed = signPrimaryRecord({ identity: owner, record: FIRST_RECORD });
    const extra = { ...signed, extra: true };
    expect(readSignedPrimaryRecord({ owners, signedRecord: extra }).kind).toBe('malformed');
  });

  it.each([
    { name: 'a first record numbered 2', record: { ...FIRST_RECORD, primaryNumber: 2 } },
    { name: 'a first record in epoch 2', record: { ...FIRST_RECORD, epoch: 2 } },
    {
      name: 'a handover with no record before it',
      record: { ...FIRST_RECORD, primaryNumber: 2, reason: 'handover' as const },
    },
    {
      name: 'a key that is not a fingerprint',
      record: { ...FIRST_RECORD, primaryHostKey: 'host' },
    },
  ])('refuses to sign $name', ({ record }) => {
    expect(() => signPrimaryRecord({ identity: owner, record })).toThrow();
  });
});

describe('checking a received record against the known one', () => {
  const first = checked(FIRST_RECORD);
  const handover = checked(nextRecord(first, 'handover'));
  const emergency = checked(nextRecord(first, 'emergency-promotion'));

  it('keeps any valid record when none is known yet', () => {
    expect(checkPrimaryRecord({ known: null, received: handover })).toEqual({ kind: 'newer' });
  });

  it('takes a handover that keeps the epoch, and an emergency that raises it', () => {
    expect(checkPrimaryRecord({ known: first, received: handover })).toEqual({ kind: 'newer' });
    expect(checkPrimaryRecord({ known: first, received: emergency })).toEqual({ kind: 'newer' });
  });

  it('knows a record it has, and an older one', () => {
    expect(checkPrimaryRecord({ known: first, received: first })).toEqual({ kind: 'same' });
    expect(checkPrimaryRecord({ known: handover, received: first })).toEqual({ kind: 'older' });
  });

  it('reports two different records with one number', () => {
    expect(checkPrimaryRecord({ known: handover, received: emergency })).toEqual({
      kind: 'conflicting',
      reason: 'same-number',
    });
  });

  it('reports a next record that names another record before it', () => {
    const unlinked = checked({
      ...handover.record,
      previousRecordHash: `sha256:${'0'.repeat(64)}`,
    });
    expect(checkPrimaryRecord({ known: first, received: unlinked })).toEqual({
      kind: 'conflicting',
      reason: 'broken-link',
    });
  });

  it('reports an epoch that does not fit the reason', () => {
    const handoverWithNewEpoch = checked({ ...handover.record, epoch: 2 });
    const emergencyWithSameEpoch = checked({ ...emergency.record, epoch: 1 });
    for (const received of [handoverWithNewEpoch, emergencyWithSameEpoch]) {
      expect(checkPrimaryRecord({ known: first, received })).toEqual({
        kind: 'conflicting',
        reason: 'wrong-epoch',
      });
    }
  });

  it('takes a record further ahead unless its epoch went down', () => {
    const third = checked(nextRecord(emergency, 'handover'));
    const fourth = checked(nextRecord(third, 'handover'));
    expect(checkPrimaryRecord({ known: first, received: fourth })).toEqual({ kind: 'newer' });
    const lowered = checked({ ...nextRecord(third, 'handover'), epoch: 1 });
    expect(checkPrimaryRecord({ known: emergency, received: lowered })).toEqual({
      kind: 'conflicting',
      reason: 'wrong-epoch',
    });
  });

  it('reports a record for another library', () => {
    const other = checked({ ...handover.record, libraryId: 'library-2' });
    expect(checkPrimaryRecord({ known: first, received: other })).toEqual({
      kind: 'conflicting',
      reason: 'other-library',
    });
  });
});
