import { testTempDirectory } from '#photos/host-worker/__tests__/loopback-wire';
import { createMemoryCatalogStore } from '#photos/host-worker/__tests__/memory-catalog-store';
import { HostEdits } from '#photos/host-worker/host-edits';
import { HostViews } from '#photos/host-worker/views';
import type { NoteSigner } from '@prism/catalog';
import { emptyFilter, type PhotoEntry, type ViewSpec } from '@prism/shared';
import {
  ContentHasher,
  fingerprintSpkiDer,
  generateDeviceIdentity,
  hashTrashPlan,
  type Note,
  readSignedNote,
} from '@prism/sync';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

const identity = generateDeviceIdentity({ commonName: 'laptop' });
const SIGNER: NoteSigner = {
  deviceId: 'laptop',
  privateKeyPem: identity.privateKeyPem,
  publicKeyDer: identity.publicKeyDer,
};

function fileEntry(id: string, size: number): PhotoEntry {
  const name = path.posix.basename(id);
  return {
    id,
    kind: 'image',
    metadata: { accessedMs: 1000, createdMs: 1000, modifiedMs: 2000, size },
    name,
    parentId: path.posix.dirname(id),
  };
}

function folderEntry(id: string): PhotoEntry {
  return { id, kind: 'directory', name: path.posix.basename(id), parentId: path.posix.dirname(id) };
}

const WHOLE_TRIPS: ViewSpec = {
  descending: false,
  directoryId: 'Trips',
  filter: emptyFilter(),
  recursive: true,
  search: '',
  show: 'all',
  sort: 'name',
  suggesting: false,
};

/** A host library's in-memory catalog holding `Trips/a.jpg` and `Trips/b.jpg`, and its edits. */
async function hostLibrary(options: { readSigner?: () => Promise<NoteSigner> } = {}) {
  const dir = await testTempDirectory('prism-host-edits-');
  const catalogStore = createMemoryCatalogStore({
    outboxFile: path.join(dir, 'outbox.db'),
    views: true,
  });
  const views = new HostViews(catalogStore);
  const addedFilesFolder = path.join(dir, 'library.added');
  let notesAdded = 0;
  const edits = new HostEdits({
    addedFilesFolder,
    catalogStore,
    onOutboxChanged: () => {
      notesAdded += 1;
    },
    readOnlyReason: () => null,
    readSigner: options.readSigner ?? (() => Promise.resolve(SIGNER)),
    views,
  });
  onTestFinished(async () => {
    views.closeAll();
    await catalogStore.close();
  });
  await catalogStore.withCatalog(async (catalog) => {
    catalog.write({
      entries: [folderEntry('Trips'), fileEntry('Trips/a.jpg', 100), fileEntry('Trips/b.jpg', 200)],
      kind: 'list',
    });
    catalog.write({ folderId: 'Trips', kind: 'markIndexed' });
    await catalog.committed();
  });
  /** The notes waiting in the outbox, as the host will read them. */
  async function sentNotes(): Promise<Note[]> {
    const notes = await catalogStore.withCatalog((catalog) =>
      catalog.call('notesToSend', { afterSequence: 0, limit: 100 }),
    );
    return notes.map(({ signedNote }) => {
      const read = readSignedNote({
        signedNote,
        signer: {
          deviceId: 'laptop',
          publicKeyFingerprint: fingerprintSpkiDer(Buffer.from(identity.publicKeyDer)),
        },
      });
      if (read.kind !== 'valid') {
        throw new Error(`Unreadable note: ${read.kind}`);
      }
      return read.note;
    });
  }
  return {
    addedFilesFolder,
    catalogStore,
    dir,
    edits,
    notesAdded: () => notesAdded,
    sentNotes,
    views,
  };
}

