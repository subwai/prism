import { closeHostDatabase, type HostDatabase, openHostDatabase } from '#database/open';
import { HostEventBroadcaster } from '#library/event-broadcaster';
import { HostLibraryRuntime } from '#library/host-library';
import type { HostNotes } from '#notes/host-notes';
import { receiveNotes } from '#notes/receiving/note-intake';
import { makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import { listNoteResultsAfter } from '#repositories/note-results';
import { insertPairedDevice } from '#repositories/paired-devices';
import { readVolumeIdentity } from '@prism/library';
import {
  createOpId,
  type DeviceIdentity,
  type DeviceRole,
  type FileIdentity,
  generateDeviceIdentity,
  type HybridTime,
  NOTE_FORMAT_VERSION,
  type NoteEdit,
  type NoteReceipt,
  type NoteResult,
  signNote,
} from '@prism/sync';
import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { onTestFinished } from 'vitest';

// A primary host's library on temp folders, with its notes, for tests of the note applier: the
// real library runtime, catalog and safe writer, with the host database in memory.

const require = createRequire(import.meta.url);

/** The test media files, by name. */
export const MEDIA = {
  clip: require.resolve('@prism/test-media/clip.mp4'),
  photo: require.resolve('@prism/test-media/landscape.jpg'),
  smallPhoto: require.resolve('@prism/test-media/small.jpg'),
} as const;

/** What a library's file holds: a copy of the file at a path, such as a test media file, or bytes. */
export type FileContent = string | Buffer;

/** A paired device that makes and signs notes. */
export interface TestDevice {
  deviceId: string;
  identity: DeviceIdentity;
  /** Its next note's number. */
  nextSequence: number;
}

/** Writes `files`, by library path, into the folder `root`. */
export async function writeLibraryFiles(
  root: string,
  files: Record<string, FileContent>,
): Promise<void> {
  for (const [id, content] of Object.entries(files)) {
    const file = path.join(root, ...id.split('/'));
    // oxlint-disable-next-line no-await-in-loop -- a few files, set up in order
    await mkdir(path.dirname(file), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop
    await (typeof content === 'string' ? copyFile(content, file) : writeFile(file, content));
  }
}

/** A primary host's library at a temp root holding `files`, opened and read into its catalog. */
export async function openPrimaryLibrary(
  files: Record<string, FileContent>,
  options: { dataDir?: string; root?: string; hostDb?: HostDatabase; nowMs?: () => number } = {},
) {
  const root = options.root ?? (await makeTempFolder('prism-notes-library-'));
  await writeLibraryFiles(root, files);
  const hostDb = options.hostDb ?? openHostDatabase(':memory:');
  const dataDir = options.dataDir ?? (await makeTempFolder('prism-notes-data-'));
  const events = new HostEventBroadcaster({ heartbeatIntervalMs: 0 });
  const runtime = await HostLibraryRuntime.open({
    dataDir,
    events,
    hostDb,
    hostRole: 'primary',
    // As a host set up on this folder checks it, which also tells the library it is on a host.
    identityCheck: { kind: 'volume', ...(await readVolumeIdentity(root)) },
    inProcessCatalog: true,
    libraryId: 'test-library',
    libraryRootPath: root,
    nowMs: options.nowMs,
    snapshotIntervalMs: 0,
  });
  let isClosed = false;
  const close = async () => {
    if (isClosed) {
      return;
    }
    isClosed = true;
    await runtime.close();
    events.close();
  };
  onTestFinished(async () => {
    await close();
    if (!options.hostDb) {
      closeHostDatabase(hostDb);
    }
  });
  await runtime.waitUntilReady();
  const notes = runtime.notes as HostNotes;
  await notes.applier.whenIdle();
  return { close, dataDir, hostDb, notes, root, runtime };
}

/** Pairs a device with `role` with the host whose database is `db`. */
export function pairDevice(
  db: HostDatabase,
  deviceId: string,
  role: DeviceRole = 'member',
): TestDevice {
  const identity = generateDeviceIdentity({ commonName: deviceId });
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

/** Sends `notes` from `device` to the host, as its notes route does. */
export function sendNotes(
  db: HostDatabase,
  device: TestDevice,
  notes: ReturnType<typeof makeNote>[],
): NoteReceipt[] {
  return receiveNotes({
    db,
    device: { deviceId: device.deviceId, publicKeyFingerprint: device.identity.fingerprint },
    nowMs: Date.now(),
    signedNotes: notes,
  });
}

/** Applies every note that can be applied now. */
export async function applyNotes(notes: HostNotes): Promise<void> {
  notes.applier.wake();
  await notes.applier.whenIdle();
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
