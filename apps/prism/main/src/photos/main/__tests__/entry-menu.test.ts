import { entryMenuItems, type MenuEntry } from '#photos/main/entry-menu';
import { expect, test } from 'vitest';

const ON_DISK: MenuEntry = { kind: 'on-disk', locate: () => Promise.resolve('/Photos/beach.jpg') };

/** The menu's first item, by its label and whether it can be chosen. */
function firstItem(options: { canRename: boolean; entry: MenuEntry; isReadOnly: boolean }) {
  const [first] = entryMenuItems(options, () => null);
  return first && { enabled: first.enabled, label: first.label };
}

test.each([
  { entry: ON_DISK, library: 'a folder' },
  { entry: { kind: 'on-host' } as const, library: 'a host’s library' },
])('Rename… is grayed out while $library is read-only', ({ entry }) => {
  const canRename = true;
  expect(firstItem({ canRename, entry, isReadOnly: false })).toEqual({
    enabled: true,
    label: 'Rename…',
  });
  expect(firstItem({ canRename, entry, isReadOnly: true })).toEqual({
    enabled: false,
    label: 'Rename…',
  });
});

test('the library’s own folder has no Rename…, as it is renamed from its parent', () => {
  const items = entryMenuItems({ canRename: false, entry: ON_DISK, isReadOnly: false }, () => null);
  expect(items.map(({ label }) => label)).not.toContain('Rename…');
});
