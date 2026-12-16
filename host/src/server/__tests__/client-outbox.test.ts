import { pairAndConfigureLibrary } from '#__tests__/test-media';
import { closeHostDatabase, HOST_DB_FILE_NAME, openHostDatabase } from '#database/open';
import { startPrismHost } from '#index';
import { updateHostRole } from '#repositories/host-identity';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import {
  Catalog,
  type NoteSigner,
  outboxFileBeside,
  prepareHostCatalog,
  STANDALONE_ROOT,
} from '@prism/catalog';
import {
  exchangeNotes,
  type ExchangeOutbox,
  type generateDeviceIdentity,
  Http2SyncClient,
  type NoteExchange,
  uploadFile,
} from '@prism/sync';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// A Mac's outbox and Prism Host's primary, end to end in one process: notes and an added file go
// from a real outbox, through `@prism/sync`'s client steps, to a primary that applies and files
// them, and the results come back into the outbox. The host worker runs the same steps on a timer.

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

const HOST_OPTIONS = {
  announce: false,
  heartbeatIntervalMs: 0,
  host: '127.0.0.1',
  inProcessCatalog: true,
  port: 0,
  snapshotIntervalMs: 0,
} as const;

const DEVICE_ID = 'owner-mac';

/** Makes the host at `dataDir`, which must be stopped, the library's primary. */
function makePrimary(dataDir: string): void {
  const db = openHostDatabase(path.join(dataDir, HOST_DB_FILE_NAME));
  try {
    updateHostRole(db, 'primary');
  } finally {
    closeHostDatabase(db);
  }
}

/** A Mac's per-host catalog with its outbox, as the host worker opens it. */
function openClientCatalog(folder: string): Catalog {
  const file = path.join(folder, 'host-library.db');
  const prepared = prepareHostCatalog(file);
  return Catalog.inProcess(
    { ...prepared.files, outbox: { file: outboxFileBeside(file) } },
    STANDALONE_ROOT,
    { views: false },
  );
}

/** The outbox as the exchange uses it. */
function exchangeOutboxOf(catalog: Catalog): ExchangeOutbox {
  return {
    noteResultsThrough: () => catalog.call('noteResultsThrough'),
    notesToSend: (options) => catalog.call('notesToSend', options),
    recordNoteResults: (results) => catalog.call('recordNoteResults', results),
  };
}

function signerOf(identity: ReturnType<typeof generateDeviceIdentity>): NoteSigner {
  return {
    deviceId: DEVICE_ID,
    privateKeyPem: identity.privateKeyPem,
    publicKeyDer: identity.publicKeyDer,
  };
}

/**
 * Exchanges notes and uploads what waits, as the host worker does, until the host has answered
 * every note in the outbox.
 */
async function exchangeUntilAnswered(options: {
  catalog: Catalog;
  client: Http2SyncClient;
  applierIdle: () => Promise<void>;
}): Promise<NoteExchange[]> {
  const { catalog, client, applierIdle } = options;
  const exchanges: NoteExchange[] = [];
  let sentThrough = 0;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const exchange = await exchangeNotes({
      client,
      outbox: exchangeOutboxOf(catalog),
      sentThrough,
    });
    exchanges.push(exchange);
    ({ sentThrough } = exchange);
    if ((await catalog.call('outboxSummary')).waitingNotes === 0) {
      return exchanges;
    }
    for (const add of await catalog.call('addsToUpload', 10)) {
      await uploadFile({
        client,
        file: { contentHash: add.contentHash, localPath: add.localPath, sizeBytes: add.size },
        pieceBytes: 4,
      });
    }
    await applierIdle();
  }
  throw new Error('The host never answered every note.');
}

