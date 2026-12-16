import { explainPlans } from '#__tests__/query-plans';
import { catalogDatabase } from '#database/catalog-database';
import { closeConnections, writerConnections } from '#database/connections';
import { outboxFileBeside } from '#database/outbox/open';
import { entrySortKey } from '#repositories/entries/sort-keys';
import { registerLibrary } from '#repositories/libraries';
import {
  confirmAdds,
  countUnfiledAdds,
  deleteAddOf,
  deleteAdds,
  insertAdd,
  pendingAddAt,
  pendingAddsByNumber,
  pendingAddsIn,
  settledAdds,
  unfiledAdds,
} from '#repositories/outbox/adds';
import { readDeviceNumbering, saveDeviceNumbering } from '#repositories/outbox/device';
import {
  deleteNoteEntries,
  foldersHoldingChangedFolders,
  insertNoteEntries,
  pendingCatalogEdits,
  pendingEditsAt,
  pendingFolderEdits,
  pendingTrashedEntries,
} from '#repositories/outbox/note-entries';
import {
  confirmNotesThrough,
  countUnconfirmedNotes,
  deleteNotes,
  firstUnconfirmedSequence,
  insertNote,
  noteJsonOf,
  settledNoteSequences,
  unconfirmedNotes,
} from '#repositories/outbox/notes';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const CHANGE = { changeNumber: 5, epoch: 'epoch' };
const ADD = {
  contentHash: 'sha256:0123456789abcdef',
  folderPath: 'Trips',
  kind: 1,
  localPath: '/tmp/a.jpg',
  modifiedMs: 1,
  name: 'a.jpg',
  opId: 'op',
  size: 1,
};

/** A catalog's writer connection, with its outbox attached, as the writer opens it. */
function attachedCatalog() {
  const folder = mkdtempSync(path.join(tmpdir(), 'outbox-plans-'));
  const file = path.join(folder, 'host.db');
  const outbox = { file: outboxFileBeside(file) };
  const connections = writerConnections({ file, kind: 'standalone', outbox });
  onTestFinished(() => {
    closeConnections(connections);
    rmSync(folder, { force: true, recursive: true });
  });
  const db = catalogDatabase(connections.index);
  return { database: connections.index, db, library: registerLibrary(db, '/') };
}

/** Whether `plan` reads a table whole, rather than searching an index, or sorts what it read. */
function readsWhole(plan: string) {
  return /SCAN (?<whole>entries|folders|notes|note_entries|adds)$|SCAN (?<large>entries|folders)\b|TEMP B-TREE/mu.test(
    plan,
  );
}

