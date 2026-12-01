import { isEntryKind } from '#entry-kinds';
import { expect, test } from 'vitest';

test('only the four kinds of entry are kinds', () => {
  for (const kind of ['directory', 'image', 'video', 'file']) {
    expect(isEntryKind(kind)).toBe(true);
  }
  for (const other of [null, '', 'folder', 'Image']) {
    expect(isEntryKind(other)).toBe(false);
  }
});