describe('edits in a host library', () => {
  it('rate and rename through notes that name the file as this Mac saw it, and show at once', async () => {
    const library = await hostLibrary();

    const rated = await library.edits.rate('Trips/a.jpg', 4);
    const renamed = await library.edits.rename('Trips/b.jpg', 'beach.jpg');
    await library.edits.rate('Trips', 2);

    expect(rated).toMatchObject({ id: 'Trips/a.jpg', rating: 4 });
    // A rename keeps the entry's ID until the catalog catches up, and shows the new name.
    expect(renamed).toEqual({
      changes: [],
      entry: expect.objectContaining({ id: 'Trips/b.jpg', name: 'beach.jpg' }),
    });
    expect((await library.sentNotes()).map(({ edit }) => edit)).toEqual([
      {
        file: {
          afterOwnNote: null,
          contentFingerprint: null,
          fileIdHint: null,
          modifiedTimeMs: 2000,
          path: 'Trips/a.jpg',
          sizeBytes: 100,
        },
        kind: 'rate-file',
        rating: 4,
      },
      expect.objectContaining({ kind: 'rename-file', newName: 'beach.jpg' }),
      { folder: { fileIdHint: null, path: 'Trips' }, kind: 'rate-folder', rating: 2 },
    ]);
    expect(library.notesAdded()).toBe(3);
  });

  it('send a view to the Trash as one note that plans every entry it moves', async () => {
    const library = await hostLibrary();
    const view = await library.views.open(WHOLE_TRIPS);
    const choices = {
      decisions: {},
      defaults: { conflict: 'keep', empty: 'trash', inside: 'trash', leftover: 'keep' },
      depth: 'deep',
    } as const;

    const summary = await library.edits.trashView(view.viewId, view.version, choices);

    expect(summary).toEqual({
      destination: 'prism',
      moved: 0,
      runId: null,
      skipped: 0,
      trashed: 2,
    });
    const [note] = await library.sentNotes();
    expect(note?.edit).toMatchObject({
      kind: 'trash',
      planHash: hashTrashPlan(['Trips/a.jpg', 'Trips/b.jpg']),
      plannedEntries: [
        expect.objectContaining({ path: 'Trips/a.jpg', sizeBytes: 100 }),
        expect.objectContaining({ path: 'Trips/b.jpg', sizeBytes: 200 }),
      ],
      scope: { depth: 'deep', filter: {}, folderPath: 'Trips', search: '' },
    });
    // The entries leave the view at once, through the outbox.
    const after = await library.views.open(WHOLE_TRIPS);
    expect(after.count).toBe(0);
  });

  it('add photos by copying them aside, hashed, and show them where they will go', async () => {
    const library = await hostLibrary();
    const photo = path.join(library.dir, 'from-card.JPG');
    const notes = path.join(library.dir, 'notes.txt');
    await writeFile(photo, 'a photo from a camera card');
    await writeFile(notes, 'not a photo');

    const result = await library.edits.addFiles('Trips', [photo, notes]);

    expect(result).toEqual({ added: 1, skipped: ['notes.txt'] });
    const [copy] = await readdir(library.addedFilesFolder);
    expect(copy).toMatch(/\.jpg$/u);
    const bytes = await readFile(path.join(library.addedFilesFolder, copy ?? ''));
    expect(bytes.toString()).toBe('a photo from a camera card');
    const [note] = await library.sentNotes();
    const hasher = new ContentHasher();
    hasher.update(bytes);
    expect(note?.edit).toEqual({
      contentHash: hasher.finish(),
      fileName: 'from-card.JPG',
      folderPath: 'Trips',
      kind: 'add-file',
      sizeBytes: bytes.length,
    });
    const view = await library.views.open({ ...WHOLE_TRIPS, show: 'media' });
    const rows = await library.views.rows(view.viewId, view.version, 0, 10);
    expect(rows?.map(({ name }) => name)).toEqual(['a.jpg', 'b.jpg', 'from-card.JPG']);
  });

  it('copies nothing when reading the signer fails', async () => {
    const library = await hostLibrary({
      readSigner: () => Promise.reject(new Error('Keychain locked.')),
    });
    const photo = path.join(library.dir, 'from-card.jpg');
    await writeFile(photo, 'a photo from a camera card');

    await expect(library.edits.addFiles('Trips', [photo])).rejects.toThrow('Keychain locked.');
    await expect(stat(library.addedFilesFolder)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(library.notesAdded()).toBe(0);
  });

  it('deletes the copied file in .added when recording the outbox note fails', async () => {
    const library = await hostLibrary();
    const photo = path.join(library.dir, 'from-card.jpg');
    await writeFile(photo, 'a photo from a camera card');

    await library.catalogStore.withCatalog((catalog) => {
      const originalCall = catalog.call.bind(catalog);
      vi.spyOn(catalog, 'call').mockImplementation(((method: string, ...args: unknown[]) => {
        if (method === 'addFile') {
          return Promise.reject(new Error('Outbox disk full.'));
        }
        return (originalCall as (...callArgs: unknown[]) => unknown)(method, ...args);
      }) as typeof catalog.call);
      return Promise.resolve();
    });

    await expect(library.edits.addFiles('Trips', [photo])).rejects.toThrow('Outbox disk full.');
    await expect(readdir(library.addedFilesFolder)).resolves.toEqual([]);
    expect(library.notesAdded()).toBe(0);
  });
});
