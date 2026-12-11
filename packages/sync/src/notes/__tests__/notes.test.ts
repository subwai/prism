import { fingerprintSpkiDer, generateDeviceIdentity } from '#auth';
import {
  createOpId,
  type FileIdentity,
  hashTrashPlan,
  type Note,
  NOTE_FORMAT_VERSION,
  type NoteEdit,
  readNote,
  readSignedNote,
  type SignedNote,
  signNote,
} from '#notes';
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const DEVICE_ID = 'device-laptop';
const identity = generateDeviceIdentity({ commonName: DEVICE_ID });
const signer = { deviceId: DEVICE_ID, publicKeyFingerprint: identity.fingerprint };

function fileSeen(path: string): FileIdentity {
  return {
    afterOwnNote: null,
    contentFingerprint: 'sha256:00112233445566778899aabbccddeeff',
    fileIdHint: '18446744073709551615',
    modifiedTimeMs: 1_700_000_000_123.5,
    path,
    sizeBytes: 4_812_334,
  };
}

function makeNote(edit: NoteEdit): Note {
  return {
    clock: { counter: 0, wallTimeMs: 1_765_000_000_000 },
    deviceId: DEVICE_ID,
    edit,
    formatVersion: NOTE_FORMAT_VERSION,
    opId: createOpId(),
    sequence: 1,
  };
}

function trashEdit(paths: readonly string[]): NoteEdit {
  return {
    kind: 'trash',
    planHash: hashTrashPlan(paths),
    plannedEntries: paths.map((path) => fileSeen(path)),
    scope: {
      decisions: { '2019/Beach/IMG_0413.jpg': 'keep' },
      defaults: { conflict: 'keep', empty: 'trash', inside: 'keep', leftover: 'keep' },
      depth: 'deep',
      filter: { rating: ['1'] },
      folderPath: '2019',
      search: '',
    },
  };
}

const EVERY_KIND_OF_EDIT: readonly NoteEdit[] = [
  { file: fileSeen('2019/Beach/IMG_0412.jpg'), kind: 'rate-file', rating: 4 },
  { file: fileSeen('2019/Beach/IMG_0412.jpg'), kind: 'rate-file', rating: null },
  {
    action: 'remove',
    file: fileSeen('2019/Beach/IMG_0412.jpg'),
    keyword: 'sunset',
    kind: 'change-keyword',
  },
  { file: fileSeen('2019/Beach/IMG_0412.jpg'), kind: 'rename-file', newName: 'Sunset.jpg' },
  {
    folder: { fileIdHint: null, path: '2019/Beach' },
    kind: 'rename-folder',
    newName: 'Beach Trip',
  },
  { folder: { fileIdHint: '42', path: '2019/Beach' }, kind: 'rate-folder', rating: 5 },
  trashEdit(['2019/Beach/IMG_0001.jpg', '2019/Beach/Café.jpg']),
  {
    contentHash: 'sha256:ffeeddccbbaa99887766554433221100',
    fileName: 'IMG_0001.jpg',
    folderPath: '.',
    kind: 'add-file',
    sizeBytes: 1024,
  },
];

describe('signed notes', () => {
  it.each(EVERY_KIND_OF_EDIT)('round-trips a $kind note through signing and reading', (edit) => {
    const note = makeNote(edit);

    const signed = signNote({ identity, note });

    expect(readSignedNote({ signedNote: signed, signer })).toEqual({ kind: 'valid', note });
  });

  it('keeps a path exactly as written, in whichever Unicode form it came', () => {
    const decomposed = '2019/Cafe\u0301.jpg';
    const note = makeNote({ file: fileSeen(decomposed), kind: 'rate-file', rating: 3 });

    const result = readSignedNote({ signedNote: signNote({ identity, note }), signer });

    expect(result.kind === 'valid' && result.note.edit.kind === 'rate-file').toBe(true);
    if (result.kind === 'valid' && result.note.edit.kind === 'rate-file') {
      expect(result.note.edit.file.path).toBe(decomposed);
    }
  });

  it('signs and verifies with an Ed25519 key too', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const edIdentity = {
      privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
      publicKeyDer: new Uint8Array(publicKey.export({ format: 'der', type: 'spki' })),
    };
    const fingerprint = fingerprintSpkiDer(edIdentity.publicKeyDer);
    const note = makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit);

    const signed = signNote({ identity: edIdentity, note });

    expect(
      readSignedNote({
        signedNote: signed,
        signer: { deviceId: DEVICE_ID, publicKeyFingerprint: fingerprint },
      }),
    ).toEqual({ kind: 'valid', note });
  });

  it('detects a note changed after signing', () => {
    const signed = signNote({ identity, note: makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit) });
    const tampered: SignedNote = {
      ...signed,
      noteJson: signed.noteJson.replace('"rating":4', '"rating":5'),
    };

    expect(tampered.noteJson).not.toBe(signed.noteJson);
    expect(readSignedNote({ signedNote: tampered, signer })).toEqual({ kind: 'bad-signature' });
  });

  it('detects a changed signature', () => {
    const signed = signNote({ identity, note: makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit) });
    const signatureBytes = Buffer.from(signed.signature, 'base64');
    signatureBytes[signatureBytes.length - 1] = ((signatureBytes.at(-1) ?? 0) + 1) % 256;
    const tampered = { ...signed, signature: signatureBytes.toString('base64') };

    expect(readSignedNote({ signedNote: tampered, signer })).toEqual({ kind: 'bad-signature' });
  });

  it('refuses a note signed by a key other than the pinned one', () => {
    const stranger = generateDeviceIdentity({ commonName: 'stranger' });
    const signed = signNote({
      identity: stranger,
      note: makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit),
    });

    expect(readSignedNote({ signedNote: signed, signer })).toEqual({ kind: 'wrong-key' });
  });

  it('refuses a note whose signer key was swapped for the pinned one', () => {
    const stranger = generateDeviceIdentity({ commonName: 'stranger' });
    const signed = signNote({
      identity: stranger,
      note: makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit),
    });
    const swapped = { ...signed, signerKey: Buffer.from(identity.publicKeyDer).toString('base64') };

    expect(readSignedNote({ signedNote: swapped, signer })).toEqual({ kind: 'bad-signature' });
  });

  it('refuses a note that names another device than the one that signed it', () => {
    const note = { ...makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit), deviceId: 'device-desktop' };
    const signed = signNote({ identity, note });

    expect(readSignedNote({ signedNote: signed, signer })).toEqual({
      kind: 'wrong-device',
      noteDeviceId: 'device-desktop',
    });
  });

  it('reports a signed envelope that is not JSON as malformed', () => {
    expect(readSignedNote({ signedNote: { noteJson: 'x' }, signer }).kind).toBe('malformed');
    expect(readSignedNote({ signedNote: 'not a note', signer }).kind).toBe('malformed');
  });

  it('refuses to sign a note that is not valid', () => {
    const note = makeNote({ file: fileSeen('/absolute/path.jpg'), kind: 'rate-file', rating: 4 });

    expect(() => signNote({ identity, note })).toThrow(/library-relative/u);
  });
});

