import type { HostDatabase } from '#database/open';
import { receiveNotes } from '#notes/receiving/note-intake';
import { listNoteResultsAfter } from '#repositories/note-results';
import { insertPairedDevice } from '#repositories/paired-devices';
import type { DeviceRole } from '@prism/shared';
import {
  createOpId,
  type DeviceIdentity,
  type FileIdentity,
  generateDeviceIdentity,
  type HybridTime,
  NOTE_FORMAT_VERSION,
  type NoteEdit,
  type NoteReceipt,
  type NoteResult,
  signNote,
} from '@prism/sync';
import { stat } from 'node:fs/promises';
import path from 'node:path';

// Paired devices that make, sign and send notes, and their results, for tests of the host's notes.
// It needs no library runtime, so tests of receiving notes stay light.

/** A paired device that makes and signs notes. */
export interface TestDevice {
  deviceId: string;
  identity: DeviceIdentity;
  /** Its next note's number. */
  nextSequence: number;
}

/** Cache generated keypairs by deviceId at module scope so tests avoid repeated ECDSA keygen. */
const cachedIdentities = new Map<string, DeviceIdentity>();

function getOrCreateTestIdentity(deviceId: string): DeviceIdentity {
  let identity = cachedIdentities.get(deviceId);
  if (!identity) {
    identity = generateDeviceIdentity({ commonName: deviceId });
    cachedIdentities.set(deviceId, identity);
  }
  return identity;
}

/** Pairs a device with `role` with the host whose database is `db`. */
export function pairDevice(
  db: HostDatabase,
  deviceId: string,
  role: DeviceRole = 'member',
): TestDevice {
  const identity = getOrCreateTestIdentity(deviceId);
  insertPairedDevice(db, {
    deviceId,
    lastSeenAtMs: null,
    name: deviceId,
    pairedAtMs: 0,
    publicKeyFingerprint: identity.fingerprint,
    revokedAtMs: null,
    role,
  });
  return { deviceId, identity, nextSequence: 1 };
}

/** The device's next note of `edit`, signed, at `clock` (by default the wall clock now). */
export function makeNote(device: TestDevice, edit: NoteEdit, clock?: HybridTime) {
  const sequence = device.nextSequence;
  device.nextSequence += 1;
  return signNote({
    identity: device.identity,
    note: {
      clock: clock ?? { counter: 0, wallTimeMs: Date.now() },
      deviceId: device.deviceId,
      edit,
      formatVersion: NOTE_FORMAT_VERSION,
      opId: createOpId(),
      sequence,
    },
  });
}

/** Sends `notes` from `device` to the host, as its notes route does, arriving at `nowMs`. */
export function sendNotes(
  db: HostDatabase,
  device: TestDevice,
  notes: ReturnType<typeof makeNote>[],
  nowMs = Date.now(),
): NoteReceipt[] {
  return receiveNotes({
    db,
    device: { deviceId: device.deviceId, publicKeyFingerprint: device.identity.fingerprint },
    nowMs,
    signedNotes: notes,
  });
}

/** Every result kept for `device`. */
export function resultsOf(db: HostDatabase, device: TestDevice): NoteResult[] {
  return listNoteResultsAfter(db, { afterSequence: 0, deviceId: device.deviceId, limit: 10_000 });
}

/** The file at `id` in `root` as a device sees it, for a note to say what it saw. */
export async function identityOf(root: string, id: string): Promise<FileIdentity> {
  const stats = await stat(path.join(root, ...id.split('/')));
  return {
    afterOwnNote: null,
    contentFingerprint: null,
    fileIdHint: null,
    modifiedTimeMs: stats.mtimeMs,
    path: id,
    sizeBytes: stats.size,
  };
}