test('every outbox query searches the index it names, and never reads a table whole', () => {
  const { database, db, library } = attachedCatalog();
  const signedNote = { noteJson: '{}', signature: 'AA==', signerKey: 'AA==' };
  const cases: { indexes: string[]; run: () => unknown }[] = [
    {
      indexes: ['notes_unconfirmed'],
      run: () => unconfirmedNotes(db, { afterSequence: 0, limit: 10 }),
    },
    { indexes: ['notes_unconfirmed'], run: () => firstUnconfirmedSequence(db) },
    { indexes: ['notes_unconfirmed'], run: () => countUnconfirmedNotes(db) },
    { indexes: ['adds_unconfirmed'], run: () => unfiledAdds(db, 10) },
    { indexes: ['adds_unconfirmed'], run: () => countUnfiledAdds(db) },
    { indexes: ['notes_unconfirmed'], run: () => confirmNotesThrough(db, 1, CHANGE) },
    { indexes: ['INTEGER PRIMARY KEY'], run: () => noteJsonOf(db, 1) },
    { indexes: ['notes_confirmed'], run: () => settledNoteSequences(db) },
    {
      indexes: ['folders_path', 'entries_name'],
      run: () =>
        insertNoteEntries(db, {
          changes: [{ folderPath: '.', kind: 'trash', name: 'a' }],
          library,
          sequence: 1,
        }),
    },
    {
      indexes: ['note_entries_place'],
      run: () => pendingEditsAt(db, [{ folderPath: '.', name: 'a' }]),
    },
    {
      indexes: ['note_entries_kind', 'folders_path', 'entries_name'],
      run: () => pendingCatalogEdits(db, library, 'rating'),
    },
    {
      indexes: [
        'note_entries_kind',
        'note_entries_trashed_folders',
        'folders_path',
        'entries_name',
        'entries_parent',
      ],
      run: () => pendingTrashedEntries(db, library),
    },
    {
      indexes: ['note_entries_renamed_folders', 'note_entries_trashed_folders'],
      run: () => pendingFolderEdits(db),
    },
    {
      indexes: ['sqlite_autoindex_note_entries_1'],
      run: () => foldersHoldingChangedFolders(db, 1),
    },
    { indexes: ['sqlite_autoindex_note_entries_1'], run: () => deleteNoteEntries(db, [1]) },
    {
      indexes: ['adds_place', 'folders_path', 'entries_name'],
      run: () => pendingAddsIn(db, library, { directoryId: 'Trips', recursive: true }),
    },
    {
      indexes: ['adds_place', 'folders_path', 'entries_name'],
      run: () => pendingAddAt(db, library, { folderPath: 'Trips', name: 'a.jpg' }),
    },
    {
      indexes: ['folders_path', 'entries_name'],
      run: () => pendingAddsByNumber(db, library, [1]),
    },
    { indexes: ['sqlite_autoindex_adds_1'], run: () => confirmAdds(db, ['op'], CHANGE) },
    { indexes: ['adds_confirmed'], run: () => settledAdds(db) },
    { indexes: ['sqlite_autoindex_adds_1'], run: () => deleteAddOf(db, 'op') },
  ];
  // Rows to read, so each query runs as it would.
  saveDeviceNumbering(db, { clock: { counter: 0, wallTimeMs: 0 }, deviceId: 'd', lastSequence: 1 });
  insertNote(db, { opId: 'o', sequence: 1, signedNote });
  insertAdd(db, ADD);
  for (const { indexes, run } of cases) {
    const plans = explainPlans(database, run).join('\n');
    for (const index of indexes) {
      expect(plans, String(run)).toContain(index);
    }
    expect(readsWhole(plans), plans).toBe(false);
  }
  expect(readDeviceNumbering(db)).toMatchObject({ lastSequence: 1 });
});

test('the whole library’s pending adds are read through their index, which holds them all', () => {
  const { database, db, library } = attachedCatalog();
  const plans = explainPlans(database, () =>
    pendingAddsIn(db, library, { directoryId: '.', recursive: true }),
  ).join('\n');
  expect(plans).toContain('SCAN adds USING INDEX adds_place');
});

test('removing notes and adds searches them by number', () => {
  const { database, db } = attachedCatalog();
  const plans = explainPlans(database, () => {
    deleteNotes(db, [1]);
    deleteAdds(db, [1]);
  }).join('\n');
  expect(plans).toContain('SEARCH notes USING INTEGER PRIMARY KEY');
  expect(plans).toContain('SEARCH adds USING INTEGER PRIMARY KEY');
});

test('placing an entry in an order reads its sort key by number, and its folder’s by number', () => {
  const { database, db } = attachedCatalog();
  const plans = explainPlans(database, () => {
    entrySortKey(db, { entry: 1, recursive: false, sort: 'name' });
    entrySortKey(db, { entry: 1, recursive: true, sort: 'name' });
    entrySortKey(db, { entry: 1, recursive: true, sort: 'taken' });
  });
  for (const plan of plans) {
    expect(plan).toMatch(/SEARCH entries USING INTEGER PRIMARY KEY/u);
    expect(readsWhole(plan), plan).toBe(false);
  }
});