describe('a client’s outbox and the primary host', () => {
  it(
    'sends notes, uploads an added file in pieces, and records what the host did with each',
    { timeout: 60_000 },
    async () => {
      const dataDir = makeTrackedTempDir(tempDirs, 'prism-outbox-host-data-');
      const libraryRoot = makeTrackedTempDir(tempDirs, 'prism-outbox-photos-');
      const clientFolder = makeTrackedTempDir(tempDirs, 'prism-outbox-mac-');
      await writeFile(path.join(libraryRoot, 'a.bin'), Buffer.alloc(64, 1));
      await writeFile(path.join(libraryRoot, 'c.bin'), Buffer.alloc(32, 2));
      await mkdir(path.join(libraryRoot, 'Trips'));

      const setup = await startPrismHost({ ...HOST_OPTIONS, dataDir });
      const { client: setupClient, ownerIdentity } = await pairAndConfigureLibrary(
        setup,
        libraryRoot,
        DEVICE_ID,
      );
      await setupClient.close();
      await setup.close();
      makePrimary(dataDir);

      const host = await startPrismHost({ ...HOST_OPTIONS, dataDir });
      const client = await Http2SyncClient.connect({
        clientIdentity: ownerIdentity,
        mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
        origin: host.origin,
      });
      const catalog = openClientCatalog(clientFolder);
      try {
        await host.library?.waitUntilReady();
        const signer = signerOf(ownerIdentity);
        const fileA = await stat(path.join(libraryRoot, 'a.bin'));
        await catalog.call('addNote', {
          edit: {
            file: {
              afterOwnNote: null,
              contentFingerprint: null,
              fileIdHint: null,
              modifiedTimeMs: fileA.mtimeMs,
              path: 'a.bin',
              sizeBytes: fileA.size,
            },
            kind: 'rename-file',
            newName: 'b.bin',
          },
          signer,
        });
        // A note made against a file that has changed since, as the size says: set aside.
        const fileC = await stat(path.join(libraryRoot, 'c.bin'));
        await catalog.call('addNote', {
          edit: {
            file: {
              afterOwnNote: null,
              contentFingerprint: null,
              fileIdHint: null,
              modifiedTimeMs: fileC.mtimeMs,
              path: 'c.bin',
              sizeBytes: fileC.size + 1,
            },
            kind: 'rename-file',
            newName: 'd.bin',
          },
          signer,
        });
        const added = Buffer.from('a photo added on the Mac');
        const localPath = path.join(clientFolder, 'waiting', 'new.bin');
        await mkdir(path.dirname(localPath), { recursive: true });
        await writeFile(localPath, added);
        await catalog.call('addFile', {
          file: {
            contentHash: `sha256:${createHash('sha256').update(added).digest('hex')}`,
            fileName: 'new.bin',
            folderPath: 'Trips',
            kind: 'file',
            localPath,
            modifiedMs: Date.now(),
            sizeBytes: added.length,
          },
          signer,
        });

        const exchanges = await exchangeUntilAnswered({
          applierIdle: () => host.library?.primary?.notes.applier.whenIdle() ?? Promise.resolve(),
          catalog,
          client,
        });

        expect(exchanges[0]).toMatchObject({ refused: null, sentThrough: 3 });
        // Each later exchange sends nothing again, only asks for results.
        expect(exchanges.at(-1)?.sentThrough).toBe(3);
        expect(await readFile(path.join(libraryRoot, 'b.bin'))).toHaveLength(64);
        expect(await readFile(path.join(libraryRoot, 'Trips', 'new.bin'))).toEqual(added);
        expect(await readFile(path.join(libraryRoot, 'c.bin'))).toHaveLength(32);
        expect(await catalog.call('outboxSummary')).toEqual({
          setAsideNotes: 1,
          waitingAddBytes: 0,
          waitingAdds: 0,
          waitingNotes: 0,
        });
        expect(await catalog.call('noteResultsThrough')).toBe(3);
        expect(await catalog.call('setAsideNotes')).toMatchObject([
          { editKind: 'rename-file', path: 'c.bin', reason: 'changed-outside', sequence: 2 },
        ]);
      } finally {
        await catalog.close();
        await client.close();
        await host.close();
      }
    },
  );
});
