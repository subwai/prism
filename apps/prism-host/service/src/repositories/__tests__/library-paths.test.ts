import { openHostDatabase } from '#database/open';
import { findEditedFile, moveEditedFiles, saveEditedFile } from '#repositories/edited-files';
import { expect, test } from 'vitest';

test('moves the paths in a folder whose name has an emoji', () => {
  const db = openHostDatabase(':memory:');
  const write = { modifiedTimeMs: 1, opId: 'note-1', sizeBytes: 2 };
  saveEditedFile(db, 'Party 🎉/cake.jpg', write);
  moveEditedFiles(db, { from: 'Party 🎉', to: 'Birthday' });
  expect(findEditedFile(db, 'Birthday/cake.jpg')).toEqual(write);
});
