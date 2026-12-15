import { openHostDatabase } from '#database/open';
import { makeNote, pairDevice } from '#notes/__tests__/primary-library';
import { receiveNotes } from '#notes/receiving/note-intake';
import { createPrivateKey, sign } from 'node:crypto';
import { expect, test } from 'vitest';

const RATING = {
  file: {
    afterOwnNote: null,
    contentFingerprint: null,
    fileIdHint: null,
    modifiedTimeMs: 1000,
    path: 'beach.jpg',
    sizeBytes: 10,
  },
  kind: 'rate-file',
  rating: 3,
} as const;

function setUp() {
  const db = openHostDatabase(':memory:');
  const laptop = pairDevice(db, 'laptop');
  const desktop = pairDevice(db, 'desktop');
  const receive = (notes: Parameters<typeof receiveNotes>[0]['signedNotes']) =>
    receiveNotes({
      db,
      device: { deviceId: laptop.deviceId, publicKeyFingerprint: laptop.identity.fingerprint },
      nowMs: 0,
      signedNotes: notes,
    });
  return { desktop, laptop, receive };
}

test('a note signed by the sending device is kept, and counts once if sent again', () => {
  const { laptop, receive } = setUp();
  const note = makeNote(laptop, RATING);
  expect(receive([note])).toEqual([expect.objectContaining({ kind: 'kept', sequence: 1 })]);
  expect(receive([note])).toEqual([expect.objectContaining({ kind: 'already-kept', sequence: 1 })]);
});

test('a changed note, another device’s note or one that isn’t a note is refused', () => {
  const { desktop, laptop, receive } = setUp();
  const note = makeNote(laptop, RATING);
  const changed = { ...note, noteJson: note.noteJson.replace('"rating":3', '"rating":5') };
  const fromDesktop = makeNote(desktop, RATING);
  const naming = { ...makeNote(desktop, RATING), signerKey: note.signerKey };

  expect(
    receive([changed, fromDesktop, naming]).map(
      (receipt) => receipt.kind === 'refused' && receipt.reason,
    ),
  ).toEqual(['bad-signature', 'wrong-key', 'bad-signature']);
  const notANote = signedBy(laptop.identity.privateKeyPem, '{"formatVersion":1}');
  expect(receive([{ ...notANote, signerKey: note.signerKey }])).toEqual([
    expect.objectContaining({ kind: 'refused', reason: 'malformed' }),
  ]);
});

test('a note naming another device, or in a newer format, is refused', () => {
  const { laptop, receive } = setUp();
  const note = makeNote(laptop, RATING);
  const otherDevice = note.noteJson.replace('"deviceId":"laptop"', '"deviceId":"desktop"');
  const newer = note.noteJson.replace('"formatVersion":1', '"formatVersion":2');
  const key = laptop.identity.privateKeyPem;

  expect(
    receive([
      { ...signedBy(key, otherDevice), signerKey: note.signerKey },
      { ...signedBy(key, newer), signerKey: note.signerKey },
    ]),
  ).toEqual([
    expect.objectContaining({ kind: 'refused', reason: 'wrong-device' }),
    expect.objectContaining({ kind: 'refused', reason: 'unknown-version' }),
  ]);
});

/** `noteJson` signed with `privateKeyPem` as a device signs notes, whatever it says. */
function signedBy(privateKeyPem: string, noteJson: string) {
  const signature = sign(
    'sha256',
    Buffer.from(`prism-note\n${noteJson}`),
    createPrivateKey(privateKeyPem),
  );
  return { noteJson, signature: signature.toString('base64') };
}
