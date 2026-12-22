import type { HostDatabase } from '#database/open';
import { keepReceivedNote } from '#notes/device-sequence';
import type { PairedDeviceRecord } from '#repositories/paired-devices';
import { type NoteReceipt, readSignedNote, type SignedNote } from '@prism/sync';

// Takes in the notes a device sends: each is checked to be signed, unchanged, by the sending
// device's own paired key, and in a format this host reads, then committed for its turn before
// the device hears it was kept. Whether the device may edit at all is checked before this, by
// its role. A note's clock is checked when its turn comes, so one too far ahead is kept, and an
// owner can set it aside rather than it stopping the device's run for good.

/** What `receiveNotes` takes: who sent the notes, the notes, and the time they arrived. */
export interface ReceivedNotes {
  db: HostDatabase;
  /** The paired device that sent them, which must be the one that signed them. */
  device: Pick<PairedDeviceRecord, 'deviceId' | 'publicKeyFingerprint'>;
  signedNotes: readonly SignedNote[];
  nowMs: number;
}

/** Checks and keeps each sent note, and answers for each, in the order they were sent. */
export function receiveNotes(received: ReceivedNotes): NoteReceipt[] {
  return received.signedNotes.map((signedNote) => receiveNote(received, signedNote));
}

function receiveNote(received: ReceivedNotes, signedNote: SignedNote): NoteReceipt {
  const { db, device, nowMs } = received;
  const read = readSignedNote({ signedNote, signer: device });
  switch (read.kind) {
    case 'valid': {
      const { note } = read;
      const kept = keepReceivedNote(db, {
        deviceId: note.deviceId,
        opId: note.opId,
        receivedAtMs: nowMs,
        sequence: note.sequence,
        signedNote,
      });
      if (kept === 'sequence-taken') {
        return {
          detail: `Another note from this device is numbered ${note.sequence}. A copied device needs a new device ID.`,
          kind: 'refused',
          reason: 'sequence-taken',
        };
      }
      return { kind: kept, opId: note.opId, sequence: note.sequence };
    }
    case 'malformed': {
      return { detail: read.issues.join(' '), kind: 'refused', reason: 'malformed' };
    }
    case 'unknown-version': {
      return {
        detail: `This host can’t read notes of format ${read.formatVersion}. Update Prism Host.`,
        kind: 'refused',
        reason: 'unknown-version',
      };
    }
    case 'wrong-key': {
      return {
        detail: 'The note was signed by a key other than this device’s.',
        kind: 'refused',
        reason: 'wrong-key',
      };
    }
    case 'bad-signature': {
      return {
        detail: 'The note’s signature doesn’t match its text.',
        kind: 'refused',
        reason: 'bad-signature',
      };
    }
    case 'wrong-device': {
      return {
        detail: `The note names device ${read.noteDeviceId}, not the one that sent it.`,
        kind: 'refused',
        reason: 'wrong-device',
      };
    }
    default: {
      return read satisfies never;
    }
  }
}
