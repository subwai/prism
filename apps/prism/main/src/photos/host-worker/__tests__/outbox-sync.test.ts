import { testTempDirectory } from '#photos/host-worker/__tests__/loopback-wire';
import { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { HostEdits } from '#photos/host-worker/host-edits';
import { OutboxSync } from '#photos/host-worker/outbox-sync';
import { HostViews } from '#photos/host-worker/views';
import { Catalog } from '@prism/catalog';
import type { PhotoEntry } from '@prism/shared';
import {
  generateDeviceIdentity,
  type JsonRequestOptions,
  NOTE_API_PATHS,
  type NoteResult,
  PRISM_HEADERS,
  type SignedNote,
  type StreamRequestOptions,
  type SyncTransportClient,
} from '@prism/sync';
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { describe, expect, it, onTestFinished } from 'vitest';

const identity = generateDeviceIdentity({ commonName: 'laptop' });
const CHANGE = { changeNumber: 1, epoch: 'epoch-1' };

/**
 * A primary host in a few lines: it keeps every note, applies each at once, files an add once its
 * upload is whole, and answers results in order.
 */
function fakePrimary() {
  const notes: { sequence: number; opId: string; isAdd: boolean }[] = [];
  const uploads = new Map<string, number>();
  const asked: string[] = [];
  function resultOf(note: (typeof notes)[number]): NoteResult {
    return {
      change: CHANGE,
      opId: note.opId,
      outcome: note.isAdd ? { entry: 9, kind: 'filed', path: 'new.jpg' } : { kind: 'applied' },
      sequence: note.sequence,
    };
  }
  const client = {
    openStream: async (options: StreamRequestOptions) => {
      asked.push(`upload from ${String(options.headers?.[PRISM_HEADERS.uploadOffset])}`);
      const bytes = await buffer(options.body as Readable);
      uploads.set(options.path, (uploads.get(options.path) ?? 0) + bytes.length);
      return {
        body: Readable.from([JSON.stringify({ kind: 'verified' })]),
        close: () => null,
        headers: {},
        status: 200,
      };
    },
    requestJson: (options: JsonRequestOptions<unknown>) => {
      asked.push(options.path);
      if (options.path === NOTE_API_PATHS.notes) {
        const sent = (options.body as { notes: SignedNote[] }).notes;
        const receipts = sent.map((signed) => {
          const note = JSON.parse(signed.noteJson) as {
            edit: { kind: string };
            opId: string;
            sequence: number;
          };
          notes.push({
            isAdd: note.edit.kind === 'add-file',
            opId: note.opId,
            sequence: note.sequence,
          });
          return { kind: 'kept', opId: note.opId, sequence: note.sequence };
        });
        return Promise.resolve({ body: { receipts }, headers: {}, status: 200 });
      }
      if (options.path === NOTE_API_PATHS.notesResults) {
        const { afterSequence } = options.body as { afterSequence: number };
        // An add waits for its upload, and so does every note after it.
        const firstUnfiled = notes.findIndex((note) => note.isAdd && uploads.size === 0);
        const applied = firstUnfiled === -1 ? notes : notes.slice(0, firstUnfiled);
        const results = applied
          .filter((note) => note.sequence > afterSequence)
          .map((note) => resultOf(note));
        const waiting =
          firstUnfiled === -1
            ? { kind: 'nothing-waiting' }
            : { kind: 'waiting-for-upload', opId: notes[firstUnfiled]?.opId };
        return Promise.resolve({ body: { results, waiting }, headers: {}, status: 200 });
      }
      // How much of an upload the host has: none yet.
      return Promise.resolve({
        body: { kind: 'receiving', receivedBytes: 0 },
        headers: {},
        status: 200,
      });
    },
  } as unknown as SyncTransportClient;
  return { asked, client, uploads };
}

async function hostLibraryWithOutbox(options: {
  getClient: () => SyncTransportClient | null;
  hostTakesNotes: () => boolean;
}) {
  const dir = await testTempDirectory('prism-outbox-sync-');
  const catalogStore = new HostCatalogStore({
    catalogFile: path.join(dir, 'library.db'),
    connect: (files, root) => Catalog.inProcess(files, root, { views: false }),
  });
  const addedFilesFolder = path.join(dir, 'library.added');
  const outbox = new OutboxSync({
    addedFilesFolder,
    catalogStore,
    getClient: options.getClient,
    hostTakesNotes: options.hostTakesNotes,
    keepAddedFile: () => Promise.resolve(false),
    lookDelaysMs: { busy: 5, waiting: 5 },
  });
  const views = new HostViews(catalogStore);
  const edits = new HostEdits({
    addedFilesFolder,
    catalogStore,
    editing: { kind: 'allowed' },
    onOutboxChanged: () => outbox.wake(),
    readSigner: () =>
      Promise.resolve({
        deviceId: 'laptop',
        privateKeyPem: identity.privateKeyPem,
        publicKeyDer: identity.publicKeyDer,
      }),
    views,
  });
  onTestFinished(async () => {
    outbox.close();
    await outbox.whenIdle();
    views.closeAll();
    await catalogStore.close();
  });
  const photo: PhotoEntry = {
    id: 'a.jpg',
    kind: 'image',
    metadata: { accessedMs: 1, createdMs: 1, modifiedMs: 2000, size: 100 },
    name: 'a.jpg',
    parentId: '.',
  };
  await catalogStore.withCatalog(async (catalog) => {
    catalog.write({ entries: [photo], kind: 'list' });
    await catalog.committed();
  });
  return { addedFilesFolder, catalogStore, dir, edits, outbox };
}

/** Waits until the outbox sync's activity matches `check`. */
async function waitForActivity(
  outbox: OutboxSync,
  check: (activity: ReturnType<OutboxSync['activity']>) => boolean,
) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    await outbox.whenIdle();
    if (check(outbox.activity())) {
      return;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  throw new Error(`The outbox never got there: ${JSON.stringify(outbox.activity())}`);
}

describe('the outbox sync', () => {
  it('keeps edits waiting while the host is offline, and says so', async () => {
    const library = await hostLibraryWithOutbox({
      getClient: () => null,
      hostTakesNotes: () => true,
    });

    await library.edits.rate('a.jpg', 3);
    await library.outbox.whenIdle();

    expect(library.outbox.activity()).toEqual({
      setAsideEdits: 0,
      wait: { kind: 'host-offline' },
      waitingAddBytes: 0,
      waitingAdds: 0,
      waitingEdits: 1,
    });
  });

  it('sends nothing to a host that doesn’t take edits', async () => {
    const { asked, client } = fakePrimary();
    const library = await hostLibraryWithOutbox({
      getClient: () => client,
      hostTakesNotes: () => false,
    });

    await library.edits.rate('a.jpg', 3);
    await library.outbox.whenIdle();

    expect(asked).toEqual([]);
    expect(library.outbox.activity()?.wait).toMatchObject({ kind: 'refused' });
  });

  it('sends notes, uploads added files, and lets go of copies once the catalog holds them', async () => {
    const primary = fakePrimary();
    const library = await hostLibraryWithOutbox({
      getClient: () => primary.client,
      hostTakesNotes: () => true,
    });
    const photo = path.join(library.dir, 'new.jpg');
    await writeFile(photo, 'a new photo');

    await library.edits.addFiles('.', [photo]);
    await library.edits.rate('a.jpg', 5);
    await waitForActivity(library.outbox, (activity) => activity?.waitingEdits === 0);

    expect(primary.asked).toContain('upload from 0');
    expect([...primary.uploads.values()]).toEqual([11]);
    expect(library.outbox.activity()).toMatchObject({ wait: null, waitingAdds: 0 });
    // The copy waits until this Mac's catalog has caught up with the host's change. The fake
    // host's catalog has another epoch, which counts as caught up, as after a fresh snapshot.
    expect(await readdir(library.addedFilesFolder)).toHaveLength(1);
    await library.outbox.catalogUpdated();
    expect(await readdir(library.addedFilesFolder)).toEqual([]);
  });
});
