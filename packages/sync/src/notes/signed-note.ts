import { fingerprintsEqual, fingerprintSpkiDer } from '#auth/pinning';
import type { DeviceIdentity } from '#auth/x509';
import { type Note, NoteSchema } from '#notes/note-schema';
import { readNote, type ReadNoteResult } from '#notes/read-note';
import { Base64Field, parseProtocolMessage } from '#protocol/primitives';
import { createPrivateKey, createPublicKey, type KeyObject, sign, verify } from 'node:crypto';
import {
  type InferOutput,
  maxLength,
  nonEmpty,
  pipe,
  safeParse,
  strictObject,
  string,
} from 'valibot';

/**
 * The largest note text accepted, in characters. A Trash note with the most planned entries
 * allowed is about 40 MB; this leaves room for long paths.
 */
const MAX_NOTE_JSON_LENGTH = 64 * 1024 * 1024;

/**
 * Put in front of the note text before signing, so a note's signature can never be mistaken for
 * a signature the same key made for something else, such as a TLS handshake.
 */
const SIGNATURE_CONTEXT = 'prism-note\n';

/**
 * A note as it travels and is stored: the note's exact text, the signer's public key and the
 * signature over that text.
 *
 * The note stays as text rather than an object so the signature covers the very bytes that were
 * signed; re-encoding an object could order or space it differently and break the signature.
 */
export const SignedNoteSchema = strictObject({
  /** The note, as JSON text. */
  noteJson: pipe(string(), nonEmpty(), maxLength(MAX_NOTE_JSON_LENGTH)),
  /** The signature over `SIGNATURE_CONTEXT` followed by `noteJson`, in base64. */
  signature: Base64Field,
  /**
   * The signer's public key (DER SubjectPublicKeyInfo, base64). It is trusted only if its
   * fingerprint is the one pinned for the device at pairing.
   */
  signerKey: Base64Field,
});
export type SignedNote = InferOutput<typeof SignedNoteSchema>;

/** The paired device a note should come from, as the host recorded it at pairing. */
export interface ExpectedSigner {
  deviceId: string;
  /** The pinned `sha256:<hex>` fingerprint of the device's public key. */
  publicKeyFingerprint: string;
}

export type ReadSignedNoteResult =
  | ReadNoteResult
  /** The note was signed by a key other than the device's pinned one. */
  | { kind: 'wrong-key' }
  /** The signature doesn't match the note text: it was changed after signing. */
  | { kind: 'bad-signature' }
  /** The note names a different device than the one whose key signed it. */
  | { kind: 'wrong-device'; noteDeviceId: string };

/** Signs a note with the device's paired key. Throws if the note isn't valid. */
export function signNote(options: {
  identity: Pick<DeviceIdentity, 'privateKeyPem' | 'publicKeyDer'>;
  note: Note;
}): SignedNote {
  const note = parseProtocolMessage(NoteSchema, options.note);
  const noteJson = JSON.stringify(note);
  const privateKey = createPrivateKey(options.identity.privateKeyPem);
  const signature = sign(digestFor(privateKey), signedBytes(noteJson), privateKey);
  return {
    noteJson,
    signature: signature.toString('base64'),
    signerKey: Buffer.from(options.identity.publicKeyDer).toString('base64'),
  };
}

/**
 * Checks a received note: its shape, that the device's pinned key signed it unchanged, its
 * format version and its fields, in that order. Never throws.
 */
export function readSignedNote(options: {
  signedNote: unknown;
  signer: ExpectedSigner;
}): ReadSignedNoteResult {
  const envelope = safeParse(SignedNoteSchema, options.signedNote);
  if (!envelope.success) {
    return { issues: envelope.issues.map((issue) => issue.message), kind: 'malformed' };
  }
  const { noteJson, signature, signerKey } = envelope.output;

  const signerKeyDer = Buffer.from(signerKey, 'base64');
  if (!fingerprintsEqual(fingerprintSpkiDer(signerKeyDer), options.signer.publicKeyFingerprint)) {
    return { kind: 'wrong-key' };
  }
  if (!isSignatureValid({ noteJson, signature, signerKeyDer })) {
    return { kind: 'bad-signature' };
  }

  const result = readNote(parseJson(noteJson));
  if (result.kind === 'valid' && result.note.deviceId !== options.signer.deviceId) {
    return { kind: 'wrong-device', noteDeviceId: result.note.deviceId };
  }
  return result;
}

function isSignatureValid(options: {
  noteJson: string;
  signature: string;
  signerKeyDer: Buffer;
}): boolean {
  try {
    const publicKey = createPublicKey({ format: 'der', key: options.signerKeyDer, type: 'spki' });
    return verify(
      digestFor(publicKey),
      signedBytes(options.noteJson),
      publicKey,
      Buffer.from(options.signature, 'base64'),
    );
  } catch {
    // A key that doesn't decode can't have made a valid signature.
    return false;
  }
}

/** Ed25519 hashes internally and takes no digest name; ECDSA P-256 keys sign a SHA-256 hash. */
function digestFor(key: KeyObject): string | null {
  return key.asymmetricKeyType === 'ed25519' ? null : 'sha256';
}

function signedBytes(noteJson: string): Buffer {
  return Buffer.from(`${SIGNATURE_CONTEXT}${noteJson}`, 'utf8');
}

/** Parses JSON text, returning `undefined` for text that isn't JSON so the schema reports it. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
