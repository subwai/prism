import { type CatalogDatabase, transaction } from '#database/catalog-database';
import { deleteAdds, type SettledAdd, settledAdds } from '#repositories/outbox/adds';
import { deleteNoteEntries } from '#repositories/outbox/note-entries';
import { deleteNotes, settledNoteSequences } from '#repositories/outbox/notes';

// A note or an add is settled once the primary host has confirmed it and this Mac's catalog has
// caught up with the change; see `repositories/queries/settled.ts`. Reads stop laying it over the
// catalog then, whether or not it has been removed yet.

/**
 * Removes the notes the catalog now holds the changes of, with what they change. Run after the
 * catalog catches up and after a confirmation, so the outbox holds only what still shows.
 */
export function dropSettledNotes(db: CatalogDatabase): void {
  transaction(db, () => {
    const sequences = settledNoteSequences(db);
    if (sequences.length > 0) {
      deleteNoteEntries(db, sequences);
      deleteNotes(db, sequences);
    }
  });
}

/**
 * Removes the adds the catalog now holds, and returns where their files wait on this Mac, so the
 * caller can let them go once it no longer needs them.
 */
export function dropSettledAdds(db: CatalogDatabase): SettledAdd[] {
  return transaction(db, () => {
    const settled = settledAdds(db);
    deleteAdds(
      db,
      settled.map(({ add }) => add),
    );
    return settled.map(({ opId, localPath, folderPath, name, size }) => ({
      folderPath,
      localPath,
      name,
      opId,
      size,
    }));
  });
}