describe('note format versions', () => {
  it('stops at a newer format version rather than reading it', () => {
    const newer = {
      ...makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit),
      formatVersion: 2,
      shape: 'new',
    };

    expect(readNote(newer)).toEqual({ formatVersion: 2, kind: 'unknown-version' });
  });

  it('reports an unknown version from a signed note after checking its signature', () => {
    const newer = { ...makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit), formatVersion: 7 };
    const signed = signedFromRawNote(newer);

    expect(readSignedNote({ signedNote: signed, signer })).toEqual({
      formatVersion: 7,
      kind: 'unknown-version',
    });
  });

  it('reports a note with no format version as malformed', () => {
    const { formatVersion: _formatVersion, ...withoutVersion } = makeNote(
      EVERY_KIND_OF_EDIT[0] as NoteEdit,
    );

    expect(readNote(withoutVersion).kind).toBe('malformed');
  });
});

describe('note fields', () => {
  it.each([
    ['an edit kind for deleting for good', { kind: 'delete', path: '2019/IMG_0412.jpg' }],
    ['an edit kind for emptying the Trash', { kind: 'empty-trash' }],
    ['an absolute path', { file: fileSeen('C:/Photos/IMG.jpg'), kind: 'rate-file', rating: 4 }],
    ['a parent folder step', { file: fileSeen('../IMG.jpg'), kind: 'rate-file', rating: 4 }],
    ['a rating out of range', { file: fileSeen('IMG.jpg'), kind: 'rate-file', rating: 6 }],
    [
      'a new name with a folder in it',
      { file: fileSeen('IMG.jpg'), kind: 'rename-file', newName: 'a/b.jpg' },
    ],
    ['an unknown field', { extra: true, file: fileSeen('IMG.jpg'), kind: 'rate-file', rating: 4 }],
    [
      'a hash without its algorithm',
      { ...addFile(), contentHash: '00112233445566778899aabbccddeeff' },
    ],
  ])('rejects %s', (_label, edit) => {
    const note = { ...makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit), edit };

    expect(readNote(note).kind).toBe('malformed');
  });

  it('rejects an op ID that is not 128 bits of hex', () => {
    const note = { ...makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit), opId: 'abc' };

    expect(readNote(note).kind).toBe('malformed');
  });

  it('makes random 128-bit op IDs', () => {
    const first = createOpId();

    expect(first).toMatch(/^[0-9a-f]{32}$/u);
    expect(createOpId()).not.toBe(first);
  });

  it('rejects a Trash note whose hash does not match its planned entries', () => {
    const edit = trashEdit(['2019/a.jpg', '2019/b.jpg']);
    const note = { ...makeNote(edit), edit: { ...edit, planHash: hashTrashPlan(['2019/a.jpg']) } };

    expect(readNote(note)).toMatchObject({
      issues: ['A Trash plan hash must match its planned entries.'],
      kind: 'malformed',
    });
  });

  it('rejects a Trash note that plans one path twice', () => {
    const edit = trashEdit(['2019/a.jpg', '2019/a.jpg']);

    expect(readNote(makeNote(edit)).kind).toBe('malformed');
  });

  it('hashes a Trash plan the same whatever order its paths come in', () => {
    expect(hashTrashPlan(['b', 'a', 'Ä'])).toBe(hashTrashPlan(['Ä', 'a', 'b']));
    expect(hashTrashPlan(['a', 'b'])).not.toBe(hashTrashPlan(['a', 'B']));
    expect(hashTrashPlan([])).toMatch(/^sha256:[0-9a-f]{64}$/u);
  });
});

function addFile(): NoteEdit {
  return {
    contentHash: 'sha256:ffeeddccbbaa99887766554433221100',
    fileName: 'IMG_0001.jpg',
    folderPath: '.',
    kind: 'add-file',
    sizeBytes: 1024,
  };
}

/** Signs any object as a note, bypassing the format check, to test what readers do with it. */
function signedFromRawNote(rawNote: unknown): SignedNote {
  const placeholder = signNote({ identity, note: makeNote(EVERY_KIND_OF_EDIT[0] as NoteEdit) });
  const noteJson = JSON.stringify(rawNote);
  const privateKey = createPrivateKey(identity.privateKeyPem);
  const signature = sign('sha256', Buffer.from(`prism-note\n${noteJson}`, 'utf8'), privateKey);
  return { ...placeholder, noteJson, signature: signature.toString('base64') };
}
